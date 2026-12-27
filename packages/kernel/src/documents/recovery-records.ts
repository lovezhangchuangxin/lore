import type { DocumentId, DocumentRecovery } from "@loreapp/mod-api";

import {
  errorText,
  hasCode,
  isUnconfirmed,
  sameVersion,
  versionOf,
  type DocumentVersion,
  type RecordRecoveryStore,
  type StoredDocument,
  type StoredRecovery,
} from "./store";

const MISMATCH = "有草稿与当前正文版本不符，原件已保留，请前往书库恢复核对。";

interface SavedDraft {
  readonly token: string;
  readonly content: string;
  readonly baseline: DocumentVersion;
}

/** Independent records. A discovered token only becomes releasable after an
 * explicit decision. A new edit owns exactly the receipts it obtained. */
export class RecoveryRecordsSession {
  private readonly store: RecordRecoveryStore;
  private readonly id: DocumentId;
  private baseline: DocumentVersion;
  private kind: StoredDocument["kind"];
  private records: StoredRecovery[] = [];
  private cursor = 0;
  private owned?: SavedDraft;
  private retained?: SavedDraft;
  private reviewed?: SavedDraft;
  private submission?: {
    content: string;
    baseline: DocumentVersion;
    token?: string;
    released: boolean;
  };
  private decided?: string;
  // All discovered and issued receipts remain occupied until a confirmed
  // release. A late reply cannot reassign a protected or mismatched record.
  private readonly outstanding = new Set<string>();
  private readonly retiring = new Set<string>();
  private readonly warnings = new Set<string>();
  private readError: string | null = null;
  private cleanupError: string | null = null;

  constructor(store: RecordRecoveryStore, id: DocumentId, disk: StoredDocument) {
    this.store = store;
    this.id = id;
    this.kind = disk.kind;
    this.baseline = versionOf(disk);
  }

  async read(): Promise<void> {
    try {
      const kind = this.kind;
      const { records, warnings } = await this.store.read(this.id);
      for (const record of records) this.outstanding.add(record.token);
      this.records = records.map(({ token, draft, baseline }) => ({
        token,
        draft: Object.freeze({ ...draft }),
        baseline: { ...baseline },
      }));
      this.readError = null;
      for (const warning of warnings) this.warnings.add(warning);
      // A late retry must be compared to the disk version accepted *now*.
      this.filterCandidates(this.kind !== kind);
    } catch (error) {
      this.readError = "读取恢复日志失败：" + errorText(error);
    }
  }

  get warning(): string | null {
    return [...this.warnings, this.readError, this.cleanupError].filter(Boolean).join("；") || null;
  }

  private filterCandidates(kindChanged = false): void {
    const candidates = this.records.filter(
      (record) => !kindChanged && sameVersion(record.baseline, this.baseline),
    );
    if (candidates.length === this.records.length) return;
    this.warnings.add(MISMATCH);
    this.records = candidates;
    this.cursor = 0;
  }

  accept(disk: StoredDocument): void {
    this.retained = undefined;
    this.reviewed = undefined;
    this.baseline = versionOf(disk);
    this.filterCandidates(this.kind !== disk.kind);
    this.kind = disk.kind;
  }

  get prompt(): DocumentRecovery | null {
    return this.records[this.cursor]?.draft ?? null;
  }

  hide(hidden: boolean): boolean {
    const next = hidden ? Math.min(this.cursor + 1, this.records.length) : 0;
    if (next === this.cursor) return false;
    this.cursor = next;
    return true;
  }

  take() {
    const record = this.records.splice(this.cursor, 1)[0];
    if (!record) return null;
    this.decided = record.token;
    return { draft: record.draft, save: "checked" as const };
  }

  /** Receipt equality includes the location and all raw bytes. The store only
   * returns verified records for this vault and path. A sync tool can remove
   * or replace any of them between debounce and the user's reload decision. */
  private async preserve(content: string, baseline: DocumentVersion): Promise<void> {
    const held = this.retained;
    const current = [this.owned, held, this.reviewed].find(
      (item) => item?.content === content && sameVersion(item.baseline, baseline),
    );
    const latest = current ?? { content, baseline, token: "" };
    const copies = held && held.content !== content ? [held, latest] : [latest];
    const missing = async () => {
      const { records, warnings } = await this.store.read(this.id);
      for (const warning of warnings) this.warnings.add(warning);
      for (const record of records) this.outstanding.add(record.token);
      return copies.filter(
        (copy) =>
          !records.some(
            (record) =>
              copy.token &&
              record.token === copy.token &&
              record.draft.content === copy.content &&
              sameVersion(record.baseline, copy.baseline),
          ),
      );
    };
    const absent = copies.some((copy) => copy.token) ? await missing() : [...copies];
    for (const copy of absent) {
      // Never reuse or release the stale token. Publish an independent record
      // even if the old location now contains an unknown object.
      copies[copies.indexOf(copy)] = {
        ...copy,
        token: await this.write(copy.content, copy.baseline),
      };
    }
    if ((absent.length && (await missing()).length) || this.baseline !== baseline)
      throw new Error("草稿原件无法核实，已取消加载磁盘版本。");
    if (this.owned && this.owned !== current) this.retiring.add(this.owned.token);
    this.owned = undefined;
    this.reviewed = copies.at(-1);
    if (held) this.retained = copies[0];
    this.warnings.add("本地修改已保留，请前往书库恢复核对后另存。");
  }

  /** Hold the submitted record until the host reports an outcome. Later edits
   * can continue to write independent records without spending disk space on a copy. */
  beginSave(content: string): void {
    this.submission = { content, baseline: this.baseline, released: false };
  }

  endSave(): void {
    const submission = this.submission;
    if (!submission) return;
    this.submission = undefined;
    submission.released = true;
    if (submission.token) this.retiring.add(submission.token);
  }

  /** Queue order owns the previous receipt. The *enqueuing* edit owns the
   * baseline and the user's choice, even if an earlier task is still running. */
  task(content: string | null, retain?: "submission" | "review"): () => Promise<void> {
    const baseline = this.baseline;
    if (retain === "review" && content !== null) return () => this.preserve(content, baseline);
    const decided = this.decided;
    this.decided = undefined;
    const submission = this.submission;
    // A lost reply transfers the reservation to this queued task. endSave()
    // can no longer release it, even if another save begins before we run.
    if (retain) this.submission = undefined;
    return async () => {
      if (this.readError && !this.owned) await this.read();
      if (retain && content !== null) {
        // A lost reply makes the submitted text independent of later edits,
        // even if the user undid them while the command was outstanding.
        let token = submission?.token;
        if (!token) {
          if (this.owned?.content === content && sameVersion(this.owned.baseline, baseline)) {
            token = this.owned.token;
            this.owned = undefined;
          } else {
            try {
              token = await this.write(content, baseline);
            } catch (error) {
              this.warnings.add("待核对的正文未能另存为草稿：" + errorText(error));
              token = "";
            }
          }
        }
        this.retained = { content, baseline, token };
        return;
      }
      if (decided) this.retiring.add(decided);
      if (this.owned?.content === content && sameVersion(this.owned.baseline, baseline)) {
        await this.clearDecided();
        return;
      }
      const next =
        content === null
          ? undefined
          : {
              token: await this.write(content, baseline),
              content,
              baseline,
            };
      if (this.owned) {
        if (
          submission &&
          !submission.released &&
          !submission.token &&
          submission.content === this.owned.content &&
          sameVersion(submission.baseline, this.owned.baseline)
        ) {
          submission.token = this.owned.token;
        } else this.retiring.add(this.owned.token);
      }
      this.owned = next;
      await this.clearDecided();
    };
  }

  private async write(content: string, baseline: DocumentVersion): Promise<string> {
    try {
      const token = await this.store.write(this.id, content, baseline);
      if (typeof token !== "string" || !token.trim() || this.outstanding.has(token)) {
        throw new Error("恢复日志回执无效。");
      }
      this.outstanding.add(token);
      return token;
    } catch (error) {
      // A successful later operation cannot identify or release an earlier write
      // with a missing receipt. Keep the warning until the vault is inspected.
      if (isUnconfirmed(error)) this.warnings.add("有草稿写入结果待核对，请前往书库恢复查看。");
      throw error;
    }
  }

  private async clearDecided(): Promise<void> {
    let failure: string | null = null;
    for (const token of this.retiring) {
      try {
        await this.store.clear(this.id, token);
        this.retiring.delete(token);
        this.outstanding.delete(token);
      } catch (error) {
        // A changed record is no longer ours. A missing reply is not permission
        // to try again. Only a confirmed transient failure keeps the receipt.
        if (
          isUnconfirmed(error) ||
          hasCode(error, "conflict") ||
          hasCode(error, "unsupported-format") ||
          hasCode(error, "invalid-path")
        ) {
          this.retiring.delete(token);
          this.warnings.add("清理恢复日志失败：" + errorText(error));
        } else failure = "清理恢复日志失败：" + errorText(error);
      }
    }
    this.cleanupError = failure;
  }
}
