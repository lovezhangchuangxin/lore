import { Service, type Context } from "cordis";

import type {
  DocumentEncoding,
  DocumentId,
  DocumentPending,
  DocumentSaveState,
  DocumentsApi,
  DocumentsEvents,
  DocumentsSnapshot,
  DocumentStatus,
  EditorViewKind,
  EventsEmitter,
  OpenDocumentOptions,
} from "@loreapp/mod-api";

import type { Kernel } from "./kernel";

const AUTOSAVE_DELAY_MS = 2000;
const STATUS_SYNC_DELAY_MS = 150;
/** Upper bound on tabs reopened from a stored session. */
const MAX_RESTORED_TABS = 20;
/** Re-check passes so edits made while a later tab saves are also written. */
const MAX_FLUSH_PASSES = 4;
const CONFLICT_MESSAGE = "文件已在外部修改。为保护你的内容，本次没有写入磁盘。";
const SAVED_ENCODING: DocumentEncoding = {
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
  lossy: false,
};

type Timer = ReturnType<typeof setTimeout>;

/** A document as read from or written to disk by the host. */
export interface StoredDocument extends DocumentEncoding {
  readonly content: string;
  readonly kind: EditorViewKind;
  readonly mtimeMs: number;
  readonly hash: string;
}

export interface SaveDocumentInput {
  readonly relPath: DocumentId;
  readonly content: string;
  /** `null` skips the on-disk change check and overwrites the file. */
  readonly expectedMtimeMs: number | null;
}

/** File access for open documents; the shell adapts `@loreapp/host` to this. */
export interface DocumentStore {
  open(relPath: DocumentId): Promise<StoredDocument>;
  save(input: SaveDocumentInput): Promise<{ readonly mtimeMs: number; readonly hash: string }>;
}

export interface DocumentsSession {
  readonly tabs: readonly DocumentId[];
  readonly activeId: DocumentId | null;
}

export type FlushResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Why the shell is flushing: wording tells the user what was cancelled. */
export type FlushPurpose = "switch-vault" | "exit";

interface SaveOptions {
  readonly overwrite: boolean;
  readonly bypassNormalization: boolean;
}

interface DocRecord {
  readonly id: DocumentId;
  title: string;
  readonly kind: EditorViewKind;
  content: string;
  savedContent: string;
  mtimeMs: number;
  hash: string;
  encoding: DocumentEncoding;
  normalizationAccepted: boolean;
  statusTimer: Timer | null;
  saveTimer: Timer | null;
  saving: Promise<void> | null;
  saveState: DocumentSaveState;
  saveError: string | null;
  conflict: boolean;
  pending: DocumentPending | null;
  /** Remove the tab once the pending decision is accepted. */
  closing: boolean;
  /** Request order of the `open` that added the tab; tabs are arranged by it. */
  openSeq: number;
  wordCount: number;
  hasUnsaved: boolean;
}

interface PendingOpen {
  /** Request order; a tab takes its place by it even when its file arrives late. */
  readonly seq: number;
  /** The caller, or a later one for the same path, wants the tab in front once it is open. */
  activate: boolean;
  /** Settles when the tab is open, or rejects when the file could not be read. */
  done: Promise<void>;
}

function countWords(text: string): number {
  // 口径暂按非空白字符计数；Rust 侧统一字数口径后替换（data-model §3）。
  return text.replace(/\s/g, "").length;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Host errors are plain `{ code, message }` objects; the kernel cannot import `@loreapp/host`. */
function isConflict(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "conflict"
  );
}

function encodingOf(stored: StoredDocument): DocumentEncoding {
  return {
    encoding: stored.encoding,
    newline: stored.newline,
    bom: stored.bom,
    lossy: stored.lossy,
  };
}

function needsNormalization(encoding: DocumentEncoding): boolean {
  return (
    encoding.encoding !== "UTF-8" || encoding.newline !== "lf" || encoding.bom || encoding.lossy
  );
}

/**
 * Cordis service holding every open document: text, saved text, mtime, autosave
 * and status timers, save state and pending user decisions. It publishes
 * immutable snapshots for the shell and typed events for Mods (ADR-0012).
 */
export class DocumentsService extends Service implements DocumentsApi {
  readonly events: EventsEmitter<DocumentsEvents>;

  private readonly docs = new Map<DocumentId, DocRecord>();
  /** Tab order. */
  private readonly order: DocumentId[] = [];
  private readonly listeners = new Set<(snapshot: DocumentsSnapshot) => void>();
  private readonly pendingOpens = new Map<DocumentId, PendingOpen>();
  private published: DocumentsSnapshot = Object.freeze({
    tabs: Object.freeze([]),
    activeId: null,
    revision: 0,
  });
  private revision = 0;
  private openSeq = 0;
  /** The tab the latest request asked to see; requests still loading must not override it. */
  private wanted: DocumentId | null = null;
  /** Counts tabs the user asked to see, so a session restore can tell whether they did. */
  private navigations = 0;
  private store: DocumentStore | null = null;
  private vaultPath: string | null = null;
  private active: DocumentId | null = null;

  constructor(ctx: Context, kernel: Kernel) {
    super(ctx, "documents");
    this.events = kernel.createEvents<DocumentsEvents>(ctx, { label: "documents" });
  }

  // ---- Mod-facing API ---------------------------------------------------

  snapshot(): DocumentsSnapshot {
    return this.published;
  }

  getText(id: DocumentId): string {
    return this.docs.get(id)?.content ?? "";
  }

  getKind(id: DocumentId): EditorViewKind | null {
    return this.docs.get(id)?.kind ?? null;
  }

  getActiveId(): DocumentId | null {
    return this.active;
  }

  async open(relPath: DocumentId, options: OpenDocumentOptions = {}): Promise<void> {
    const store = this.store;
    if (store === null) {
      throw new Error("documents: no vault is open");
    }
    const activate = options.activate ?? true;
    if (this.docs.has(relPath)) {
      if (activate) {
        await this.activate(relPath);
      }
      return;
    }
    const pending = this.pendingOpens.get(relPath);
    if (pending !== undefined) {
      // The file is already being read; a caller who wants it in front is heard.
      if (activate) {
        pending.activate = true;
        this.chooseTab(relPath);
      }
      return pending.done;
    }
    const request: PendingOpen = { seq: ++this.openSeq, activate, done: Promise.resolve() };
    // Registered before the read starts, so the cleanup inside it always finds it.
    this.pendingOpens.set(relPath, request);
    request.done = this.readDocument(relPath, request, store, options.title);
    if (activate) {
      this.chooseTab(relPath);
    }
    return request.done;
  }

  /**
   * Wait until every matching in-flight `open` has settled. Host file
   * operations use this before saving/closing affected tabs so a slow read
   * cannot land on a path that was just renamed or deleted.
   */
  async waitForPendingOpens(predicate: (id: DocumentId) => boolean = () => true): Promise<void> {
    for (;;) {
      const pending = [...this.pendingOpens.entries()]
        .filter(([id]) => predicate(id))
        .map(([, request]) => request.done.catch(() => undefined));
      if (pending.length === 0) {
        return;
      }
      await Promise.all(pending);
    }
  }

  async activate(id: DocumentId): Promise<void> {
    if (this.active === id || !this.docs.has(id)) {
      return;
    }
    this.chooseTab(id);
    this.setActive(id);
  }

  async close(id: DocumentId): Promise<void> {
    const doc = this.docs.get(id);
    if (!doc || doc.pending === "discard") {
      return;
    }
    if (doc.pending === "normalize") {
      // The conversion prompt is already up; close the tab once it is accepted.
      doc.closing = true;
      this.publish();
      return;
    }
    if (doc.content !== doc.savedContent) {
      if (doc.saveState === "error") {
        doc.closing = true;
        doc.pending = "discard";
        this.publish();
        return;
      }
      await this.saveRecord(id, { overwrite: false, bypassNormalization: false });
      const after = this.docs.get(id);
      if (!after) {
        return;
      }
      if (after.pending === "normalize") {
        after.closing = true;
        this.publish();
        return;
      }
      if (after.saveState === "error") {
        after.closing = true;
        after.pending = "discard";
        this.publish();
        return;
      }
      if (after.content !== after.savedContent) {
        return;
      }
    }
    this.remove(id);
  }

  async save(id: DocumentId, options: { readonly overwrite?: boolean } = {}): Promise<boolean> {
    return this.saveRecord(id, {
      overwrite: options.overwrite ?? false,
      bypassNormalization: false,
    });
  }

  // ---- Host-facing API --------------------------------------------------

  /** The vault whose documents are open, or `null` before one is attached. */
  getVaultPath(): string | null {
    return this.vaultPath;
  }

  /** Bind a vault's file access. All documents must be closed beforehand. */
  attachVault(vaultPath: string, store: DocumentStore): void {
    if (this.docs.size > 0) {
      throw new Error("documents: close all documents before attaching another vault");
    }
    this.vaultPath = vaultPath;
    this.store = store;
  }

  /** Drop every document without saving (the shell flushes first). */
  detachVault(): void {
    // Forget the vault first: work still in flight for its store must be
    // ignored, and the empty snapshot published below belongs to no vault.
    this.store = null;
    this.vaultPath = null;
    this.closeAll();
  }

  /** Called by the editor on every document-changing transaction. */
  updateContent(id: DocumentId, text: string): void {
    const doc = this.docs.get(id);
    if (!doc || doc.content === text) {
      return;
    }
    doc.content = text;

    if (doc.statusTimer === null) {
      doc.statusTimer = setTimeout(() => {
        doc.statusTimer = null;
        this.syncStatus(doc);
      }, STATUS_SYNC_DELAY_MS);
    }
    this.clearTimer(doc, "saveTimer");
    // Error tabs need an explicit decision; do not hammer the disk with a stale
    // mtime on every keystroke.
    if (doc.saveState !== "error") {
      doc.saveTimer = setTimeout(() => {
        doc.saveTimer = null;
        void this.saveRecord(id, { overwrite: false, bypassNormalization: false });
      }, AUTOSAVE_DELAY_MS);
    }
  }

  /** Save again after a failure, skipping an unanswered encoding conversion prompt. */
  retry(id: DocumentId): Promise<boolean> {
    return this.saveRecord(id, { overwrite: false, bypassNormalization: true });
  }

  /** Replace the document with the file on disk, discarding local edits. */
  async reload(id: DocumentId): Promise<void> {
    const doc = this.docs.get(id);
    const store = this.store;
    if (!doc || store === null) {
      return;
    }
    if (doc.saving !== null) {
      await doc.saving;
    }
    if (store !== this.store || this.docs.get(id) !== doc) {
      return;
    }
    const contentBefore = doc.content;
    const stored = await store.open(id);
    if (store !== this.store || this.docs.get(id) !== doc) {
      return;
    }
    if (doc.content !== contentBefore) {
      throw new Error("文件加载期间正文又有修改，已取消加载磁盘版本，请重试。");
    }
    this.clearTimer(doc, "statusTimer");
    this.clearTimer(doc, "saveTimer");
    doc.content = stored.content;
    doc.savedContent = stored.content;
    doc.mtimeMs = stored.mtimeMs;
    doc.hash = stored.hash;
    doc.encoding = encodingOf(stored);
    doc.normalizationAccepted = false;
    doc.saveState = "saved";
    doc.saveError = null;
    doc.conflict = false;
    doc.pending = null;
    doc.closing = false;
    doc.hasUnsaved = false;
    doc.wordCount = countWords(stored.content);
    this.publish();
    this.events.emit("reload", id);
    this.events.emit("change", id, this.statusOf(doc));
  }

  /** The user accepted converting the file to UTF-8 / LF on save. */
  async acceptNormalization(id: DocumentId): Promise<boolean> {
    const doc = this.docs.get(id);
    if (!doc || doc.pending !== "normalize") {
      return false;
    }
    doc.normalizationAccepted = true;
    doc.pending = null;
    const closing = doc.closing;
    doc.closing = false;
    this.publish();
    const saved = await this.saveRecord(id, { overwrite: false, bypassNormalization: true });
    if (closing && saved) {
      this.remove(id);
    }
    return saved;
  }

  /** The user chose to drop unsaved edits and close the tab. */
  discardAndClose(id: DocumentId): void {
    const doc = this.docs.get(id);
    // Either prompt means edits that cannot be written as they are; the file
    // on disk has not been touched, so closing loses the edits and nothing else.
    if (doc?.pending === "discard" || doc?.pending === "normalize") {
      this.remove(id);
    }
  }

  /** Dismiss the pending decision; the document stays as it is. */
  cancelPending(id: DocumentId): void {
    const doc = this.docs.get(id);
    if (!doc || doc.pending === null) {
      return;
    }
    doc.pending = null;
    doc.closing = false;
    this.publish();
  }

  /** Save the given document if it has unsaved edits; error tabs are left alone. */
  async flush(id: DocumentId | null): Promise<void> {
    if (id === null) {
      return;
    }
    const doc = this.docs.get(id);
    if (!doc) {
      return;
    }
    this.clearTimer(doc, "saveTimer");
    if (doc.saveState === "error") {
      return;
    }
    if (doc.content !== doc.savedContent) {
      await this.saveRecord(id, { overwrite: false, bypassNormalization: false });
    }
  }

  /** Save everything before leaving the vault or exiting; refuses when any edit cannot be written. */
  async flushAll(purpose: FlushPurpose = "switch-vault"): Promise<FlushResult> {
    const action = purpose === "exit" ? "退出" : "切换书库";
    const pendingRefusal = (doc: DocRecord): FlushResult => ({
      ok: false,
      reason:
        doc.content !== doc.savedContent
          ? `“${doc.title}”有未保存的修改需要你先确认，已取消${action}。`
          : `“${doc.title}”有未完成的确认需要你先回应，已取消${action}。`,
    });
    for (let pass = 0; pass < MAX_FLUSH_PASSES; pass += 1) {
      // An open confirmation owns the user's decision; never discard or
      // accept it on their behalf just because the shell is leaving.
      for (const id of Array.from(this.order)) {
        const doc = this.docs.get(id);
        if (doc?.pending != null) {
          return pendingRefusal(doc);
        }
      }
      let dirty = false;
      // Copy: awaits inside the loop let the tab list change underneath it.
      for (const id of Array.from(this.order)) {
        const doc = this.docs.get(id);
        if (!doc) {
          continue;
        }
        if (doc.pending !== null) {
          return pendingRefusal(doc);
        }
        if (doc.content === doc.savedContent) {
          continue;
        }
        dirty = true;
        if (doc.saveState === "error") {
          return {
            ok: false,
            reason: `当前书库有保存失败的标签：“${doc.title}”，已取消${action}。请先处理该标签。`,
          };
        }
        await this.saveRecord(id, { overwrite: false, bypassNormalization: false });
        const current = this.docs.get(id);
        if (!current) {
          continue;
        }
        if (current.pending !== null) {
          return pendingRefusal(current);
        }
        if (current.saveState === "error") {
          const detail = current.saveError?.replace(/[。.!！\s]+$/u, "");
          return {
            ok: false,
            reason: detail
              ? `“${current.title}”的修改未能写入磁盘：${detail}。已取消${action}。`
              : `“${current.title}”的修改未能写入磁盘，已取消${action}。`,
          };
        }
        // Still dirty means the text changed while saving; the next pass
        // saves (or joins the in-flight save of) the newer text.
      }
      if (!dirty) {
        return { ok: true };
      }
    }
    return {
      ok: false,
      reason: `保存期间正文仍在变化，已取消${action}。请稍后再试。`,
    };
  }

  closeAll(): void {
    const hadActive = this.active !== null;
    const closed = this.dropAll();
    // Editors and Mods keep state per open document. Without these events that
    // state outlives the vault, and a document opened later under the same
    // path would be shown and saved with the old vault's text.
    for (const id of closed) {
      this.events.emit("close", id);
    }
    if (hadActive) {
      this.events.emit("activate", null);
    }
  }

  session(): DocumentsSession {
    return { tabs: [...this.order], activeId: this.active };
  }

  /**
   * Reopen a stored session. `titleOf` returns `undefined` for paths that no
   * longer exist; those tabs are dropped, as are files that fail to open.
   */
  async restoreSession(
    session: DocumentsSession,
    titleOf: (id: DocumentId) => string | undefined,
  ): Promise<void> {
    // Tabs open in the background; the stored position only applies when the
    // user did not pick a tab while the session was loading.
    const navigations = this.navigations;
    await Promise.all(
      session.tabs.slice(0, MAX_RESTORED_TABS).map(async (id) => {
        if (this.docs.has(id) || this.pendingOpens.has(id)) {
          return;
        }
        const title = titleOf(id);
        if (title === undefined) {
          return;
        }
        try {
          await this.open(id, { title, activate: false });
        } catch {
          // The file may have been removed or become unreadable since last time.
        }
      }),
    );
    if (this.navigations === navigations) {
      if (session.activeId !== null && this.docs.has(session.activeId)) {
        await this.activate(session.activeId);
      } else if (this.active === null && this.order.length > 0) {
        await this.activate(this.order[this.order.length - 1] as DocumentId);
      }
    }
    this.publish();
  }

  /** Shell-level subscription (not bound to a Mod fiber); Mods use `events`. */
  subscribe(listener: (snapshot: DocumentsSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Tear everything down with the kernel; nothing is left to notify. */
  clear(): void {
    // As in `detachVault`, forget the vault first: the empty snapshot below
    // must not be filed under it.
    this.store = null;
    this.vaultPath = null;
    this.dropAll();
    this.listeners.clear();
    this.events.dispose();
  }

  // ---- Internals --------------------------------------------------------

  private statusOf(doc: DocRecord): DocumentStatus {
    return Object.freeze({
      id: doc.id,
      title: doc.title,
      kind: doc.kind,
      saveState: doc.saveState,
      hasUnsaved: doc.hasUnsaved,
      wordCount: doc.wordCount,
      encoding: doc.encoding.encoding,
      newline: doc.encoding.newline,
      bom: doc.encoding.bom,
      lossy: doc.encoding.lossy,
      needsNormalization: needsNormalization(doc.encoding),
      saveError: doc.saveError,
      conflict: doc.conflict,
      pending: doc.pending,
    });
  }

  private publish(): void {
    this.revision += 1;
    const tabs = this.order.map((id) => this.statusOf(this.docs.get(id) as DocRecord));
    this.published = Object.freeze({
      tabs: Object.freeze(tabs),
      activeId: this.active,
      revision: this.revision,
    });
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(this.published);
      } catch (error) {
        // A failing shell must not turn a completed save into a reported failure.
        console.error("[lore:documents] snapshot listener failed", error);
      }
    }
  }

  private insert(id: DocumentId, title: string, stored: StoredDocument, seq: number): DocRecord {
    const doc: DocRecord = {
      id,
      title,
      kind: stored.kind,
      content: stored.content,
      savedContent: stored.content,
      mtimeMs: stored.mtimeMs,
      hash: stored.hash,
      encoding: encodingOf(stored),
      normalizationAccepted: false,
      statusTimer: null,
      saveTimer: null,
      saving: null,
      saveState: "saved",
      saveError: null,
      conflict: false,
      pending: null,
      closing: false,
      openSeq: seq,
      wordCount: countWords(stored.content),
      hasUnsaved: false,
    };
    this.docs.set(id, doc);
    // Tabs sit in request order even when their files arrive in another order:
    // before the first tab that was asked for later.
    const index = this.order.findIndex(
      (openId) => (this.docs.get(openId) as DocRecord).openSeq > seq,
    );
    this.order.splice(index === -1 ? this.order.length : index, 0, id);
    this.publish();
    this.events.emit("open", id);
    return doc;
  }

  private setActive(id: DocumentId): void {
    if (this.active === id) {
      return;
    }
    if (this.active !== null) {
      // Leaving the current tab for another one saves it. This covers every
      // activation path, including an open request that finishes late.
      void this.flush(this.active);
    }
    this.active = id;
    this.publish();
    this.events.emit("activate", id);
  }

  /** Forget every document without saving; returns the closed tabs in order. */
  private dropAll(): DocumentId[] {
    for (const doc of this.docs.values()) {
      this.clearTimer(doc, "statusTimer");
      this.clearTimer(doc, "saveTimer");
    }
    const closed = [...this.order];
    this.docs.clear();
    this.order.length = 0;
    this.pendingOpens.clear();
    this.wanted = null;
    this.active = null;
    this.publish();
    return closed;
  }

  private remove(id: DocumentId): void {
    const doc = this.docs.get(id);
    if (!doc) {
      return;
    }
    this.clearTimer(doc, "statusTimer");
    this.clearTimer(doc, "saveTimer");
    const index = this.order.indexOf(id);
    if (index === -1) {
      return;
    }
    const wasActive = this.active === id;
    this.order.splice(index, 1);
    this.docs.delete(id);
    let next: DocumentId | null = null;
    if (wasActive) {
      next = this.order[index] ?? this.order[index - 1] ?? null;
      this.active = next;
    }
    this.publish();
    this.events.emit("close", id);
    if (wasActive) {
      this.events.emit("activate", next);
    }
  }

  /** Read the file behind an `open` request and open its tab. */
  private async readDocument(
    relPath: DocumentId,
    request: PendingOpen,
    store: DocumentStore,
    title: string | undefined,
  ): Promise<void> {
    try {
      const stored = await store.open(relPath);
      // Never open a file for a vault that was switched away meanwhile.
      if (store !== this.store) {
        return;
      }
      if (!this.docs.has(relPath)) {
        this.insert(relPath, title ?? relPath, stored, request.seq);
      }
      // Several files may be loading at once: the one asked for last gets in
      // front, even when an earlier request finishes after it.
      if (request.activate && this.wanted === relPath) {
        this.setActive(relPath);
      }
    } catch (error) {
      this.forgetPending(relPath, request);
      if (store !== this.store) {
        return;
      }
      if (this.wanted === relPath) {
        // This tab will not open: the request still loading that was asked for
        // last takes its place.
        this.wanted = null;
        let latest: { id: DocumentId; seq: number } | null = null;
        for (const [id, pending] of this.pendingOpens) {
          if (pending.activate && (latest === null || pending.seq > latest.seq)) {
            latest = { id, seq: pending.seq };
          }
        }
        if (latest !== null) {
          this.wanted = latest.id;
        }
      }
      throw error;
    } finally {
      this.forgetPending(relPath, request);
    }
  }

  private forgetPending(relPath: DocumentId, request: PendingOpen): void {
    if (this.pendingOpens.get(relPath) === request) {
      this.pendingOpens.delete(relPath);
    }
  }

  /** The user asked to see `id`; requests still loading must not override that. */
  private chooseTab(id: DocumentId): void {
    this.wanted = id;
    this.navigations += 1;
  }

  private clearTimer(doc: DocRecord, key: "statusTimer" | "saveTimer"): void {
    const timer = doc[key];
    if (timer !== null) {
      clearTimeout(timer);
      doc[key] = null;
    }
  }

  private syncStatus(doc: DocRecord): void {
    if (this.docs.get(doc.id) !== doc) {
      return;
    }
    doc.wordCount = countWords(doc.content);
    const dirty = doc.content !== doc.savedContent;
    doc.hasUnsaved = dirty;
    if (!dirty && doc.saveState === "dirty") {
      doc.saveState = "saved";
    } else if (dirty && doc.saveState === "saved") {
      doc.saveState = "dirty";
    }
    this.publish();
    this.events.emit("change", doc.id, this.statusOf(doc));
  }

  /** Resolve `true` when the document is saved or unchanged, `false` when blocked or failed. */
  private async saveRecord(id: DocumentId, options: SaveOptions): Promise<boolean> {
    const doc = this.docs.get(id);
    const store = this.store;
    if (!doc || store === null) {
      return false;
    }
    this.clearTimer(doc, "saveTimer");
    if (doc.saving !== null) {
      await doc.saving;
      const again = this.docs.get(id);
      // A failed save needs an explicit user decision; retrying here would
      // hammer the disk again (and a conflict would fail with the same mtime).
      if (again && again.saveState !== "error" && again.content !== again.savedContent) {
        return this.saveRecord(id, options);
      }
      return this.isSettled(again);
    }
    if (doc.content === doc.savedContent) {
      doc.hasUnsaved = false;
      if (doc.saveState !== "error") {
        doc.saveState = "saved";
      }
      this.publish();
      return doc.saveState !== "error" && doc.pending === null;
    }
    if (
      !options.bypassNormalization &&
      !doc.normalizationAccepted &&
      needsNormalization(doc.encoding)
    ) {
      doc.pending = doc.pending ?? "normalize";
      this.publish();
      return false;
    }

    const snapshot = doc.content;
    doc.saveState = "saving";
    doc.saveError = null;
    this.publish();
    const task = (async () => {
      try {
        const result = await store.save({
          relPath: id,
          content: snapshot,
          expectedMtimeMs: options.overwrite ? null : doc.mtimeMs,
        });
        // The vault may have been switched or the tab closed while writing.
        if (store !== this.store || this.docs.get(id) !== doc) {
          return;
        }
        doc.mtimeMs = result.mtimeMs;
        doc.hash = result.hash;
        doc.savedContent = snapshot;
        doc.encoding = SAVED_ENCODING;
        doc.conflict = false;
        doc.saveError = null;
        const stillDirty = doc.content !== snapshot;
        doc.hasUnsaved = stillDirty;
        doc.saveState = stillDirty ? "dirty" : "saved";
        this.publish();
        this.events.emit("save", id, "saved");
        this.events.emit("change", id, this.statusOf(doc));
        if (stillDirty) {
          void this.saveRecord(id, { overwrite: false, bypassNormalization: true });
        }
      } catch (error) {
        if (store !== this.store || this.docs.get(id) !== doc) {
          return;
        }
        doc.saveState = "error";
        doc.hasUnsaved = true;
        doc.conflict = isConflict(error);
        doc.saveError = doc.conflict ? CONFLICT_MESSAGE : errorText(error);
        this.publish();
        this.events.emit("save", id, "failed");
        this.events.emit("change", id, this.statusOf(doc));
      }
    })();
    doc.saving = task;
    try {
      await task;
    } finally {
      if (doc.saving === task) {
        doc.saving = null;
      }
    }
    return this.isSettled(this.docs.get(id));
  }

  private isSettled(doc: DocRecord | undefined): boolean {
    return doc !== undefined && doc.saveState !== "error" && doc.pending === null;
  }
}
