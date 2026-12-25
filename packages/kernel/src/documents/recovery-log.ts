import type { DocumentId, DocumentRecovery } from "@loreapp/mod-api";

import { errorText, type DocumentStore } from "./store";

const RECOVERY_DELAY_MS = 400;
const RECOVERY_MAX_WAIT_MS = 3000;

/**
 * Only a log this session owns may be cleared, and a failed read is no proof that
 * it owns one. Text still in the editor outranks a log that stays unreadable.
 */
export type RecoverySource =
  | { kind: "owned" }
  | { kind: "unreadable"; error: string }
  | { kind: "found"; log: DocumentRecovery; hidden: boolean };

export async function readRecovery(store: DocumentStore, id: DocumentId): Promise<RecoverySource> {
  try {
    const log = await store.readRecovery?.(id);
    return log
      ? { kind: "found", log: Object.freeze({ ...log }), hidden: false }
      : { kind: "owned" };
  } catch (error) {
    return { kind: "unreadable", error: `读取恢复日志失败：${errorText(error)}` };
  }
}

/** One writer per open tab. The next incarnation waits for finish() before reading. */
export class RecoveryLog {
  private readonly store: DocumentStore;
  private readonly id: DocumentId;
  private readonly notify: () => void;
  /** The text this document last read from or wrote to the file. */
  private readonly disk: () => string;
  private source: RecoverySource;
  private pending?: {
    draft: string;
    debounce: ReturnType<typeof setTimeout>;
    maxWait: ReturnType<typeof setTimeout>;
  };
  private tail: Promise<void> | null = null;
  error: string | null;

  constructor(
    store: DocumentStore,
    id: DocumentId,
    source: RecoverySource,
    disk: () => string,
    notify: () => void,
  ) {
    this.store = store;
    this.id = id;
    this.notify = notify;
    this.disk = disk;
    this.error = source.kind === "unreadable" ? source.error : null;
    this.source = this.settle(source);
    if (this.source.kind === "owned" && source.kind === "found") this.sync(null);
  }

  /** A log whose text is already what the file says is no draft to decide about. */
  private settle(source: RecoverySource): RecoverySource {
    return source.kind === "found" && source.log.content === this.disk()
      ? { kind: "owned" }
      : source;
  }

  get prompt(): DocumentRecovery | null {
    return this.source.kind === "found" && !this.source.hidden ? this.source.log : null;
  }

  hide(hidden: boolean): boolean {
    if (this.source.kind !== "found" || this.source.hidden === hidden) return false;
    this.source.hidden = hidden;
    return true;
  }

  /** Restore, discard, or successfully save the current text: the decision is final. */
  take(): DocumentRecovery | null {
    if (this.source.kind !== "found") return null;
    const { log } = this.source;
    this.source = { kind: "owned" };
    return log;
  }

  /** Null clears a settled draft. Failures and conflicts bypass the edit debounce. */
  sync(draft: string | null, immediate = false): void {
    if (this.source.kind === "found") return;
    if (draft === null || immediate) {
      this.cancelPending();
      this.enqueue(draft);
      return;
    }
    if (!this.store.writeRecovery) return;

    // Edits move the debounce, but the first edit fixes the deadline for this batch.
    clearTimeout(this.pending?.debounce);
    this.pending = {
      draft,
      debounce: setTimeout(this.flushPending, RECOVERY_DELAY_MS),
      maxWait: this.pending?.maxWait ?? setTimeout(this.flushPending, RECOVERY_MAX_WAIT_MS),
    };
  }

  finish(): Promise<void> | null {
    this.cancelPending();
    return this.tail;
  }

  private readonly flushPending = (): void => {
    if (!this.pending) return;
    const { draft } = this.pending;
    this.cancelPending();
    this.enqueue(draft);
  };

  private cancelPending(): void {
    if (!this.pending) return;
    clearTimeout(this.pending.debounce);
    clearTimeout(this.pending.maxWait);
    this.pending = undefined;
  }

  private enqueue(draft: string | null): void {
    if (!(draft === null ? this.store.clearRecovery : this.store.writeRecovery)) return;
    // A step that fails must neither block the steps behind it nor surface as a rejection.
    const run = (): Promise<void> =>
      this.apply(draft).catch((error) => {
        console.warn("[lore:documents] recovery log step failed", error);
      });
    const operation = (this.tail ?? Promise.resolve()).then(run, run);
    this.tail = operation;
    void operation.then(() => {
      if (this.tail === operation) this.tail = null;
    });
  }

  private async apply(draft: string | null): Promise<void> {
    if (this.source.kind === "found") return;
    if (this.source.kind === "unreadable") {
      // A failed read is not evidence that no log exists: look again before touching the file.
      this.source = this.settle(await readRecovery(this.store, this.id));
      if (this.source.kind === "unreadable" && draft !== null) {
        // Still unreadable while there is text to protect: the draft in the editor comes first.
        this.source = { kind: "owned" };
      }
      if (this.source.kind !== "owned") {
        // Edits may have started another batch while the log was being read.
        if (this.source.kind === "found") this.cancelPending();
        this.error = this.source.kind === "unreadable" ? this.source.error : null;
        this.notify();
        return;
      }
    }
    let error: string | null = null;
    try {
      if (draft === null) await this.store.clearRecovery?.(this.id);
      else await this.store.writeRecovery?.(this.id, draft);
    } catch (cause) {
      error = `${draft === null ? "清理" : "写入"}恢复日志失败：${errorText(cause)}`;
    }
    if (this.error !== error) {
      this.error = error;
      this.notify();
    }
  }
}
