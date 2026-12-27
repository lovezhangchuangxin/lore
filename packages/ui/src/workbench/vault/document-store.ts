import type { RecoveryInfo, VaultStorage } from "@loreapp/host";
import type { DocumentStore } from "@loreapp/kernel";

/** Session fallback only. Rust requires a registered path and ID for draft mutations. */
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

function draft({ log, fromOtherDevice, stale }: RecoveryInfo) {
  return {
    content: log.content,
    savedAtMs: log.savedAtMs,
    deviceId: log.deviceId,
    deviceName: log.deviceName,
    fromOtherDevice,
    stale,
  };
}

/** Only this adapter translates storage receipts to the editor's public model. */
export function createDocumentStore(storage: VaultStorage): DocumentStore {
  const { recovery } = storage;
  return {
    async open(relPath) {
      const { meta, content } = await storage.open(relPath);
      return { ...meta, content };
    },
    async save(input) {
      const { relPath, content, providerIdentity, expectedMtimeMs, expectedHash, fileKey } = input;
      const mode =
        expectedMtimeMs === null
          ? { overwrite: input.baseline }
          : { checked: { mtimeMs: expectedMtimeMs, hash: expectedHash, fileKey } };
      const { version, warning } = await storage.save({ relPath, content, mode, providerIdentity });
      return { ...version, warning };
    },
    recovery:
      recovery.kind === "records"
        ? {
            kind: "records",
            async read(relPath) {
              const { records, warnings } = await recovery.read(relPath);
              return {
                warnings,
                records: records.map(({ token, baseline, info }) => ({
                  token,
                  baseline,
                  draft: draft(info),
                })),
              };
            },
            write: recovery.write,
            async clear(relPath, token) {
              await recovery.clear(relPath, token);
            },
          }
        : {
            kind: "checkpoint",
            async read(input) {
              const { info, warning, revision } = await recovery.read(input);
              return { draft: info ? draft(info) : null, warning, revision };
            },
            write: recovery.write,
            clear: recovery.clear,
          },
  };
}
