import { Service, type Context } from "cordis";

import type {
  DocumentEncoding,
  DocumentId,
  DocumentRecovery,
  DocumentsApi,
  DocumentsEvents,
  DocumentsSnapshot,
  EditorViewKind,
  EventsEmitter,
  OpenDocumentOptions,
} from "@loreapp/mod-api";

import {
  countWords,
  createDocRecord,
  encodingOf,
  errorText,
  isConflict,
  isDirty,
  isNotFound,
  needsNormalization,
  statusOf,
  type DocRecord,
  type ExternalChange,
  type PendingOpen,
  type SaveDocumentInput,
  type SaveOptions,
  type StoredDocument,
  type StoredRecovery,
} from "./document-model";
import type { Kernel } from "./kernel";

const AUTOSAVE_DELAY_MS = 2000;
const RECOVERY_DELAY_MS = 400;
const STATUS_SYNC_DELAY_MS = 150;
/** Upper bound on tabs reopened from a stored session. */
const MAX_RESTORED_TABS = 20;
/** Re-check passes so edits made while a later tab saves are also written. */
const MAX_FLUSH_PASSES = 4;
const CONFLICT_MESSAGE = "文件已在外部修改。为保护你的内容，本次没有写入磁盘。";
const EXTERNAL_MODIFIED_MESSAGE = "文件已在外部修改。本地修改已保留在编辑器中，尚未写入磁盘。";
const EXTERNAL_DELETED_MESSAGE = "文件已在外部删除。本地内容已保留在编辑器中，尚未写入磁盘。";
const SAVED_ENCODING: DocumentEncoding = {
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
  lossy: false,
};

/** File access for open documents; the shell adapts `@loreapp/host` to this. */
export interface DocumentStore {
  open(relPath: DocumentId): Promise<StoredDocument>;
  save(input: SaveDocumentInput): Promise<{ readonly mtimeMs: number; readonly hash: string }>;
  /** Optional recovery-log operations; absent in stores that do not support them. */
  readRecovery?(relPath: DocumentId): Promise<StoredRecovery | null>;
  writeRecovery?(relPath: DocumentId, content: string): Promise<void>;
  clearRecovery?(relPath: DocumentId): Promise<void>;
}

export interface DocumentsSession {
  readonly tabs: readonly DocumentId[];
  readonly activeId: DocumentId | null;
}

/**
 * Active IME composition gate for automatic reloads. The shell passes the
 * editor core's stable methods so an external reload never replaces preedit
 * text or text committed while the disk read was in flight.
 */
export interface ExternalChangeGuard {
  isComposing(): boolean;
  whenCompositionSettled(): Promise<void>;
}

export type FlushResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Why the shell is flushing: wording tells the user what was cancelled. */
export type FlushPurpose = "switch-vault" | "exit";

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
  /** Recovery operations are isolated by store, so switching vaults cannot block a new vault. */
  private readonly recoveryQueues = new WeakMap<DocumentStore, Map<DocumentId, Promise<void>>>();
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
  private sessionEpoch = 0;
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
      const existing = this.docs.get(relPath) as DocRecord;
      if (activate && existing.recovery !== null && existing.recoveryDismissed) {
        // Re-opening a tab whose recovery prompt was deferred brings the
        // undecided log back instead of silently forgetting it.
        existing.recoveryDismissed = false;
        this.publish();
        this.events.emit("change", relPath, statusOf(existing));
      }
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
    const request: PendingOpen = {
      seq: ++this.openSeq,
      activate,
      cancelled: false,
      done: Promise.resolve(),
    };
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
    if (!this.docs.has(id)) {
      return;
    }
    this.chooseTab(id);
    if (this.active === id) {
      return;
    }
    this.setActive(id);
  }

  async close(id: DocumentId): Promise<void> {
    const pendingOpen = this.pendingOpens.get(id);
    if (pendingOpen) {
      pendingOpen.cancelled = true;
      this.pendingOpens.delete(id);
      if (this.wanted === id) this.recomputeWanted();
      return;
    }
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
    if (isDirty(doc)) {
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
      if (isDirty(after)) {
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
    if (isDirty(doc)) {
      // While a discovered recovery log is still undecided, local edits must
      // not overwrite that log; a successful autosave owns the decision.
      if (doc.recovery === null) {
        this.scheduleRecovery(doc);
      }
    } else {
      this.cancelRecoveryTimer(doc);
      if (doc.recovery === null && this.store !== null) {
        this.clearRecoveryLog(doc, this.store);
      }
    }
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
    this.cancelRecoveryTimer(doc);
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
    doc.recovery = null;
    doc.recoveryDismissed = false;
    doc.recoveryError = null;
    doc.externalMissing = false;
    doc.closing = false;
    doc.hasUnsaved = false;
    doc.wordCount = countWords(stored.content);
    this.clearRecoveryLog(doc, store);
    this.publish();
    this.events.emit("reload", id);
    this.events.emit("change", id, statusOf(doc));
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

  /** Put the recovery log text into the editor and continue normal saving. */
  restoreRecovery(id: DocumentId): void {
    const doc = this.docs.get(id);
    if (!doc || doc.recovery === null) {
      return;
    }
    const content = doc.recovery.content;
    const wasMissing = doc.externalMissing;
    doc.recovery = null;
    doc.recoveryDismissed = false;
    doc.recoveryError = null;
    doc.content = content;
    doc.wordCount = countWords(content);
    this.clearTimer(doc, "statusTimer");
    this.clearTimer(doc, "saveTimer");
    this.cancelRecoveryTimer(doc);
    if (wasMissing) {
      // The file is still gone; keep the deletion conflict so the user
      // resolves it with "覆盖磁盘", without flashing a saved state.
      doc.conflict = true;
      doc.saveState = "error";
      doc.saveError = EXTERNAL_DELETED_MESSAGE;
      doc.hasUnsaved = true;
    } else {
      doc.conflict = false;
      doc.saveError = null;
      doc.hasUnsaved = isDirty(doc);
      doc.saveState = isDirty(doc) ? "dirty" : "saved";
      if (isDirty(doc)) {
        this.scheduleRecovery(doc);
      } else if (this.store !== null) {
        this.clearRecoveryLog(doc, this.store);
      }
    }
    this.publish();
    this.events.emit("reload", id);
    this.events.emit("change", id, statusOf(doc));
    if (!wasMissing && isDirty(doc)) {
      doc.saveTimer = setTimeout(() => {
        doc.saveTimer = null;
        void this.saveRecord(id, { overwrite: false, bypassNormalization: false });
      }, AUTOSAVE_DELAY_MS);
    }
  }

  /** Delete the recovery log and keep the text that is on disk. */
  discardRecovery(id: DocumentId): void {
    const doc = this.docs.get(id);
    if (!doc || doc.recovery === null) {
      return;
    }
    doc.recovery = null;
    doc.recoveryDismissed = false;
    doc.recoveryError = null;
    this.cancelRecoveryTimer(doc);
    if (this.store !== null) {
      this.clearRecoveryLog(doc, this.store);
    }
    this.publish();
    this.events.emit("change", id, statusOf(doc));
  }

  /** Hide the recovery prompt without deciding; the log stays on disk. */
  dismissRecovery(id: DocumentId): void {
    const doc = this.docs.get(id);
    if (!doc || doc.recovery === null || doc.recoveryDismissed) {
      return;
    }
    doc.recoveryDismissed = true;
    this.publish();
    this.events.emit("change", id, statusOf(doc));
  }

  /**
   * Apply debounced external filesystem changes. Clean documents reload from
   * disk; dirty documents keep their text, write a recovery log and surface a
   * conflict. Deleting an open file is always a conflict.
   */
  async applyExternalChanges(
    changes: readonly ExternalChange[],
    guard?: ExternalChangeGuard,
  ): Promise<void> {
    const store = this.store;
    if (store === null || changes.length === 0) {
      return;
    }
    for (const id of Array.from(this.order)) {
      if (this.store !== store) {
        return;
      }
      const doc = this.docs.get(id);
      if (!doc) {
        continue;
      }
      let deleted = false;
      let modified = false;
      for (const change of changes) {
        if (
          change.kind === "deleted" &&
          (change.relPath === id || id.startsWith(`${change.relPath}/`))
        ) {
          deleted = true;
        }
        if (change.kind === "modified" && change.relPath === id) {
          modified = true;
        }
      }
      if (!deleted && !modified) {
        continue;
      }
      await this.handleExternalChange(id, store, deleted, guard);
    }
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
    if (isDirty(doc)) {
      await this.saveRecord(id, { overwrite: false, bypassNormalization: false });
    }
  }

  /** Save everything before leaving the vault or exiting; refuses when any edit cannot be written. */
  async flushAll(purpose: FlushPurpose = "switch-vault"): Promise<FlushResult> {
    const action = purpose === "exit" ? "退出" : "切换书库";
    const pendingRefusal = (doc: DocRecord): FlushResult => ({
      ok: false,
      reason: isDirty(doc)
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
        if (!isDirty(doc)) {
          continue;
        }
        dirty = true;
        if (doc.saveState === "error") {
          const detail = doc.saveError?.replace(/[。.!！\s]+$/u, "");
          return {
            ok: false,
            reason: detail
              ? `当前书库有保存失败的标签：“${doc.title}”（${detail}），已取消${action}。请先处理该标签。`
              : `当前书库有保存失败的标签：“${doc.title}”，已取消${action}。请先处理该标签。`,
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
    const epoch = this.sessionEpoch;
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
    if (epoch !== this.sessionEpoch) return;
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

  private publish(): void {
    this.revision += 1;
    const tabs = this.order.map((id) => statusOf(this.docs.get(id) as DocRecord));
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

  private insert(
    id: DocumentId,
    title: string,
    stored: StoredDocument,
    seq: number,
    recovery: DocumentRecovery | null = null,
    recoveryError: string | null = null,
  ): DocRecord {
    const doc = createDocRecord(id, title, stored, seq);
    if (recovery !== null) {
      doc.recovery = recovery;
    }
    doc.recoveryError = recoveryError;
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
    this.sessionEpoch += 1;
    for (const doc of this.docs.values()) {
      this.clearTimer(doc, "statusTimer");
      this.clearTimer(doc, "saveTimer");
      this.cancelRecoveryTimer(doc);
    }
    const closed = [...this.order];
    this.docs.clear();
    this.order.length = 0;
    for (const request of this.pendingOpens.values()) request.cancelled = true;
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
    this.cancelRecoveryTimer(doc);
    // Keep an undecided recovery log discovered at open (including one hidden
    // by "稍后处理") even when the tab is closed; only session-owned logs for
    // edits being discarded are cleared here.
    if (doc.recovery === null && this.store !== null) {
      this.clearRecoveryLog(doc, this.store);
    }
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
      // A close or vault detach invalidates the request, even if a new open of
      // the same path has since started.
      if (request.cancelled || store !== this.store) {
        return;
      }
      const { recovery, error: recoveryError } = await this.loadRecovery(store, relPath);
      if (request.cancelled || store !== this.store) {
        return;
      }
      const prompt = recovery !== null && recovery.content !== stored.content ? recovery : null;
      if (!this.docs.has(relPath)) {
        this.insert(relPath, title ?? relPath, stored, request.seq, prompt, recoveryError);
        if (recovery !== null && prompt === null) {
          const doc = this.docs.get(relPath);
          if (doc) this.clearRecoveryLog(doc, store);
        }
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
        this.recomputeWanted();
      }
      if (!request.cancelled) throw error;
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

  /** Restore the latest activation intent after a pending request disappears. */
  private recomputeWanted(): void {
    let latest: { id: DocumentId; seq: number } | null = null;
    for (const [id, pending] of this.pendingOpens) {
      if (!pending.cancelled && pending.activate && (latest === null || pending.seq > latest.seq)) {
        latest = { id, seq: pending.seq };
      }
    }
    this.wanted = latest?.id ?? null;
  }

  private async waitForReload(guard: ExternalChangeGuard | undefined): Promise<void> {
    if (guard === undefined) {
      return;
    }
    while (guard.isComposing()) {
      await guard.whenCompositionSettled();
    }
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
    const dirty = isDirty(doc);
    doc.hasUnsaved = dirty;
    if (!dirty && doc.saveState === "dirty") {
      doc.saveState = "saved";
    } else if (dirty && doc.saveState === "saved") {
      doc.saveState = "dirty";
    }
    this.publish();
    this.events.emit("change", doc.id, statusOf(doc));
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
      if (again && again.saveState !== "error" && isDirty(again)) {
        return this.saveRecord(id, options);
      }
      return this.isSettled(again);
    }
    if (!isDirty(doc)) {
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
    doc.savingContent = snapshot;
    doc.saveState = "saving";
    doc.saveError = null;
    this.publish();
    const task = (async () => {
      try {
        const result = await store.save({
          relPath: id,
          content: snapshot,
          expectedMtimeMs: options.overwrite ? null : doc.mtimeMs,
          expectedHash: options.overwrite ? null : doc.hash,
        });
        // The vault may have been switched or the tab closed while writing.
        if (store !== this.store || this.docs.get(id) !== doc) {
          return;
        }
        doc.mtimeMs = result.mtimeMs;
        doc.hash = result.hash;
        doc.savedContent = snapshot;
        doc.savingContent = null;
        doc.encoding = SAVED_ENCODING;
        doc.conflict = false;
        doc.externalMissing = false;
        doc.recovery = null;
        doc.recoveryDismissed = false;
        doc.recoveryError = null;
        doc.saveError = null;
        const stillDirty = isDirty(doc);
        doc.hasUnsaved = stillDirty;
        doc.saveState = stillDirty ? "dirty" : "saved";
        if (!stillDirty) {
          this.clearRecoveryLog(doc, store);
        } else if (doc.recoveryTimer === null) {
          this.scheduleRecovery(doc);
        }
        this.publish();
        this.events.emit("save", id, "saved");
        this.events.emit("change", id, statusOf(doc));
      } catch (error) {
        if (store !== this.store || this.docs.get(id) !== doc) {
          return;
        }
        doc.savingContent = null;
        doc.saveState = "error";
        doc.hasUnsaved = true;
        doc.conflict = isConflict(error);
        doc.saveError = doc.conflict ? CONFLICT_MESSAGE : errorText(error);
        this.cancelRecoveryTimer(doc);
        if (doc.recovery === null) {
          this.enqueueRecoveryWrite(doc, store, doc.content);
        }
        this.publish();
        this.events.emit("save", id, "failed");
        this.events.emit("change", id, statusOf(doc));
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
    const current = this.docs.get(id);
    if (current === doc && current.saveState !== "error" && isDirty(current)) {
      return this.saveRecord(id, { overwrite: false, bypassNormalization: true });
    }
    return this.isSettled(current);
  }

  private isSettled(doc: DocRecord | undefined): boolean {
    return doc !== undefined && doc.saveState !== "error" && doc.pending === null;
  }

  private async loadRecovery(
    store: DocumentStore,
    relPath: DocumentId,
  ): Promise<{ recovery: DocumentRecovery | null; error: string | null }> {
    if (store.readRecovery === undefined) {
      return { recovery: null, error: null };
    }
    try {
      const log = await store.readRecovery(relPath);
      if (log === null) {
        return { recovery: null, error: null };
      }
      return {
        recovery: Object.freeze({
          content: log.content,
          savedAtMs: log.savedAtMs,
          deviceId: log.deviceId,
          deviceName: log.deviceName,
          fromOtherDevice: log.fromOtherDevice,
          stale: log.stale,
        }),
        error: null,
      };
    } catch (error) {
      console.warn("[lore:documents] failed to read recovery log", error);
      return { recovery: null, error: `读取恢复日志失败：${errorText(error)}` };
    }
  }

  private cancelRecoveryTimer(doc: DocRecord): void {
    if (doc.recoveryTimer !== null) {
      clearTimeout(doc.recoveryTimer);
      doc.recoveryTimer = null;
    }
  }

  private enqueueRecovery(
    doc: DocRecord,
    store: DocumentStore,
    what: string,
    action: () => Promise<void>,
  ): void {
    const run = async (): Promise<void> => {
      try {
        await action();
        if (this.docs.get(doc.id) === doc && doc.recoveryError !== null) {
          doc.recoveryError = null;
          this.publish();
          this.events.emit("change", doc.id, statusOf(doc));
        }
      } catch (error) {
        console.warn("[lore:documents] recovery log operation failed", error);
        if (this.docs.get(doc.id) === doc) {
          doc.recoveryError = `${what}失败：${errorText(error)}`;
          this.publish();
          this.events.emit("change", doc.id, statusOf(doc));
        }
      }
    };
    let queues = this.recoveryQueues.get(store);
    if (queues === undefined) {
      queues = new Map();
      this.recoveryQueues.set(store, queues);
    }
    const previous = queues.get(doc.id) ?? Promise.resolve();
    const queued = previous.then(run, run);
    queues.set(doc.id, queued);
    void queued.finally(() => {
      if (queues?.get(doc.id) === queued) {
        queues.delete(doc.id);
        if (queues.size === 0) this.recoveryQueues.delete(store);
      }
    });
  }

  private enqueueRecoveryWrite(doc: DocRecord, store: DocumentStore, content: string): void {
    if (store.writeRecovery === undefined) {
      return;
    }
    const id = doc.id;
    this.enqueueRecovery(doc, store, "写入恢复日志", async () => {
      if (this.store !== store || this.docs.get(id) !== doc) {
        return;
      }
      await store.writeRecovery?.(id, content);
    });
  }

  private clearRecoveryLog(doc: DocRecord, store: DocumentStore): void {
    this.cancelRecoveryTimer(doc);
    if (store.clearRecovery === undefined) {
      return;
    }
    const id = doc.id;
    this.enqueueRecovery(doc, store, "清理恢复日志", async () => {
      if (this.store !== store) return;
      const current = this.docs.get(id);
      if (
        current !== undefined &&
        current !== doc &&
        (isDirty(current) || current.recovery !== null)
      ) {
        // A same-path tab was reopened with a newer draft while this old
        // document's clear was queued. Never erase that draft's recovery log.
        return;
      }
      await store.clearRecovery?.(id);
      const latest = this.docs.get(id);
      if (latest !== undefined && isDirty(latest)) {
        this.enqueueRecoveryWrite(latest, store, latest.content);
      }
    });
  }

  private scheduleRecovery(doc: DocRecord): void {
    const store = this.store;
    if (store?.writeRecovery === undefined) {
      return;
    }
    this.cancelRecoveryTimer(doc);
    doc.recoveryTimer = setTimeout(() => {
      doc.recoveryTimer = null;
      if (this.docs.get(doc.id) !== doc || this.store !== store) {
        return;
      }
      if (doc.recovery !== null) {
        // Never replace an undecided discovered log with current local edits.
        return;
      }
      if (!isDirty(doc)) {
        return;
      }
      this.enqueueRecoveryWrite(doc, store, doc.content);
    }, RECOVERY_DELAY_MS);
  }

  private markExternalConflict(
    doc: DocRecord,
    store: DocumentStore,
    message: string,
    missing: boolean,
  ): void {
    this.clearTimer(doc, "saveTimer");
    if (missing) {
      doc.externalMissing = true;
    }
    doc.conflict = true;
    doc.saveState = "error";
    doc.saveError = message;
    doc.hasUnsaved = true;
    this.cancelRecoveryTimer(doc);
    if (doc.recovery === null) {
      this.enqueueRecoveryWrite(doc, store, doc.content);
    }
    this.publish();
    this.events.emit("change", doc.id, statusOf(doc));
  }

  private async handleExternalChange(
    id: DocumentId,
    store: DocumentStore,
    deleted: boolean,
    guard: ExternalChangeGuard | undefined,
  ): Promise<void> {
    let doc = this.docs.get(id);
    if (!doc || this.store !== store) {
      return;
    }
    if (doc.saving !== null) {
      await doc.saving;
      if (this.store !== store) {
        return;
      }
      doc = this.docs.get(id);
      if (!doc) {
        return;
      }
    }
    if (deleted) {
      this.markExternalConflict(doc, store, EXTERNAL_DELETED_MESSAGE, true);
      return;
    }
    // Never replace text while an IME composition is active.
    await this.waitForReload(guard);
    if (this.store !== store || this.docs.get(id) !== doc) {
      return;
    }
    const readMtimeMs = doc.mtimeMs;
    const readHash = doc.hash;
    let stored: StoredDocument;
    try {
      stored = await store.open(id);
    } catch (error) {
      if (this.store !== store || this.docs.get(id) !== doc) {
        return;
      }
      if (isNotFound(error)) {
        this.markExternalConflict(doc, store, EXTERNAL_DELETED_MESSAGE, true);
      } else {
        console.warn("[lore:documents] failed to reload externally changed file", error);
      }
      return;
    }
    if (this.store !== store || this.docs.get(id) !== doc) {
      return;
    }
    // The user may have started or committed a composition while the disk
    // read was in flight: wait for its text to reach the kernel, then compare
    // against the fresh local state instead of overwriting that edit.
    await this.waitForReload(guard);
    if (this.store !== store || this.docs.get(id) !== doc) {
      return;
    }
    // Ignore a read that began against an older disk baseline and returned
    // after a local save completed. That save is newer than this filesystem
    // notification's read, so applying it would roll the editor backwards.
    if (doc.mtimeMs !== readMtimeMs || doc.hash !== readHash) {
      return;
    }
    const contentChanged = stored.content !== doc.savedContent;
    const metaChanged = stored.mtimeMs !== doc.mtimeMs || stored.hash !== doc.hash;
    if (!contentChanged && !metaChanged) {
      return;
    }
    if (isDirty(doc) || doc.pending !== null || doc.closing) {
      if (stored.content === doc.content) {
        // Disk now matches our local text: treat it as saved instead of conflicting.
        this.clearTimer(doc, "statusTimer");
        this.clearTimer(doc, "saveTimer");
        doc.mtimeMs = stored.mtimeMs;
        doc.hash = stored.hash;
        doc.savedContent = stored.content;
        doc.encoding = encodingOf(stored);
        doc.normalizationAccepted = false;
        doc.saveState = "saved";
        doc.saveError = null;
        doc.conflict = false;
        doc.externalMissing = false;
        doc.recoveryError = null;
        if (doc.recovery !== null) {
          // Keep the other device's undecided log and surface it again.
          doc.recoveryDismissed = false;
        } else {
          this.clearRecoveryLog(doc, store);
        }
        doc.hasUnsaved = false;
        doc.wordCount = countWords(doc.content);
        this.publish();
        this.events.emit("save", id, "saved");
        this.events.emit("change", id, statusOf(doc));
        return;
      }
      this.markExternalConflict(doc, store, EXTERNAL_MODIFIED_MESSAGE, false);
      return;
    }
    this.clearTimer(doc, "statusTimer");
    this.clearTimer(doc, "saveTimer");
    this.cancelRecoveryTimer(doc);
    doc.content = stored.content;
    doc.savedContent = stored.content;
    doc.mtimeMs = stored.mtimeMs;
    doc.hash = stored.hash;
    doc.encoding = encodingOf(stored);
    doc.normalizationAccepted = false;
    doc.saveState = "saved";
    doc.saveError = null;
    doc.conflict = false;
    doc.externalMissing = false;
    doc.recoveryError = null;
    doc.hasUnsaved = false;
    doc.pending = null;
    doc.closing = false;
    doc.wordCount = countWords(stored.content);
    if (doc.recovery !== null) {
      // Auto reload keeps an undecided recovery log and surfaces its prompt
      // again instead of silently deleting the other device's draft.
      doc.recoveryDismissed = false;
    } else {
      this.clearRecoveryLog(doc, store);
    }
    this.publish();
    this.events.emit("reload", id);
    this.events.emit("change", id, statusOf(doc));
  }
}
