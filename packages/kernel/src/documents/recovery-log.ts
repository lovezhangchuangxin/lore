import type { DocumentId, DocumentRecovery } from "@loreapp/mod-api";

import { CheckpointSession } from "./recovery-checkpoint";
import { RecoveryRecordsSession } from "./recovery-records";
import { errorText, type DocumentStore, type StoredDocument } from "./store";

const RECOVERY_DELAY_MS = 400;
const RECOVERY_MAX_WAIT_MS = 3000;

export type RecoverySource = RecoveryRecordsSession | CheckpointSession | undefined;

export async function readRecovery(
  store: DocumentStore,
  id: DocumentId,
  disk: StoredDocument,
): Promise<RecoverySource> {
  const { recovery } = store;
  if (!recovery) return undefined;
  const source =
    recovery.kind === "records"
      ? new RecoveryRecordsSession(recovery, id, disk)
      : new CheckpointSession(recovery, id, disk);
  await source.read();
  return source;
}

/** One serialized queue per opening. Only its storage strategy decides which
 * record or checkpoint can be retired after another write succeeds. */
export class RecoveryLog {
  private readonly notify: () => void;
  private readonly source: RecoverySource;
  private operationError: string | null = null;
  private readonly commitWarnings = new Set<string>();
  private pending?: {
    draft: string;
    debounce: ReturnType<typeof setTimeout>;
    maxWait: ReturnType<typeof setTimeout>;
  };
  private tail: Promise<void> | null = null;

  constructor(source: RecoverySource, notify: () => void) {
    this.notify = notify;
    this.source = source;
  }

  get error(): string | null {
    return (
      [...this.commitWarnings, this.source?.warning, this.operationError]
        .filter(Boolean)
        .join("；") || null
    );
  }

  get prompt(): DocumentRecovery | null {
    return this.source?.prompt ?? null;
  }

  hide(hidden: boolean): boolean {
    return this.source?.hide(hidden) ?? false;
  }

  take() {
    return this.source?.take();
  }

  accept(disk: StoredDocument, warning?: string | null, committed = false): void {
    if (warning) this.commitWarnings.add(warning);
    this.source?.accept(disk, warning, committed);
  }

  get conflictPolicy(): "checked" | "review" {
    return this.source instanceof CheckpointSession ? "review" : "checked";
  }

  sync(draft: string | null, immediate = false): void {
    if (!this.source) return;
    if (draft === null || immediate) {
      this.cancelPending();
      this.enqueue(draft);
      return;
    }
    clearTimeout(this.pending?.debounce);
    this.pending = {
      draft,
      debounce: setTimeout(this.flushPending, RECOVERY_DELAY_MS),
      maxWait: this.pending?.maxWait ?? setTimeout(this.flushPending, RECOVERY_MAX_WAIT_MS),
    };
  }

  /** A checkpoint must archive undecided work before another provider write.
   * Independent records never put the normal save behind the draft queue. */
  prepareSave(draft: string): Promise<void> | null {
    const source = this.source;
    if (!(source instanceof CheckpointSession)) {
      source?.beginSave(draft);
      return null;
    }
    if (source.blocked) {
      if (this.pending) this.flushPending();
      else if (!this.tail) this.enqueue(draft);
    }
    return (this.tail ?? Promise.resolve()).then(() => {
      if (source.blocked) throw new Error(this.error ?? "未能保留原有草稿，已停止保存。");
    });
  }

  endSave(): void {
    if (this.source instanceof RecoveryRecordsSession) this.source.endSave();
  }

  unconfirmed(submitted: string, latest: string): void {
    this.cancelPending();
    // An uncertain provider write can leave an unread pending slot. A draft
    // receipt never authorizes deleting that pending record.
    if (this.source instanceof CheckpointSession) this.source.unconfirmed();
    this.enqueue(submitted, "submission");
    if (latest !== submitted) this.enqueue(latest);
  }

  /** Before replacing uncertain edits with a different disk version, drain
   * the debounce and relinquish the receipt so normal cleanup cannot spend it. */
  async preserveForReview(content: string): Promise<void> {
    this.cancelPending();
    if (!this.source) throw new Error("未能保留本地修改，已取消加载磁盘版本。");
    const error = await this.enqueue(content, "review");
    if (error) throw new Error(error);
  }

  /** A structural change can wait for cleanup without cancelling future edits. */
  get inFlight(): Promise<void> | null {
    return this.tail;
  }

  finish(): Promise<void> | null {
    this.flushPending();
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

  private enqueue(draft: string | null, retain?: "submission" | "review") {
    const source = this.source;
    if (!source) return;
    const task = source.task(draft, retain);
    const run = async () => {
      const before = this.error;
      const previousPrompt = this.prompt;
      try {
        await task();
        this.operationError = null;
      } catch (error) {
        const action = draft === null ? "清理" : "写入";
        this.operationError = action + "恢复日志失败：" + errorText(error);
      } finally {
        if (this.error !== before || this.prompt !== previousPrompt) this.notify();
      }
      return this.operationError;
    };
    const operation = (this.tail ?? Promise.resolve()).then(run, run);
    const tail = operation.then(() => {
      if (this.tail === tail) this.tail = null;
    });
    this.tail = tail;
    return operation;
  }
}
