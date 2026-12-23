import type { HostBridge } from "@loreapp/host";
import type { DocumentStore } from "@loreapp/kernel";

/** Adapt the host bridge's file commands to the kernel's document store for one vault. */
export function createDocumentStore(bridge: HostBridge, vaultPath: string): DocumentStore {
  return {
    async open(relPath) {
      const opened = await bridge.openFile(vaultPath, relPath);
      const meta = opened.meta;
      return {
        content: opened.content,
        kind: meta.kind,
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
        expectedMtimeMs: input.expectedMtimeMs,
      });
      return { mtimeMs: result.mtimeMs, hash: result.hash };
    },
  };
}
