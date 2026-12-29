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
import type {
  DocumentSourceVersion,
  DocumentStore,
  ExternalChange,
  ExternalChangeGuard,
  StoredDocument,
} from "./store";

const MAX_RESTORED_TABS = 20;
/** A forced teardown belongs only to the Cordis root, never a vault switch. */
export const disposeDocuments = Symbol("disposeDocuments");

export interface DocumentsSession {
  readonly tabs: readonly DocumentId[];
  readonly activeId: DocumentId | null;
}

export type FlushResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };
export type FlushPurpose = "switch-vault" | "exit";

type PathOperation = "重命名" | "删除" | "删除草稿" | "新建" | "导入" | "修改章节标题" | "核对";
type PathPredicate = (id: DocumentId) => boolean;

interface Vault {
  readonly path: string;
  readonly store: DocumentStore;
}

interface ReservedPaths {
  readonly affected: PathPredicate;
  readonly operation: PathOperation;
}

interface PendingOpen {
  /** Request order determines tab placement, even for out-of-order reads. */
  readonly seq: number;
  /** A joined request can move activation forward without moving the tab. */
  activation: number;
  /** A search hit may be withdrawn while its file is being read. */
  accept?: (text: string) => boolean;
  keepTab?: boolean;
  done: Promise<void>;
}

/** Work a closed document left with the host is filed under its files, not its store. */
function retireKey(vault: string | undefined, id: DocumentId): string {
  return JSON.stringify([vault, id]);
}

function sourceChanged(): Error {
  return new Error("文档状态已变化，请重新核对后重试。");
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
  // A new session on the same vault cannot race a mutation already dispatched.
  private readonly reservations = new Map<string, ReservedPaths>();
  /** Includes writes already handed to the host, even after detaching and reattaching a vault. */
  private readonly retiring = new Map<
    string,
    { vault: string | undefined; id: DocumentId; done: Promise<void> }
  >();
  private openSeq = 0;
  private navigations = 0;
  private wanted: PendingOpen | null = null;
  private sessionEpoch = 0;
  private exitLock?: symbol;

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
    if (event === "status" || !this.tabs.includes(doc)) return;
    if (event === "reload") this.events.emit("reload", doc.id);
    if (event === "saved" || event === "failed") this.events.emit("save", doc.id, event);
    if (this.tabs.includes(doc)) this.events.emit("change", doc.id, doc.status());
  };

  // ---- Opening and activation -------------------------------------------

  async open(
    id: DocumentId,
    options: OpenDocumentOptions = {},
    accept?: (text: string) => boolean,
  ): Promise<void> {
    this.assertEditable();
    const vault = this.vault;
    if (!vault) throw new Error("documents: no vault is open");
    const reserved = this.reservations.get(vault.path);
    if (reserved?.affected(id)) {
      throw new Error(`正在${reserved.operation}此路径，请稍后再打开。`);
    }
    const activate = options.activate ?? true;
    const existing = this.find(id);
    if (existing) {
      if (accept && !accept(existing.content)) return;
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
    if (!accept) request.keepTab = true;
    if (activate) {
      request.accept = accept;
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
    if (!read || this.pendingOpens.get(id) !== request || this.vault !== vault) return;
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
    if (request.accept && (!request.accept(doc.content) || this.wanted !== request)) {
      if (this.wanted === request) this.wanted = null;
      if (!request.keepTab) return;
    }
    const index = this.tabs.findIndex((tab) => tab.seq > doc.seq);
    this.tabs.splice(index < 0 ? this.tabs.length : index, 0, doc);
    this.publish();
    if (!this.tabs.includes(doc)) return;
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
      const log = await readRecovery(vault.store, id, stored);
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

  /** Prepare a whole set before closing any tab. The published status can lag
   * the last edit, so both checks use the original live document instances. */
  async prepareSources(ids: readonly DocumentId[]): Promise<readonly DocumentSourceVersion[]> {
    const epoch = this.sessionEpoch;
    if (!this.vault || new Set(ids).size !== ids.length) throw sourceChanged();
    const selected = ids.map((id) => {
      const doc = this.find(id);
      if (!doc) throw sourceChanged();
      if (doc.decision || doc.failure)
        throw new Error("“" + doc.title + "”还有未处理的保存确认或保存错误，请先处理后重试。");
      return { doc, source: doc.captureSource() };
    });
    for (const item of selected) {
      const { doc, source } = item;
      if (!source.current() || doc.decision || doc.failure) throw sourceChanged();
      if (doc.dirty) {
        if (!(await doc.save()))
          throw new Error("“" + doc.title + "”未能保存，已取消操作。请先处理该标签后重试。");
        item.source = doc.captureSource();
      }
    }
    // Ordinary saves need not wait for the local record queue. A source token
    // covers associated files too, so it must be acquired after those releases.
    await Promise.all(selected.map(({ doc }) => doc.draftWork));
    if (
      epoch !== this.sessionEpoch ||
      selected.some(
        ({ doc, source }) => !source.current() || !doc.settled || doc.draftWork !== null,
      )
    )
      throw sourceChanged();
    return selected.map(({ source }) => source.value);
  }

  /** Hold a known subtree closed while the host mutates it. */
  withClosedPaths<T>(
    affected: PathPredicate,
    change: (occupied: readonly DocumentId[]) => Promise<T>,
    operation: PathOperation = "重命名",
  ): Promise<T> {
    return this.reservePaths(change, operation, affected, affected);
  }

  /** The host chooses the actual name. Keep openings stable until it has checked
   * the selected path against every open document and in-flight open request. */
  withReservedPaths<T>(
    change: (occupied: readonly DocumentId[]) => Promise<T>,
    operation: PathOperation = "新建",
    mustBeClosed?: PathPredicate,
  ): Promise<T> {
    return this.reservePaths(change, operation, () => true, mustBeClosed);
  }

  private async reservePaths<T>(
    change: (occupied: readonly DocumentId[]) => Promise<T>,
    operation: PathOperation,
    affected: PathPredicate,
    mustBeClosed?: PathPredicate,
  ): Promise<T> {
    this.assertEditable();
    const vault = this.vault;
    const epoch = this.sessionEpoch;
    // Capture before the first await. A tab which closes during the wait can
    // still have a draft write or clear in flight and remains reserved.
    const occupied = Object.freeze([
      ...this.tabs.map((doc) => doc.id),
      ...this.pendingOpens.keys(),
    ]);
    const closed = mustBeClosed ? occupied.filter(mustBeClosed) : [];
    if (!vault || this.reservations.has(vault.path)) {
      throw new Error(`${operation}前文档状态已变化，请重试。`);
    }
    if (closed.length) {
      throw new Error(
        `${operation}前文档状态已变化：“${closed.join("”、“")}”仍有标签打开或正在读取，请先关闭后再操作。`,
      );
    }
    this.reservations.set(vault.path, { affected, operation });
    try {
      await Promise.all(
        [...this.retiring.values()]
          .filter(
            (task) => task.vault === vault.path && (operation === "重命名" || affected(task.id)),
          )
          .map((task) => task.done),
      );
      if (vault !== this.vault || epoch !== this.sessionEpoch)
        throw new Error(`书库已变更，已取消${operation}。`);
      return await change(occupied);
    } finally {
      this.reservations.delete(vault.path);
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
    const navigation = this.navigations;
    // Flushing can synchronously publish "saving" and trigger a navigation.
    void this.flush(this.getActiveId());
    if (navigation !== this.navigations || !this.tabs.includes(doc)) return;
    this.active = doc;
    this.publish();
    if (this.active === doc) this.events.emit("activate", doc.id);
  }

  // ---- Single-document commands -----------------------------------------

  updateContent(id: DocumentId, text: string): void {
    this.assertEditable();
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
    this.assertEditable();
    this.find(id)?.resolveRecovery(true);
  }
  discardRecovery(id: DocumentId): void {
    this.assertEditable();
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
    const { closing } = doc.decision;
    const saved = await doc.acceptConversion();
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
    const epoch = this.sessionEpoch;
    const next = this.active;
    this.publish();
    if (epoch !== this.sessionEpoch) return;
    this.events.emit("close", doc.id);
    if (wasActive && epoch === this.sessionEpoch && next === this.active)
      this.events.emit("activate", this.getActiveId());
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
    const draftWork = () =>
      [
        ...this.tabs.map((doc) => doc.draftWork),
        ...[...this.retiring.values()].map((task) => task.done),
      ].filter((task): task is Promise<void> => task !== null);
    let saves = 0;
    for (;;) {
      // The final check only inspects: a successful last write is still a success.
      const blocked = this.tabs.find((doc) => doc.decision) ?? this.tabs.find((doc) => doc.failure);
      if (blocked) return refusal(blocked, action, false);
      const dirty = this.tabs.filter((doc) => doc.dirty);
      if (dirty.length === 0) {
        if (purpose !== "exit") return { ok: true };
        const pending = draftWork();
        if (pending.length === 0) return { ok: true };
        await Promise.allSettled(pending);
        if (epoch !== this.sessionEpoch)
          return { ok: false, reason: `书库已变更，已取消${action}。` };
        continue;
      }
      if (saves >= MAX_FLUSH_PASSES) break;
      saves++;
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
    this.assertEditable();
    if (this.vault) throw new Error("documents: detach the current vault before attaching another");
    this.sessionEpoch++;
    this.vault = { path, store };
  }

  private assertEditable(): void {
    if (this.exitLock) throw new Error("正在退出，无法修改文档。");
  }

  private get settled(): boolean {
    return !this.exitLock && this.reservations.size === 0 && this.tabs.every((doc) => doc.settled);
  }

  /** Freeze new edits in the same turn as the final check. Only the caller
   * running the native close request can resume editing if it fails. */
  lockForExit(): () => void {
    if (!this.settled) throw new Error("仍有新的编辑或进行中的操作，已取消退出。");
    const lock = Symbol();
    this.exitLock = lock;
    return () => {
      if (this.exitLock === lock) this.exitLock = undefined;
    };
  }

  /** Check the live instances in the same turn as detaching. A throttled
   * snapshot or the answer to an earlier flush can already be out of date. */
  detachIfSettled(): boolean {
    if (!this.vault || !this.settled) return false;
    this.detach(true);
    return true;
  }

  private detach(announce: boolean): void {
    this.sessionEpoch++;
    const closed = this.tabs;
    const hadActive = this.active !== null;
    for (const doc of closed) this.retire(doc);
    this.tabs = [];
    this.pendingOpens.clear();
    this.wanted = null;
    this.active = null;
    // The empty snapshot must not overwrite the session of the vault we just left.
    this.vault = null;
    const epoch = this.sessionEpoch;
    this.publish();
    if (!announce) return;
    for (const doc of closed) {
      if (epoch !== this.sessionEpoch) return;
      this.events.emit("close", doc.id);
    }
    if (hadActive && epoch === this.sessionEpoch) this.events.emit("activate", null);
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

  async [disposeDocuments](): Promise<void> {
    this.exitLock = Symbol();
    this.detach(false);
    this.listeners.clear();
    this.events.dispose();
    await Promise.all([...this.retiring.values()].map((entry) => entry.done));
  }
}

function refusal(doc: OpenDocument, action: string, justFailed: boolean): FlushResult {
  if (doc.failure?.kind === "unconfirmed") {
    return {
      ok: false,
      reason: `“${doc.title}”的写入结果待核对，已取消${action}。请先核对磁盘内容。`,
    };
  }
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
