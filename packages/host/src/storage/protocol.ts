import type { RecoveryInfo } from "../generated/RecoveryInfo";
import type { WriteOutcome } from "../generated/WriteOutcome";
import { exchange, type Call } from "../protocol";
import { HostError } from "../errors";
import { isRelativePath, nonempty } from "../write-outcome";

export type VaultScope = { vaultPath: string; vaultId: string };

export function requirePath(relPath: string): void {
  if (!isRelativePath(relPath)) throw new HostError("protocol", "书库内路径无效。");
}

export function validPaths(paths: readonly string[]): boolean {
  return Array.isArray(paths) && paths.every(isRelativePath);
}

export function rejected(message: string): WriteOutcome<never> {
  return { status: "rejected", code: "protocol", message };
}

// Rust converts a verified provider slot to a version 1 log. Independent
// records carry the local draft version from lore-vault's recovery schema.
export function validLog(info: RecoveryInfo, relPath: string, version: 1 | 4): boolean {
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

export async function clear(call: Call, args: Record<string, unknown>): Promise<boolean> {
  const cleared = await exchange<boolean>(call, "clear_recovery", args);
  if (typeof cleared !== "boolean")
    throw new HostError("unconfirmed", "未收到草稿清理回执，请先核对。");
  return cleared;
}
