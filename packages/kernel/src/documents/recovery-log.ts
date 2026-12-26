import type { DocumentId, DocumentRecovery } from "@loreapp/mod-api";

import { errorText, hasCode, type DocumentStore, type StoredRecovery } from "./store";

const RECOVERY_DELAY_MS = 400;
const RECOVERY_MAX_WAIT_MS = 3000;

export interface RecoverySource {
  records: StoredRecovery[];
  warning: string | null;
  unreadable: boolean;
}

export async function readRecovery(store: DocumentStore, id: DocumentId): Promise<RecoverySource> {
  try {
    const result = await store.readRecovery?.(id);
    const records = (result?.records ?? []).map(({ token, draft }) => ({
      token,
      draft: Object.freeze({ ...draft }),
    }));
    return { records, warning: result?.warnings.join("；") || null, unreadable: false };
  } catch (error) {
    return { records: [], unreadable: true, warning: `读取恢复日志失败：${errorText(error)}` };
  }
}

/** One serialized writer per opening. Discovered records remain independent
 * of the current edit, including when the user postpones every decision. */
export class RecoveryLog {
  private readonly store: DocumentStore;
  private readonly id: DocumentId;
  private readonly notify: () => void;
  private source: RecoverySource;
  private cursor = 0;
  private owned: string | null = null;
  private decided?: string;
  private readonly retiring = new Set<string>();
  private operationError: string | null = null;
  private pending?: {
    draft: string;
    debounce: ReturnType<typeof setTimeout>;
    maxWait: ReturnType<typeof setTimeout>;
  };
  private tail: Promise<void> | null = null;

  constructor(
    store: DocumentStore,
    id: DocumentId,
    source: RecoverySource,
    disk: string,
    notify: () => void,
  ) {
    this.store = store;
    this.id = id;
    this.notify = notify;
    this.source = source;
    // The private provider journal also contains completed save checkpoints.
    if (store.requiresExplicitOverwrite && this.prompt?.content === disk) {
      this.take();
      this.sync(null);
    }
  }

  get error(): string | null {
    return [this.source.warning, this.operationError].filter(Boolean).join("；") || null;
  }

  get prompt(): DocumentRecovery | null {
    return this.source.records[this.cursor]?.draft ?? null;
  }

  hide(hidden: boolean): boolean {
    const next = hidden ? Math.min(this.cursor + 1, this.source.records.length) : 0;
    if (this.cursor === next) return false;
    this.cursor = next;
    return true;
  }

  /** Only an explicit restore/discard authorizes release of a discovered record.
   * Keep it until its replacement is durable, or the editor settles. */
  take(): DocumentRecovery | null {
    const record = this.source.records.splice(this.cursor, 1)[0];
    if (!record) return null;
    if (!this.store.requiresExplicitOverwrite) this.decided = record.token;
    return record.draft;
  }

  sync(draft: string | null, immediate = false): void {
    if (draft === null || immediate) {
      this.cancelPending();
      this.enqueue(draft);
      return;
    }
    if (!this.store.writeRecovery) return;
    clearTimeout(this.pending?.debounce);
    this.pending = {
      draft,
      debounce: setTimeout(this.flushPending, RECOVERY_DELAY_MS),
      maxWait: this.pending?.maxWait ?? setTimeout(this.flushPending, RECOVERY_MAX_WAIT_MS),
    };
  }

  private get providerBlocked(): boolean {
    return this.source.unreadable || this.source.records.length > 0;
  }

  /** SAF must archive any undecided draft before a provider save. */
  async protectBeforeSave(draft: string): Promise<void> {
    if (this.providerBlocked) {
      if (this.pending) this.flushPending();
      else if (!this.tail) this.enqueue(draft);
    }
    await this.tail;
    if (this.providerBlocked) throw new Error(this.error ?? "未能保留原有草稿，已停止保存。");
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
    const decided = this.decided;
    this.decided = undefined;
    const run = (): Promise<void> =>
      this.apply(draft, decided).catch((error) => {
        console.warn("[lore:documents] recovery log step failed", error);
      });
    const operation = (this.tail ?? Promise.resolve()).then(run, run);
    this.tail = operation;
    void operation.then(() => {
      if (this.tail === operation) this.tail = null;
    });
  }

  private async apply(draft: string | null, decided?: string): Promise<void> {
    const before = this.error;
    const previousPrompt = this.prompt;
    const provider = this.store.requiresExplicitOverwrite;
    let action = draft === null ? "清理" : "写入";
    try {
      if (this.source.unreadable && (provider || !this.owned)) {
        this.source = await readRecovery(this.store, this.id);
      }
      if (provider) {
        if (this.source.unreadable || (draft === null && this.providerBlocked)) return;
        if (draft === null) await this.store.clearRecovery?.(this.id, null);
        else {
          await this.store.writeRecovery?.(this.id, draft, this.providerBlocked);
          this.source.records = [];
          this.cursor = 0;
        }
      } else {
        if (decided) this.retiring.add(decided);
        const next = draft === null ? null : await this.store.writeRecovery!(this.id, draft);
        if (this.owned) this.retiring.add(this.owned);
        this.owned = next;
        action = "清理";
        let failure: unknown;
        for (const token of this.retiring) {
          try {
            await this.store.clearRecovery?.(this.id, token);
            this.retiring.delete(token);
          } catch (error) {
            // A changed or unreadable record is no longer ours. Retrying a
            // transient I/O error is safe only while the receipt still holds.
            if (
              hasCode(error, "conflict") ||
              hasCode(error, "unsupported-format") ||
              hasCode(error, "invalid-path")
            ) {
              this.retiring.delete(token);
              this.source.warning = [this.source.warning, "清理恢复日志失败：" + errorText(error)]
                .filter(Boolean)
                .join("；");
            } else failure = error;
          }
        }
        if (failure) throw failure;
      }
      this.operationError = null;
    } catch (cause) {
      this.operationError = action + "恢复日志失败：" + errorText(cause);
    } finally {
      if (this.error !== before || this.prompt !== previousPrompt) this.notify();
    }
  }
}
