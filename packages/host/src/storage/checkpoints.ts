import type { CheckpointRead } from "../generated/CheckpointRead";
import type { CheckpointRevision } from "../generated/CheckpointRevision";
import type { SaveResult } from "../generated/SaveResult";
import { exchange, type Call } from "../protocol";
import { HostError } from "../errors";
import { isCanonicalDigest, nonempty } from "../write-outcome";
import { type VaultScope, requirePath, validLog, clear } from "./protocol";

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

export function validProviderVersion(version: SaveResult): boolean {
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

export function checkpoints(call: Call, scope: VaultScope): Checkpoints {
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
