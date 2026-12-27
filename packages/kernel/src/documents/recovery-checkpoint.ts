import type { DocumentId, DocumentRecovery } from "@loreapp/mod-api";

import {
  errorText,
  sameVersion,
  versionOf,
  type CheckpointRecoveryStore,
  type CheckpointRevision,
  type CheckpointSource,
  type StoredDocument,
} from "./store";

function bind(id: DocumentId, disk: StoredDocument): CheckpointSource {
  return { relPath: id, providerIdentity: disk.providerIdentity ?? "", baseline: versionOf(disk) };
}

/** Each opening owns only the two receipts it observed. A provider save can
 * publish a new pending record independently while drafts continue to drain. */
export class CheckpointSession {
  private readonly store: CheckpointRecoveryStore;
  private source: CheckpointSource;
  private kind: StoredDocument["kind"];
  private revision: CheckpointRevision | null = null;
  private draft: DocumentRecovery | null = null;
  private hidden = false;
  private readonly warnings = new Set<string>();
  private readError: string | null = null;
  private preserve = false;
  private protectPending = false;

  constructor(store: CheckpointRecoveryStore, id: DocumentId, disk: StoredDocument) {
    this.store = store;
    this.source = bind(id, disk);
    this.kind = disk.kind;
  }

  async read(): Promise<void> {
    const source = this.source;
    try {
      if (!source.providerIdentity) throw new Error("缺少文件身份，请重新打开。");
      const { draft, warning, revision } = await this.store.read(source);
      if (source !== this.source) return;
      this.revision = Object.freeze({ ...revision });
      this.draft = draft && Object.freeze({ ...draft });
      this.readError = null;
      if (warning) {
        this.warnings.add(warning);
        this.preserve = true;
        this.protectPending ||= revision.pending !== null;
      }
    } catch (error) {
      if (source !== this.source) return;
      this.readError = "读取恢复日志失败：" + errorText(error);
    }
  }

  get warning(): string | null {
    return [...this.warnings, this.readError].filter(Boolean).join("；") || null;
  }

  /** A checked commit advances the baseline without taking over a new slot.
   * A reload of another object or version must obtain fresh receipts first. */
  accept(disk: StoredDocument, warning?: string | null, committed = false): void {
    const changed =
      this.kind !== disk.kind || this.source.providerIdentity !== disk.providerIdentity;
    if (changed || (!committed && !sameVersion(this.source.baseline, disk))) {
      if (this.draft || this.revision?.draft || this.revision?.pending)
        this.warnings.add("文件身份或版本已变化，原草稿已保留，请前往本机恢复中心核对。");
      this.revision = null;
      this.draft = null;
      this.hidden = false;
      this.readError = null;
      this.protectPending = false;
      this.preserve = true;
    } else if (committed) {
      this.preserve ||= !!warning;
      this.protectPending = !!warning;
    } else return;
    this.source = bind(this.source.relPath, disk);
    this.kind = disk.kind;
  }

  get prompt(): DocumentRecovery | null {
    return this.hidden ? null : this.draft;
  }

  hide(hidden: boolean): boolean {
    if (!this.draft || this.hidden === hidden) return false;
    this.hidden = hidden;
    return true;
  }

  take() {
    const draft = this.prompt;
    if (!draft) return null;
    this.draft = null;
    return { draft, save: "confirm" as const };
  }

  get blocked(): boolean {
    return this.revision === null || this.draft !== null || this.preserve;
  }

  unconfirmed(): void {
    this.protectPending = true;
    this.preserve = true;
  }

  task(content: string | null, retain?: "submission" | "review"): () => Promise<void> {
    const source = this.source;
    const review = retain === "review";
    const unavailable = () => {
      if (review) throw new Error("未能核实本机检查点，已取消加载磁盘版本。");
    };
    // A later restore cannot give an earlier undo permission to clear.
    const mayClear = !this.blocked && !this.protectPending;
    return async () => {
      if (source !== this.source) return unavailable();
      if (content !== null && !this.revision) await this.read();
      if (!this.revision || source !== this.source) return unavailable();
      const revision = this.revision;
      const { relPath, providerIdentity } = source;
      try {
        if (content === null) {
          if (!mayClear || this.blocked || this.protectPending) return;
          const cleared = await this.store.clear({ relPath, providerIdentity, revision });
          if (typeof cleared !== "boolean") throw new Error("未收到检查点清理回执。");
          if (source === this.source) {
            this.revision = { draft: null, pending: null };
          }
        } else {
          // After a provider replacement the original binding only authorizes
          // a conditional draft publication. Use it even when the text matches
          // the last debounce. Missing or changed slots must block the reload.
          const next = await this.store.write({
            ...source,
            content,
            preservePrevious: this.blocked,
            revision,
          });
          if (!next?.draft || next.draft === revision.draft || next.pending !== revision.pending)
            throw new Error("检查点写入回执无效。");
          // While writing, a provider save may have advanced our own baseline.
          // Keep this authority only if the slot was never invalidated.
          if (this.revision !== revision) return unavailable();
          this.revision = Object.freeze({ ...next });
          // Archive an unconfirmed submission before publishing later input,
          // even if the provider's pending slot is empty after a lost reply.
          if (source === this.source) this.preserve = retain === "submission";
          this.draft = null;
          if (review) {
            this.unconfirmed();
            this.warnings.add("本地修改已保留，请前往本机恢复中心核对后另存。");
          }
        }
      } catch (error) {
        if (this.revision !== revision) return unavailable();
        this.revision = null;
        this.preserve = true;
        this.warnings.add("检查点未能核实，请在本机恢复中心核对原件。");
        throw error;
      }
    };
  }
}
