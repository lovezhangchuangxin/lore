import type { OpenedDocument } from "./bridge";
import { exchange, requestId, textHash, type Call } from "./protocol";
import { HostError } from "./errors";
import type { CheckpointRead } from "./generated/CheckpointRead";
import type { CheckpointRevision } from "./generated/CheckpointRevision";
import type { DraftCatalog } from "./generated/DraftCatalog";
import type { DraftEntry } from "./generated/DraftEntry";
import type { DraftPreview } from "./generated/DraftPreview";
import type { MutationReceipt } from "./generated/MutationReceipt";
import type { PendingRename } from "./generated/PendingRename";
import type { RecoveryInfo } from "./generated/RecoveryInfo";
import type { RenameAbandonCatalog } from "./generated/RenameAbandonCatalog";
import type { RenameAbandonOffer } from "./generated/RenameAbandonOffer";
import type { RenameAbandonReceipt } from "./generated/RenameAbandonReceipt";
import type { RenameAbandonRecord } from "./generated/RenameAbandonRecord";
import type { RecoverySet } from "./generated/RecoverySet";
import type { RenameResolution } from "./generated/RenameResolution";
import type { SaveMode } from "./generated/SaveMode";
import type { SaveReceipt } from "./generated/SaveReceipt";
import type { SourceSelection } from "./generated/SourceSelection";
import type { SourceVersion } from "./generated/SourceVersion";
import type { SaveResult } from "./generated/SaveResult";
import type { VaultMutation } from "./generated/VaultMutation";
import type { WriteOutcome } from "./generated/WriteOutcome";
import {
  accepts,
  dispatch,
  hasWarningField,
  isRelativePath,
  isVersion,
  isCanonicalDigest,
  nonempty,
  trimName,
  validMutation,
  validSelection,
} from "./write-outcome";

export interface SaveFileInput {
  relPath: string;
  content: string;
  mode: SaveMode;
  providerIdentity?: string;
}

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

interface CheckpointSource {
  relPath: string;
  providerIdentity: string;
  baseline: SaveResult;
}

export interface Checkpoints {
  readonly kind: "checkpoint";
  read(input: CheckpointSource): Promise<CheckpointRead>;
  write(
    input: CheckpointSource & {
      content: string;
      preservePrevious: boolean;
      revision: CheckpointRevision;
    },
  ): Promise<CheckpointRevision>;
  clear(input: {
    relPath: string;
    providerIdentity: string;
    revision: CheckpointRevision;
  }): Promise<boolean>;
}

/** Bound once per attachment. Each backend supplies its own recovery protocol. */
export interface VaultStorage {
  readonly recovery: DraftRecords | Checkpoints;
  open(relPath: string): Promise<OpenedDocument>;
  /** Send the row the user actually saw, not a fresh read of the current path. */
  sourceToken(selection: SourceSelection, accepted: readonly SourceVersion[]): Promise<string>;
  save(input: SaveFileInput): Promise<SaveReceipt>;
  mutate(
    change: VaultMutation,
    openPaths: readonly string[],
  ): Promise<WriteOutcome<MutationReceipt>>;
  /** Null when the exact name will be selected by the host under the publication lock. */
  affectedPaths(change: VaultMutation): readonly string[] | null;
}

type Decode = (data: ArrayBuffer | Uint8Array | number[], requestId: string) => OpenedDocument;

function requirePath(relPath: string): void {
  if (!isRelativePath(relPath)) throw new HostError("protocol", "书库内路径无效。");
}

function validPaths(paths: readonly string[]): boolean {
  return Array.isArray(paths) && paths.every(isRelativePath);
}

function rejected(message: string): WriteOutcome<never> {
  return { status: "rejected", code: "protocol", message };
}

// Rust converts a verified provider slot to a version 1 log. Independent
// records carry the local draft version from lore-vault's recovery schema.
function validLog(info: RecoveryInfo, relPath: string, version: 1 | 4): boolean {
  const log = info?.log;
  return (
    log?.version === version &&
    log.relPath === relPath &&
    typeof log.content === "string" &&
    (log.kind === "document" || log.kind === "chapter") &&
    Number.isSafeInteger(log.savedAtMs) &&
    nonempty(log.deviceId) &&
    nonempty(log.deviceName) &&
    typeof info.stale === "boolean" &&
    typeof info.fromOtherDevice === "boolean"
  );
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

function draftRecords(call: Call, scope: { vaultPath: string; vaultId: string }): DraftRecords {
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

async function clear(call: Call, args: Record<string, unknown>): Promise<boolean> {
  const cleared = await exchange<boolean>(call, "clear_recovery", args);
  if (typeof cleared !== "boolean")
    throw new HostError("unconfirmed", "未收到草稿清理回执，请先核对。");
  return cleared;
}

function validProviderVersion(version: SaveResult): boolean {
  return version?.mtimeMs === 0 && version.fileKey === undefined && isCanonicalDigest(version.hash);
}

function providerSource({
  relPath,
  providerIdentity,
  baseline,
}: CheckpointSource): CheckpointSource {
  requirePath(relPath);
  if (!isCanonicalDigest(providerIdentity) || !validProviderVersion(baseline))
    throw new HostError("protocol", "检查点缺少有效的文件身份或原文版本。");
  return { relPath, providerIdentity, baseline: { mtimeMs: 0, hash: baseline.hash } };
}

function validRevision(revision: CheckpointRevision): boolean {
  return (
    !!revision &&
    (revision.draft === null || isCanonicalDigest(revision.draft)) &&
    (revision.pending === null || isCanonicalDigest(revision.pending))
  );
}

function checkpoints(call: Call, scope: { vaultPath: string; vaultId: string }): Checkpoints {
  return {
    kind: "checkpoint",
    async read(input) {
      const source = providerSource(input);
      const result = await exchange<CheckpointRead>(call, "read_recovery", { ...scope, ...source });
      if (
        !result ||
        !validRevision(result.revision) ||
        (result.warning !== null && !nonempty(result.warning)) ||
        (result.info !== null && !validLog(result.info, source.relPath, 1)) ||
        (result.info === null && result.warning === null) !==
          (result.revision.draft === null && result.revision.pending === null)
      )
        throw new HostError("protocol", "检查点不完整或与文档路径不匹配。");
      return result;
    },
    async write(input) {
      const source = providerSource(input);
      const { content, preservePrevious } = input;
      const revision = { ...input.revision };
      if (
        typeof content !== "string" ||
        typeof preservePrevious !== "boolean" ||
        !validRevision(revision)
      )
        throw new HostError("protocol", "检查点内容、归档选择或版本无效。");
      const next = await exchange<CheckpointRevision>(call, "write_recovery", {
        ...scope,
        ...source,
        content,
        preservePrevious,
        revision,
      });
      // A draft write cannot authorize cleanup of a pending provider operation
      // that was not present when this editor read its checkpoint.
      if (
        !validRevision(next) ||
        !next.draft ||
        next.draft === revision.draft ||
        next.pending !== revision.pending
      )
        throw new HostError("unconfirmed", "检查点写入回执不匹配，请先核对。");
      return next;
    },
    async clear({ relPath, providerIdentity, revision }) {
      requirePath(relPath);
      if (!isCanonicalDigest(providerIdentity) || !validRevision(revision))
        throw new HostError("protocol", "清理检查点缺少有效的文件身份或版本。");
      return clear(call, { ...scope, relPath, providerIdentity, revision: { ...revision } });
    },
  };
}

const under = (parent: string | null) => (parent ? parent + "/" : "");

/** Reserve both possible leaf types until Rust resolves the source. Local
 * names outside this subset may be sanitized or truncated under the lock. */
function exactPaths(change: VaultMutation, provider: boolean): readonly string[] | null {
  if (change.kind === "delete" || change.kind === "retitle") return [change.relPath];
  if (change.kind === "rename") {
    const prefix = change.relPath.slice(0, change.relPath.lastIndexOf("/") + 1);
    const directory = trimName(change.newName);
    // SAF strips an extension before validation. Local storage trims first.
    const stem = trimName((provider ? change.newName : directory).replace(/\.md$/i, ""));
    if (
      !provider &&
      (!/^[\p{L}\p{N}_-]+$/u.test(stem) ||
        /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem) ||
        new TextEncoder().encode(stem).length > 180)
    )
      return null;
    return [change.relPath, prefix + directory, prefix + stem + ".md"];
  }
  if (!provider) return null;
  switch (change.kind) {
    case "createDirectory":
      return [under(change.parentRelPath) + trimName(change.name)];
    case "createDocument":
      return [under(change.parentRelPath) + trimName(change.title) + ".md"];
    case "saveDocumentAs":
      return [trimName(change.title) + ".md"];
    default:
      return null;
  }
}

export function bindStorage(
  call: Call,
  decode: Decode,
  vaultPath: string,
  vaultId: string,
): VaultStorage {
  const scope = { vaultPath, vaultId };
  const provider = vaultPath.startsWith("content://");
  return {
    recovery: provider ? checkpoints(call, scope) : draftRecords(call, scope),
    affectedPaths: (change) => exactPaths(change, provider),
    async sourceToken(selection, accepted) {
      if (!validSelection(selection))
        throw new HostError("protocol", "所选条目的身份、标题或范围无效，请刷新后重试。");
      if (
        !Array.isArray(accepted) ||
        accepted.some(
          (entry) =>
            !isRelativePath(entry?.relPath) ||
            !isVersion(entry.version) ||
            (provider
              ? !isCanonicalDigest(entry.providerIdentity) || !validProviderVersion(entry.version)
              : entry.providerIdentity !== undefined),
        ) ||
        new Set(accepted.map((entry) => entry.relPath)).size !== accepted.length
      )
        throw new HostError("protocol", "已打开文档的来源版本不完整或重复。");
      const token = await call("source_token", { ...scope, selection, accepted });
      if (!isCanonicalDigest(token))
        throw new HostError("protocol", "未能核实来源，请重新选择文件。");
      return token;
    },
    async open(relPath) {
      requirePath(relPath);
      const id = requestId();
      const document = decode(await call("open_file", { vaultPath, relPath, requestId: id }), id);
      if (document.meta.relPath !== relPath || !isVersion(document.meta))
        throw new HostError("protocol", "返回的文档路径或版本无效，已停止打开。");
      if (
        provider &&
        (!isCanonicalDigest(document.meta.providerIdentity) || !validProviderVersion(document.meta))
      )
        throw new HostError("protocol", "文件缺少提供方身份，已停止打开。");
      return document;
    },
    async save({ relPath, content, mode: request, providerIdentity }) {
      requirePath(relPath);
      if (typeof content !== "string") throw new HostError("protocol", "保存正文无效。");
      if (provider && !isCanonicalDigest(providerIdentity))
        throw new HostError("conflict", "无法确认原文件身份，已停止写入。");
      const mode = { ...request };
      const baseline =
        Object.keys(mode).length === 1
          ? "checked" in mode
            ? { ...mode.checked }
            : { ...mode.overwrite }
          : undefined;
      if (!isVersion(baseline) || (provider && !validProviderVersion(baseline)))
        throw new HostError("protocol", "保存基线不完整，已停止写入。");
      const submitted = textHash(content);
      const expected = content.includes("\r")
        ? textHash(content.replace(/\r\n?/gu, "\n"))
        : submitted;
      const result = await dispatch<SaveReceipt>(
        () =>
          exchange<WriteOutcome<SaveReceipt>>(
            call,
            "save_file",
            {
              ...scope,
              relPath,
              content,
              mode: "checked" in mode ? { checked: baseline } : { overwrite: baseline },
              ...(provider ? { expectedIdentity: providerIdentity } : {}),
            },
            submitted,
          ),
        (receipt) =>
          hasWarningField(receipt) &&
          isVersion(receipt.version) &&
          receipt.version.hash === expected &&
          (!provider || validProviderVersion(receipt.version)) &&
          (baseline.fileKey === undefined || receipt.version.fileKey !== undefined),
      );
      if (result.status === "committed") return result.value;
      throw new HostError(
        result.status === "rejected" ? result.code : "unconfirmed",
        result.message,
      );
    },
    async mutate(request, openPaths) {
      // Late replies must be checked against the submitted values even when
      // callers keep editing the same form or document metadata object.
      const change =
        request?.kind === "retitle"
          ? { ...request, expected: { ...request.expected } }
          : { ...request };
      if (!validMutation(change) || !validPaths(openPaths))
        return rejected("操作参数或版本不完整，已停止写入。");
      const exact = exactPaths(change, provider);
      // A rename reservation includes the source, which cannot attest the
      // provider returned the requested destination.
      const targets = change.kind === "rename" ? exact?.slice(1) : exact;
      const contentHash = change.kind === "saveDocumentAs" ? textHash(change.content) : null;
      return dispatch<MutationReceipt>(
        () =>
          exchange<WriteOutcome<MutationReceipt>>(
            call,
            "mutate_vault",
            {
              ...scope,
              change,
              openPaths,
            },
            contentHash,
          ),
        (receipt) => accepts(change, receipt) && (!targets || targets.includes(receipt.relPath)),
      );
    },
  };
}
