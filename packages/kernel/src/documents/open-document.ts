import type { DocumentId, DocumentStatus } from "@loreapp/mod-api";

import { RecoveryLog, type RecoverySource } from "./recovery-log";
import {
  errorText,
  hasCode,
  type DocumentStore,
  type ExternalChangeGuard,
  type ExternalChangeKind,
  type SaveDocumentInput,
  type StoredDocument,
} from "./store";

const AUTOSAVE_DELAY_MS = 2000;
const STATUS_SYNC_DELAY_MS = 150;
export const MAX_FLUSH_PASSES = 4;

const CONFLICT = "文件已在外部修改。为保护你的内容，本次没有写入磁盘。";
const MODIFIED = "文件已在外部修改。本地修改已保留在编辑器中，尚未写入磁盘。";
const DELETED = "文件已在外部删除。本地内容已保留在编辑器中，尚未写入磁盘。";

type Failure = { readonly message: string; readonly conflict: boolean };
type Decision = { kind: "discard" } | { kind: "normalize"; overwrite: boolean; closing: boolean };
type Phase =
  | { kind: "idle"; failure: Failure | null; decision: Decision | null }
  | { kind: "writing"; done: Promise<boolean> };

export type DocumentUpdate = "status" | "change" | "saved" | "failed" | "reload";

/** One lifetime, not one path. Only this instance can advance its disk baseline. */
export class OpenDocument {
  readonly id: DocumentId;
  readonly title: string;
  readonly seq: number;
  private readonly store: DocumentStore;
  private readonly notify: (doc: OpenDocument, event: DocumentUpdate) => void;
  private readonly recovery: RecoveryLog;
  private disk: StoredDocument;
  private text: string;
  private phase: Phase = { kind: "idle", failure: null, decision: null };
  private closed = false;
  /** Bumped by every read and write start; a read is stale once a newer one has begun. */
  private readVersion = 0;
  private loading: Promise<void> | null = null;
  private conversionAccepted = false;
  private editVersion = 0;
  private wordCount?: number;
  private statusTimer?: ReturnType<typeof setTimeout>;
  private saveTimer?: ReturnType<typeof setTimeout>;

  constructor(
    id: DocumentId,
    title: string,
    seq: number,
    store: DocumentStore,
    disk: StoredDocument,
    log: RecoverySource,
    notify: (doc: OpenDocument, event: DocumentUpdate) => void,
  ) {
    this.id = id;
    this.title = title;
    this.seq = seq;
    this.store = store;
    this.disk = disk;
    this.text = disk.content;
    this.notify = notify;
    this.recovery = new RecoveryLog(
      store,
      id,
      log,
      () => this.disk.content,
      () => this.notify(this, "change"),
    );
  }

  get content(): string {
    return this.text;
  }
  get kind() {
    return this.disk.kind;
  }
  get decision(): Decision | null {
    return this.phase.kind === "idle" ? this.phase.decision : null;
  }
  get failure(): Failure | null {
    return this.phase.kind === "idle" ? this.phase.failure : null;
  }

  get dirty(): boolean {
    // Even undo to the old baseline is not safe while a different snapshot is being written.
    return (
      this.phase.kind === "writing" ||
      this.failure?.conflict === true ||
      this.text !== this.disk.content
    );
  }

  get settled(): boolean {
    return !this.closed && !this.dirty && !this.decision && !this.failure;
  }

  private get needsNormalization(): boolean {
    const { encoding, newline, bom, lossy } = this.disk;
    return encoding !== "UTF-8" || newline !== "lf" || bom || lossy;
  }

  status(): DocumentStatus {
    const { encoding, newline, bom, lossy } = this.disk;
    const dirty = this.dirty;
    const saveState =
      this.phase.kind === "writing" ? "saving" : this.failure ? "error" : dirty ? "dirty" : "saved";
    // Compute on publication, not per keystroke or per unrelated tab update.
    this.wordCount ??= this.text.replace(/\s/g, "").length;
    return Object.freeze({
      id: this.id,
      title: this.title,
      kind: this.kind,
      encoding,
      newline,
      bom,
      lossy,
      saveState,
      hasUnsaved: dirty,
      wordCount: this.wordCount,
      needsNormalization: this.needsNormalization,
      saveError: this.failure?.message ?? null,
      conflict: this.failure?.conflict ?? false,
      pending: this.decision?.kind ?? null,
      recovery: this.store.requiresExplicitOverwrite && dirty ? null : this.recovery.prompt,
      recoveryError: this.recovery.error,
    });
  }

  edit(text: string): void {
    if (text === this.text) return;
    this.setText(text);
    this.settle();
    this.recovery.sync(this.dirty ? text : null);
    this.scheduleSave();
    this.statusTimer ??= setTimeout(() => {
      this.statusTimer = undefined;
      this.notify(this, "change");
    }, STATUS_SYNC_DELAY_MS);
  }

  private setText(text: string): void {
    this.text = text;
    this.editVersion++;
    this.wordCount = undefined;
  }

  private scheduleSave(): void {
    clearTimeout(this.saveTimer);
    if (this.dirty && !this.failure && !this.decision) {
      this.saveTimer = setTimeout(() => {
        void this.save();
      }, AUTOSAVE_DELAY_MS);
    }
  }

  private stopTimers(): void {
    clearTimeout(this.statusTimer);
    this.statusTimer = undefined;
    clearTimeout(this.saveTimer);
  }

  /** A user-initiated save can retry a failure; overwrite authority is single-use. */
  async save(overwrite = false): Promise<boolean> {
    for (let pass = 0; pass < MAX_FLUSH_PASSES; pass++) {
      if (this.settled) return true;
      if (pass > 0 && this.failure) return false;
      if (!(await this.writeOnce(pass === 0 && overwrite))) return false;
    }
    return this.settled;
  }

  /** Join or write exactly one snapshot. The caller, not this task, owns the retry budget. */
  writeOnce(overwrite = false): Promise<boolean> {
    if (this.closed || this.decision) return Promise.resolve(false);
    if (this.phase.kind === "writing") return this.phase.done;
    if (!this.dirty) return Promise.resolve(this.settled);
    if (!overwrite && this.store.requiresExplicitOverwrite && this.failure?.conflict) {
      return Promise.resolve(false);
    }
    this.stopTimers();
    if (this.needsNormalization && !this.conversionAccepted) {
      this.phase.decision = { kind: "normalize", overwrite, closing: false };
      this.notify(this, "change");
      return Promise.resolve(false);
    }
    const input = {
      relPath: this.id,
      content: this.text,
      providerIdentity: this.disk.providerIdentity,
      expectedMtimeMs: overwrite ? null : this.disk.mtimeMs,
      expectedHash: overwrite ? null : this.disk.hash,
    };
    this.readVersion++;
    const conflict = this.failure?.conflict ?? false;
    // Install the shared task before either a host callback or a subscriber can re-enter save().
    const done = Promise.resolve().then(() => this.write(input, conflict));
    this.phase = { kind: "writing", done };
    this.notify(this, "status");
    return done;
  }

  private async write(input: SaveDocumentInput, wasConflict: boolean): Promise<boolean> {
    if (this.closed) return false;
    let result;
    try {
      if (this.store.requiresExplicitOverwrite) {
        await this.recovery.protectBeforeSave(input.content);
        if (this.closed) return false;
        // A newer edit can already be in the journal queue. Never dispatch
        // the older snapshot after it or reuse explicit approval for new text.
        if (this.text !== input.content) {
          if (wasConflict || input.expectedMtimeMs === null) {
            this.fail(
              { conflict: true, message: "等待保存期间正文已变化，请重新核对后决定是否覆盖。" },
              "change",
            );
            return false;
          }
          this.phase = { kind: "idle", failure: null, decision: null };
          if (!this.dirty) this.recovery.sync(null);
          this.scheduleSave();
          this.notify(this, "change");
          return true;
        }
      }
      result = await this.store.save(input);
    } catch (error) {
      if (this.closed) return false;
      const conflict = hasCode(error, "conflict");
      const missingReply = !!this.store.requiresExplicitOverwrite && hasCode(error, "unknown");
      this.fail(
        {
          conflict: conflict || wasConflict || hasCode(error, "write-uncertain") || missingReply,
          message: conflict
            ? CONFLICT
            : missingReply
              ? "写入结果未知，请先核对。" + errorText(error)
              : errorText(error),
        },
        "failed",
      );
      return false;
    }
    if (this.closed) return false;
    this.disk = {
      ...result,
      kind: this.kind,
      providerIdentity: input.providerIdentity,
      content: input.content,
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
      lossy: false,
    };
    this.phase = { kind: "idle", failure: null, decision: null };
    if (!this.dirty) this.recovery.take();
    this.recovery.sync(this.dirty ? this.text : null);
    this.scheduleSave();
    this.notify(this, "saved");
    return true;
  }

  private fail(failure: Failure, event: "failed" | "change"): void {
    this.stopTimers();
    this.phase = { kind: "idle", failure, decision: this.decision };
    // The text may have been undone while the write was out: then nothing failed.
    this.settle();
    this.recovery.sync(this.dirty ? this.text : null, true);
    this.notify(this, this.failure ? event : "change");
  }

  /** A failure is about text that still has to be written; with none left there is nothing to report. */
  private settle(): void {
    if (!this.dirty && !this.decision) this.phase = { kind: "idle", failure: null, decision: null };
  }

  /** The user agreed to convert this file. The answer holds until the file is read again. */
  acceptConversion(): void {
    this.conversionAccepted = true;
    this.cancelPending();
  }

  requestClose(): void {
    if (this.phase.kind === "writing") return;
    if (this.phase.decision?.kind === "normalize") {
      this.phase.decision.closing = true;
    } else if (this.failure) {
      this.phase.decision = { kind: "discard" };
      this.notify(this, "status");
    }
  }

  cancelPending(): void {
    if (this.phase.kind !== "idle" || !this.phase.decision) return;
    this.phase.decision = null;
    this.notify(this, "status");
  }

  setRecoveryHidden(hidden: boolean): void {
    if (this.recovery.hide(hidden)) this.notify(this, "change");
  }

  resolveRecovery(restore: boolean): void {
    // A deferred prompt cannot replace newer edits or join a save already in flight.
    if (this.store.requiresExplicitOverwrite && this.dirty) return;
    const log = this.recovery.take();
    if (!log) return;
    if (restore) {
      this.setText(log.content);
      if (
        this.store.requiresExplicitOverwrite &&
        this.text !== this.disk.content &&
        this.phase.kind === "idle"
      ) {
        this.phase.failure = {
          conflict: true,
          message: "已恢复草稿。请核对后选择“覆盖磁盘”或“加载磁盘”。",
        };
      }
      this.scheduleSave();
    }
    this.recovery.sync(this.dirty ? this.text : null, !restore);
    this.notify(this, restore ? "reload" : "change");
  }

  /**
   * "Load from disk": the text becomes the file on disk and local edits are
   * dropped. A request while one is in flight joins it, like a save.
   */
  loadFromDisk(guard?: ExternalChangeGuard): Promise<void> {
    this.loading ??= this.readFromDisk(guard).finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async readFromDisk(guard?: ExternalChangeGuard): Promise<void> {
    const version = ++this.readVersion;
    const edits = this.editVersion;
    const baseline = this.disk;
    if (this.phase.kind === "writing") await this.phase.done;
    const stored = await this.readDisk(version, guard);
    if (stored === null) {
      // A save in flight or done, or a read that adopted or is about to adopt
      // the disk, already gives this load what it asked for.
      if (
        this.closed ||
        this.phase.kind === "writing" ||
        this.disk !== baseline ||
        (!this.dirty && !this.decision)
      ) {
        return;
      }
      // Nothing else will load the file, so the click achieved nothing: say so.
      throw new Error("文件加载期间磁盘状态又有变化，已取消加载磁盘版本，请重试。");
    }
    if (edits !== this.editVersion) {
      throw new Error("文件加载期间正文又有修改，已取消加载磁盘版本，请重试。");
    }
    this.adopt(stored, "reload");
  }

  /**
   * A watcher notification: a clean document follows the disk, a dirty one
   * keeps its text. A read superseded by a newer read or a write is dropped.
   */
  async refresh(reason: ExternalChangeKind, guard?: ExternalChangeGuard): Promise<void> {
    const version = ++this.readVersion;
    if (this.phase.kind === "writing") {
      // A deletion racing a write may already have been repaired. Read back after the write.
      await this.phase.done;
    } else if (reason === "deleted") {
      this.fail({ conflict: true, message: DELETED }, "change");
      return;
    }
    let stored: StoredDocument | null;
    try {
      stored = await this.readDisk(version, guard);
    } catch (error) {
      if (hasCode(error, "not-found")) this.fail({ conflict: true, message: DELETED }, "change");
      else console.warn("[lore:documents] failed to reload externally changed file", error);
      return;
    }
    if (stored !== null) this.reconcile(stored);
  }

  /**
   * Read the file for the read that owns `version`, waiting for an IME
   * composition before and after. Once a newer read or a write has started,
   * this read is stale: neither its result nor its error may land.
   */
  private async readDisk(
    version: number,
    guard?: ExternalChangeGuard,
  ): Promise<StoredDocument | null> {
    const current = () => !this.closed && version === this.readVersion;
    while (current() && guard?.isComposing()) await guard.whenCompositionSettled();
    if (!current()) return null;
    let stored: StoredDocument;
    try {
      stored = await this.store.open(this.id);
    } catch (error) {
      if (!current()) return null;
      throw error;
    }
    while (current() && guard?.isComposing()) await guard.whenCompositionSettled();
    return current() ? stored : null;
  }

  private reconcile(stored: StoredDocument): void {
    const replaced =
      stored.providerIdentity !== this.disk.providerIdentity ||
      (!!this.store.requiresExplicitOverwrite && stored.kind !== this.disk.kind);
    const unchanged =
      !replaced &&
      stored.content === this.disk.content &&
      stored.mtimeMs === this.disk.mtimeMs &&
      stored.hash === this.disk.hash;
    if (unchanged && !this.failure?.conflict) return;
    if (!this.dirty && !this.decision) {
      this.adopt(stored, "reload");
    } else if (this.store.requiresExplicitOverwrite && this.failure?.conflict) {
      // Equivalent decoded text cannot prove that a provider wrote every byte.
      return;
    } else if (replaced) {
      this.fail(
        {
          conflict: true,
          message: "同一路径的文件身份已变化，已保留本地编辑。请核对后加载磁盘版本。",
        },
        "change",
      );
    } else if (stored.content === this.text) {
      this.adopt(stored, "saved");
    } else {
      this.fail({ conflict: true, message: MODIFIED }, "change");
    }
  }

  private adopt(stored: StoredDocument, event: "reload" | "saved"): void {
    this.stopTimers();
    this.disk = stored;
    this.setText(stored.content);
    this.phase = { kind: "idle", failure: null, decision: null };
    this.conversionAccepted = false;
    this.recovery.hide(false);
    this.recovery.sync(null);
    this.notify(this, event);
  }

  /** No future callback can publish or enqueue new work after this hand-off. */
  dispose(discard: boolean): Promise<void> | null {
    this.closed = true;
    this.stopTimers();
    if (discard) this.recovery.sync(null);
    const log = this.recovery.finish();
    return this.phase.kind === "writing" ? Promise.all([this.phase.done, log]).then(() => {}) : log;
  }
}
