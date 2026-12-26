import type { HostBridge } from "@loreapp/host";
import type { DocumentStore } from "@loreapp/kernel";

/**
 * Deterministic local vault id used when register_vault fails (for example a
 * read-only or newer config file), so the vault still opens and ordinary
 * document recovery logs stay isolated and stable across sessions.
 */
export function fallbackVaultId(vaultPath: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let index = 0; index < vaultPath.length; index += 1) {
    const code = vaultPath.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ (code + index), 0x85ebca6b);
  }
  return `local-${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}`;
}

export function requiresExplicitOverwrite(vaultPath: string | null): boolean {
  return vaultPath?.startsWith("content://") ?? false;
}

/** Adapt the host bridge's file and recovery commands for one vault. */
export function createDocumentStore(
  bridge: HostBridge,
  vaultPath: string,
  vaultId: string,
): DocumentStore {
  return {
    requiresExplicitOverwrite: requiresExplicitOverwrite(vaultPath),
    async open(relPath) {
      const opened = await bridge.openFile(vaultPath, relPath);
      const meta = opened.meta;
      return {
        content: opened.content,
        kind: meta.kind,
        providerIdentity: meta.providerIdentity,
        mtimeMs: meta.mtimeMs,
        hash: meta.hash,
        encoding: meta.encoding,
        newline: meta.newline,
        bom: meta.bom,
        lossy: meta.lossy,
      };
    },
    async save(input) {
      const result = await bridge.saveFile({
        vaultPath,
        relPath: input.relPath,
        content: input.content,
        providerIdentity: input.providerIdentity,
        expectedMtimeMs: input.expectedMtimeMs,
        expectedHash: input.expectedHash,
      });
      return { mtimeMs: result.mtimeMs, hash: result.hash };
    },
    async readRecovery(relPath) {
      const { records, warnings } = await bridge.readRecovery(vaultPath, vaultId, relPath);
      return {
        warnings,
        records: records.map(({ token, info }) => ({
          token,
          draft: {
            content: info.log.content,
            savedAtMs: info.log.savedAtMs,
            deviceId: info.log.deviceId,
            deviceName: info.log.deviceName,
            fromOtherDevice: info.fromOtherDevice,
            stale: info.stale,
          },
        })),
      };
    },
    writeRecovery(relPath, content, preservePrevious) {
      return bridge.writeRecovery(vaultPath, vaultId, relPath, content, preservePrevious);
    },
    async clearRecovery(relPath, token) {
      await bridge.clearRecovery(vaultPath, vaultId, relPath, token);
    },
  };
}
