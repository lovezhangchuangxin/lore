import type { RecoveryInfo, SaveResult } from "../../index";

export const local = { vaultPath: "/vault", vaultId: "v" };
export const provider = { vaultPath: "content://provider/tree/1", vaultId: "tree-1" };
export const relPath = "稿.md";
export const identity = "d".repeat(64);
export const baseline: SaveResult = {
  mtimeMs: 1000,
  hash: "1".repeat(64),
  fileKey: "2".repeat(64),
};
export const remote: SaveResult = { mtimeMs: 0, hash: "3".repeat(64) };

export function recoveryInfo(version = 4, path = relPath): RecoveryInfo {
  return {
    log: {
      version,
      relPath: path,
      kind: "document",
      content: "草稿",
      savedAtMs: 1234,
      deviceId: "device",
      deviceName: "本机",
    },
    fromOtherDevice: false,
    stale: false,
  };
}

export function committed<T>(value: T) {
  return { status: "committed", value } as const;
}
