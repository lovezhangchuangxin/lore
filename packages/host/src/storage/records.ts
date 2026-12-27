import type { DraftCatalog } from "../generated/DraftCatalog";
import type { DraftEntry } from "../generated/DraftEntry";
import type { DraftPreview } from "../generated/DraftPreview";
import type { PendingRename } from "../generated/PendingRename";
import type { RenameAbandonCatalog } from "../generated/RenameAbandonCatalog";
import type { RenameAbandonOffer } from "../generated/RenameAbandonOffer";
import type { RenameAbandonReceipt } from "../generated/RenameAbandonReceipt";
import type { RenameAbandonRecord } from "../generated/RenameAbandonRecord";
import type { RecoverySet } from "../generated/RecoverySet";
import type { RenameResolution } from "../generated/RenameResolution";
import type { SaveResult } from "../generated/SaveResult";
import type { WriteOutcome } from "../generated/WriteOutcome";
import { exchange, type Call } from "../protocol";
import { HostError } from "../errors";
import {
  dispatch,
  hasWarningField,
  isRelativePath,
  isVersion,
  isCanonicalDigest,
  nonempty,
} from "../write-outcome";
import { type VaultScope, requirePath, validPaths, rejected, validLog, clear } from "./protocol";

export interface DraftRecords {
  readonly kind: "records";
  read(relPath: string): Promise<RecoverySet>;
  write(relPath: string, content: string, baseline: SaveResult): Promise<string>;
  clear(relPath: string, token: string): Promise<boolean>;
  list(): Promise<DraftCatalog>;
  inspect(id: string): Promise<DraftPreview>;
  pendingRename(): Promise<PendingRename | null>;
  reconcile(token: string, openPaths: readonly string[]): Promise<WriteOutcome<RenameResolution>>;
  abandon(token: string): Promise<WriteOutcome<RenameAbandonReceipt>>;
  renameAbandons(): Promise<RenameAbandonCatalog>;
}

function validWarnings(warnings: string[]): boolean {
  return Array.isArray(warnings) && warnings.every((warning) => typeof warning === "string");
}

function validDraft(entry: DraftEntry): boolean {
  if (!nonempty(entry?.id) || !nonempty(entry.location)) return false;
  // An unknown file's label can be a hidden filename. It is display-only.
  if (entry.state === "unknown")
    return (
      typeof entry.relPath === "string" && entry.savedAtMs === null && entry.deviceName === null
    );
  return (
    ["matching", "orphan", "changed", "unverified"].includes(entry.state) &&
    isRelativePath(entry.relPath) &&
    Number.isSafeInteger(entry.savedAtMs) &&
    nonempty(entry.deviceName)
  );
}

function validAbandonOffer(offer: RenameAbandonOffer): boolean {
  return !!offer && nonempty(offer.token) && nonempty(offer.message);
}

function validAbandonRecord(record: RenameAbandonRecord): boolean {
  return (
    !!record &&
    /^[a-f0-9]{32}$/.test(record.id) &&
    ["preparing.json", "plan.json", "retiring.json"].includes(record.source) &&
    (record.from === null || isRelativePath(record.from)) &&
    (record.to === null || isRelativePath(record.to)) &&
    Number.isSafeInteger(record.abandonedAtMs) &&
    record.abandonedAtMs >= 0 &&
    isCanonicalDigest(record.evidenceSha256) &&
    Number.isSafeInteger(record.evidenceBytes) &&
    record.evidenceBytes >= 0 &&
    nonempty(record.message)
  );
}

function validPlan(plan: PendingRename): boolean {
  if (!nonempty(plan?.message)) return false;
  if (plan.abandon !== undefined && (!validAbandonOffer(plan.abandon) || plan.token !== null))
    return false;
  if (plan.from === null && plan.to === null) return plan.token === null;
  return (
    isRelativePath(plan.from) &&
    isRelativePath(plan.to) &&
    (plan.token === null || nonempty(plan.token))
  );
}

export function draftRecords(call: Call, scope: VaultScope): DraftRecords {
  return {
    kind: "records",
    async read(relPath) {
      requirePath(relPath);
      const set = await exchange<RecoverySet>(call, "read_recovery", { ...scope, relPath });
      if (
        !Array.isArray(set?.records) ||
        !validWarnings(set.warnings) ||
        set.records.some(
          (entry) =>
            !nonempty(entry?.token) ||
            typeof entry.verified !== "boolean" ||
            !isVersion(entry.baseline) ||
            !validLog(entry.info, relPath, 4),
        ) ||
        new Set(set.records.map((entry) => entry.token)).size !== set.records.length
      ) {
        throw new HostError("protocol", "恢复记录不完整或与文档路径不匹配。");
      }
      const records = set.records.filter((entry) => entry.verified);
      const warnings = [...set.warnings];
      if (records.length !== set.records.length && !warnings.length)
        warnings.push("存在无法确认归属的草稿，已保留，请前往书库恢复核对。");
      return { records, warnings };
    },
    async write(relPath, content, baseline) {
      requirePath(relPath);
      if (typeof content !== "string" || !isVersion(baseline))
        throw new HostError("protocol", "草稿基线不完整。");
      const token = await exchange<string>(call, "write_recovery", {
        ...scope,
        relPath,
        content,
        baseline,
      });
      if (!nonempty(token)) throw new HostError("unconfirmed", "未收到恢复记录标识，请先核对。");
      return token;
    },
    async clear(relPath, token) {
      requirePath(relPath);
      if (!nonempty(token)) throw new HostError("protocol", "缺少清理所需的恢复记录标识。");
      return clear(call, { ...scope, relPath, token });
    },
    async list() {
      const catalog = await call<DraftCatalog>("list_drafts", scope);
      if (
        !Array.isArray(catalog?.entries) ||
        !validWarnings(catalog.warnings) ||
        !catalog.entries.every(validDraft) ||
        new Set(catalog.entries.map((entry) => entry.id)).size !== catalog.entries.length
      )
        throw new HostError("protocol", "草稿清单不完整或标识重复，请重新核对。");
      return catalog;
    },
    async inspect(id) {
      if (!nonempty(id)) throw new HostError("protocol", "缺少草稿标识。");
      const result = await call<DraftPreview>("inspect_draft", { ...scope, id });
      if (
        result?.entry?.id !== id ||
        !validDraft(result.entry) ||
        typeof result.truncated !== "boolean" ||
        (result.entry.state === "unknown"
          ? result.content !== null || result.truncated
          : typeof result.content !== "string")
      )
        throw new HostError("protocol", "草稿回执不匹配，请重新核对。");
      return result;
    },
    async pendingRename() {
      const plan = await call<PendingRename | null>("pending_rename", scope);
      if (plan !== null && !validPlan(plan))
        throw new HostError("protocol", "无法识别改名计划，请检查原件。");
      return plan;
    },
    async reconcile(token, openPaths) {
      if (!nonempty(token) || !validPaths(openPaths))
        return rejected("缺少改名核对凭据或路径无效。");
      return dispatch<RenameResolution>(
        () =>
          exchange<WriteOutcome<RenameResolution>>(call, "reconcile_rename", {
            ...scope,
            token,
            openPaths,
          }),
        (result) => hasWarningField(result) && isRelativePath(result.relPath),
      );
    },
    async abandon(token) {
      if (!nonempty(token)) return rejected("缺少放弃改名凭据。");
      return dispatch<RenameAbandonReceipt>(
        () =>
          exchange<WriteOutcome<RenameAbandonReceipt>>(call, "abandon_rename", {
            ...scope,
            token,
          }),
        (result) => hasWarningField(result) && validAbandonRecord(result.record),
      );
    },
    async renameAbandons() {
      const catalog = await call<RenameAbandonCatalog>("list_rename_abandons", scope);
      if (
        !Array.isArray(catalog?.entries) ||
        !validWarnings(catalog.warnings) ||
        !catalog.entries.every(validAbandonRecord) ||
        new Set(catalog.entries.map((entry) => entry.id)).size !== catalog.entries.length
      )
        throw new HostError("protocol", "已放弃改名清单不完整或标识重复，请重新核对。");
      return catalog;
    },
  };
}
