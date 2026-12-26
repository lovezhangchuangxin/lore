import { Service, type Context } from "cordis";

import type {
  DocumentId,
  DocumentsApi,
  DocumentsEvents,
  DocumentsSnapshot,
  EditorViewKind,
  EventsEmitter,
  OpenDocumentOptions,
  SaveDocumentOptions,
} from "@loreapp/mod-api";

import type { Kernel } from "../kernel";
import { MAX_FLUSH_PASSES, OpenDocument, type DocumentUpdate } from "./open-document";
import { readRecovery, type RecoverySource } from "./recovery-log";
import type { DocumentStore, ExternalChange, ExternalChangeGuard, StoredDocument } from "./store";

const MAX_RESTORED_TABS = 20;

export interface DocumentsSession {
  readonly tabs: readonly DocumentId[];
  readonly activeId: DocumentId | null;
}

export type FlushResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };
export type FlushPurpose = "switch-vault" | "exit";

interface Vault {
  readonly path: string;
  readonly store: DocumentStore;
  closedPaths?: {
    readonly affected: (id: DocumentId) => boolean;
    readonly operation: "重命名" | "删除" | "新建" | "修改章节标题";
  };
}

interface PendingOpen {
  /** Request order determines tab placement, even for out-of-order reads. */
  readonly seq: number;
  /** A joined request can move activation forward without moving the tab. */
  activation: number;
  done: Promise<void>;
}

/** Work a closed document left with the host is filed under its files, not its store. */
function retireKey(vault: string | undefined, id: DocumentId): string {
  return JSON.stringify([vault, id]);
}

/** Owns the tab session and publishes immutable snapshots and Mod events (ADR-0012). */
export class DocumentsService extends Service implements DocumentsApi {
  readonly events: EventsEmitter<DocumentsEvents>;
  private readonly listeners = new Set<(snapshot: DocumentsSnapshot) => void>();
  private published: DocumentsSnapshot = Object.freeze({
    tabs: Object.freeze([]),
    activeId: null,
    revision: 0,
  });
  private vault: Vault | null = null;
  private tabs: OpenDocument[] = [];
  private active: OpenDocument | null = null;
  private readonly pendingOpens = new Map<DocumentId, PendingOpen>();
  /** Includes writes already handed to the host, even after detaching and reattaching a vault. */
  private readonly retiring = new Map<
    string,
    { vault: string | undefined; id: DocumentId; done: Promise<void> }
  >();
  private openSeq = 0;
  private navigations = 0;
  private wanted: PendingOpen | null = null;
  private sessionEpoch = 0;

  constructor(ctx: Context, kernel: Kernel) {
    super(ctx, "documents");
    this.events = kernel.createEvents<DocumentsEvents>(ctx, { label: "documents" });
  }

  private find(id: DocumentId): OpenDocument | undefined {
    return this.tabs.find((doc) => doc.id === id);
  }

  snapshot(): DocumentsSnapshot {
    return this.published;
  }
  getText(id: DocumentId): string {
    return this.find(id)?.content ?? "";
  }
  getDiskVersion(id: DocumentId) {
    return this.find(id)?.diskVersion;
  }
  getKind(id: DocumentId): EditorViewKind | null {
    return this.find(id)?.kind ?? null;
  }
  getActiveId(): DocumentId | null {
    return this.active?.id ?? null;
  }
  getVaultPath(): string | null {
    return this.vault?.path ?? null;
  }

  subscribe(listener: (snapshot: DocumentsSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private publish(): void {
    this.published = Object.freeze({
      tabs: Object.freeze(this.tabs.map((doc) => doc.status())),
      activeId: this.getActiveId(),
      revision: this.published.revision + 1,
    });
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(this.published);
      } catch (error) {
        console.error("[lore:documents] snapshot listener failed", error);
      }
    }
  }

  private readonly onUpdate = (doc: OpenDocument, event: DocumentUpdate): void => {
    if (!this.tabs.includes(doc)) return;
    this.publish();
    if (event === "status") return;
    if (event === "reload") this.events.emit("reload", doc.id);
    if (event === "saved" || event === "failed") this.events.emit("save", doc.id, event);
    if (this.tabs.includes(doc)) this.events.emit("change", doc.id, doc.status());
  };

  // ---- Opening and activation -------------------------------------------

  async open(id: DocumentId, options: OpenDocumentOptions = {}): Promise<void> {
    const vault = this.vault;
    if (!vault) throw new Error("documents: no vault is open");
    if (vault.closedPaths?.affected(id)) {
      throw new Error(`正在${vault.closedPaths.operation}此路径，请稍后再打开。`);
    }
    const activate = options.activate ?? true;
    const existing = this.find(id);
    if (existing) {
      if (activate) {
        existing.setRecoveryHidden(false);
        await this.activate(id);
      }
      return;
    }
    let request = this.pendingOpens.get(id);
    const joined = request !== undefined;
    if (!request) {
      request = { seq: ++this.openSeq, activation: 0, done: Promise.resolve() };
      this.pendingOpens.set(id, request);
    }
    if (activate) {
      request.activation = ++this.navigations;
      this.wanted = request;
    }
    if (!joined) request.done = this.readDocument(vault, id, options.title ?? id, request);
    return request.done;
  }

  private async readDocument(
    vault: Vault,
    id: DocumentId,
    title: string,
    request: PendingOpen,
  ): Promise<void> {
    const read = await this.readForOpen(vault, id, request);
    if (!read) return;
    // From here nothing awaits: the tab exists before any other request can run.
    this.pendingOpens.delete(id);
    const doc = new OpenDocument(
      id,
      title,
      request.seq,
      vault.store,
      read.stored,
      read.log,
      this.onUpdate,
    );
    const index = this.tabs.findIndex((tab) => tab.seq > doc.seq);
    this.tabs.splice(index < 0 ? this.tabs.length : index, 0, doc);
    this.publish();
    this.events.emit("open", id);
    if (this.wanted === request && this.tabs.includes(doc)) {
      this.wanted = null;
      this.setActive(doc);
    }
  }

  /**
   * The file and recovery log for a pending open, or `null` once the request
   * was cancelled. Removing a request from the map cancels it, even on an
   * immediate same-path reopen.
   */
  private async readForOpen(
    vault: Vault,
    id: DocumentId,
    request: PendingOpen,
  ): Promise<{ stored: StoredDocument; log: RecoverySource } | null> {
    const current = () => this.pendingOpens.get(id) === request;
    try {
      const previous = this.retiring.get(retireKey(vault.path, id))?.done;
      if (previous) await previous;
      if (!current()) return null;
      const stored = await vault.store.open(id);
      if (!current()) return null;
      const log = await readRecovery(vault.store, id);
      return current() ? { stored, log } : null;
    } catch (error) {
      if (!current()) return null;
      this.cancelOpen(id, request);
      throw error;
    }
  }

  private cancelOpen(id: DocumentId, request: PendingOpen): void {
    this.pendingOpens.delete(id);
    if (this.wanted !== request) return;
    this.wanted = null;
    for (const pending of this.pendingOpens.values()) {
      if (pending.activation > (this.wanted?.activation ?? 0)) this.wanted = pending;
    }
  }

  /** Path mutations must not rename/delete a file underneath a still-loading tab. */
  async waitForPendingOpens(predicate: (id: DocumentId) => boolean = () => true): Promise<void> {
    const epoch = this.sessionEpoch;
    while (epoch === this.sessionEpoch) {
      const pending = [...this.pendingOpens].filter(([id]) => predicate(id));
      if (!pending.length) return;
      await Promise.allSettled(pending.map(([, request]) => request.done));
    }
  }

  /** A tab can already be gone while its last log write or clear is still queued. */
  async withClosedPaths<T>(
    affected: (id: DocumentId) => boolean,
    change: () => Promise<T>,
    operation: "重命名" | "删除" | "新建" | "修改章节标题" = "重命名",
  ): Promise<T> {
    const vault = this.vault;
    if (
      !vault ||
      vault.closedPaths ||
      this.tabs.some((tab) => affected(tab.id)) ||
      [...this.pendingOpens.keys()].some(affected)
    ) {
      throw new Error(`${operation}前文档状态已变化，请重试。`);
    }
    vault.closedPaths = { affected, operation };
    try {
      // Rust resolves the rename destination, so include any previous occupant.
      // Deletion only needs the source subtree.
      await Promise.all(
        [...this.retiring.values()]
          .filter(
            (task) => task.vault === vault.path && (operation === "重命名" || affected(task.id)),
          )
          .map((task) => task.done),
      );
      if (vault !== this.vault) throw new Error(`书库已变更，已取消${operation}。`);
      return await change();
    } finally {
      delete vault.closedPaths;
    }
  }

  async activate(id: DocumentId): Promise<void> {
    const doc = this.find(id);
    if (!doc) return;
    this.navigations++;
    this.wanted = null;
    this.setActive(doc);
  }

  private setActive(doc: OpenDocument): void {
    if (this.active === doc) return;
    void this.flush(this.getActiveId());
    this.active = doc;
    this.publish();
    this.events.emit("activate", doc.id);
  }

  // ---- Single-document commands -----------------------------------------

  updateContent(id: DocumentId, text: string): void {
    this.find(id)?.edit(text);
  }

  async save(id: DocumentId, options: SaveDocumentOptions = {}): Promise<boolean> {
    return this.find(id)?.save(options.overwrite) ?? false;
  }

  retry(id: DocumentId): Promise<boolean> {
    return this.save(id);
  }

  async reload(id: DocumentId, guard?: ExternalChangeGuard): Promise<void> {
    await this.find(id)?.loadFromDisk(guard);
  }

  async applyExternalChanges(
    changes: readonly ExternalChange[],
    guard?: ExternalChangeGuard,
  ): Promise<void> {
    // Capture every affected instance before waiting on any of them.
    const updates: Promise<void>[] = [];
    for (const doc of this.tabs) {
      const deleted = changes.some(
        (change) =>
          change.kind === "deleted" &&
          (change.relPath === doc.id || doc.id.startsWith(`${change.relPath}/`)),
      );
      if (deleted || changes.some((change) => change.relPath === doc.id)) {
        updates.push(doc.refresh(deleted ? "deleted" : "modified", guard));
      }
    }
    await Promise.all(updates);
  }

  restoreRecovery(id: DocumentId): void {
    this.find(id)?.resolveRecovery(true);
  }
  discardRecovery(id: DocumentId): void {
    this.find(id)?.resolveRecovery(false);
  }
  dismissRecovery(id: DocumentId): void {
    this.find(id)?.setRecoveryHidden(true);
  }
  cancelPending(id: DocumentId): void {
    this.find(id)?.cancelPending();
  }

  async acceptNormalization(id: DocumentId): Promise<boolean> {
    const doc = this.find(id);
    if (doc?.decision?.kind !== "normalize") return false;
    const { closing, overwrite } = doc.decision;
    doc.acceptConversion();
    const saved = await doc.save(overwrite);
    if (closing && saved && doc.settled) this.remove(doc);
    return saved;
  }

  discardAndClose(id: DocumentId): void {
    const doc = this.find(id);
    if (doc?.decision) this.remove(doc, true);
  }

  async close(id: DocumentId): Promise<void> {
    const request = this.pendingOpens.get(id);
    if (request) return this.cancelOpen(id, request);
    const doc = this.find(id);
    if (!doc) return;
    if (!doc.decision && !doc.failure && doc.dirty) await doc.save();
    if (doc.settled) this.remove(doc);
    else doc.requestClose();
  }

  private remove(doc: OpenDocument, discard = false): void {
    const index = this.tabs.indexOf(doc);
    if (index < 0) return;
    this.retire(doc, discard);
    this.tabs.splice(index, 1);
    const wasActive = this.active === doc;
    if (wasActive) this.active = this.tabs[index] ?? this.tabs[index - 1] ?? null;
    this.publish();
    this.events.emit("close", doc.id);
    if (wasActive) this.events.emit("activate", this.getActiveId());
  }

  private retire(doc: OpenDocument, discard = false): void {
    const done = doc.dispose(discard);
    if (!done) return;
    const vault = this.vault?.path;
    const key = retireKey(vault, doc.id);
    this.retiring.set(key, { vault, id: doc.id, done });
    void done.then(() => {
      if (this.retiring.get(key)?.done === done) this.retiring.delete(key);
    });
  }

  // ---- Bounded persistence before leaving -------------------------------

  async flush(id: DocumentId | null): Promise<void> {
    const doc = id === null ? null : this.find(id);
    if (doc && !doc.failure && !doc.decision && doc.dirty) await doc.save();
  }

  async flushAll(purpose: FlushPurpose = "switch-vault"): Promise<FlushResult> {
    const epoch = this.sessionEpoch;
    const action = purpose === "exit" ? "退出" : "切换书库";
    for (let pass = 0; pass <= MAX_FLUSH_PASSES; pass++) {
      // The last pass only checks: a successful final write is still a success.
      const blocked = this.tabs.find((doc) => doc.decision) ?? this.tabs.find((doc) => doc.failure);
      if (blocked) return refusal(blocked, action, false);
      const dirty = this.tabs.filter((doc) => doc.dirty);
      if (dirty.length === 0) return { ok: true };
      if (pass === MAX_FLUSH_PASSES) break;
      for (const doc of dirty) {
        if (!this.tabs.includes(doc)) continue;
        if (doc.decision || doc.failure) return refusal(doc, action, false);
        await doc.writeOnce();
        if (epoch !== this.sessionEpoch)
          return { ok: false, reason: `书库已变更，已取消${action}。` };
        if (this.tabs.includes(doc) && (doc.decision || doc.failure))
          return refusal(doc, action, true);
      }
    }
    return { ok: false, reason: `保存期间正文仍在变化，已取消${action}。请稍后再试。` };
  }

  // ---- Vault and session ------------------------------------------------

  attachVault(path: string, store: DocumentStore): void {
    if (this.tabs.length || this.pendingOpens.size) {
      throw new Error("documents: close all documents before attaching another vault");
    }
    this.sessionEpoch++;
    this.vault = { path, store };
  }

  detachVault(): void {
    this.dropAll(true);
  }
  closeAll(): void {
    this.dropAll(false);
  }

  private dropAll(detach: boolean, announce = true): void {
    this.sessionEpoch++;
    const closed = this.tabs;
    const hadActive = this.active !== null;
    for (const doc of closed) this.retire(doc);
    this.tabs = [];
    this.pendingOpens.clear();
    this.wanted = null;
    this.active = null;
    // The empty snapshot must not overwrite the session of the vault we just left.
    if (detach) this.vault = null;
    this.publish();
    if (!announce) return;
    for (const doc of closed) this.events.emit("close", doc.id);
    if (hadActive) this.events.emit("activate", null);
  }

  session(): DocumentsSession {
    return { tabs: this.tabs.map((doc) => doc.id), activeId: this.getActiveId() };
  }

  async restoreSession(
    session: DocumentsSession,
    titleOf: (id: DocumentId) => string | undefined,
  ): Promise<void> {
    const navigations = this.navigations;
    const epoch = this.sessionEpoch;
    await Promise.all(
      session.tabs.slice(0, MAX_RESTORED_TABS).map(async (id) => {
        if (this.find(id) || this.pendingOpens.has(id)) return;
        const title = titleOf(id);
        if (title === undefined) return;
        try {
          await this.open(id, { title, activate: false });
        } catch {
          // A previously open file may have been removed or become unreadable.
        }
      }),
    );
    if (epoch !== this.sessionEpoch || this.navigations !== navigations) return;
    const target = session.activeId !== null ? this.find(session.activeId) : undefined;
    const next = target ?? this.active ?? this.tabs.at(-1);
    if (next) await this.activate(next.id);
  }

  clear(): void {
    this.dropAll(true, false);
    this.listeners.clear();
    this.events.dispose();
  }
}

function refusal(doc: OpenDocument, action: string, justFailed: boolean): FlushResult {
  if (doc.decision) {
    const reason = doc.dirty ? "有未保存的修改需要你先确认" : "有未完成的确认需要你先回应";
    return { ok: false, reason: `“${doc.title}”${reason}，已取消${action}。` };
  }
  const detail = doc.failure?.message.replace(/[。.!！\s]+$/u, "");
  return {
    ok: false,
    reason: justFailed
      ? `“${doc.title}”的修改未能写入磁盘${detail ? `：${detail}` : ""}。已取消${action}。`
      : `当前书库有保存失败的标签：“${doc.title}”${detail ? `（${detail}）` : ""}，已取消${action}。请先处理该标签。`,
  };
}
