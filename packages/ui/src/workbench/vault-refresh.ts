import { effectScope, watch } from "vue";

import type { EditorCore } from "@loreapp/editor-kernel";
import type { HostBridge, VaultChangedEvent } from "@loreapp/host";
import type { DocumentsService, ExternalChange } from "@loreapp/kernel";

import { errorText } from "./format";
import type { VaultState } from "./vault-state";

interface RefreshOptions {
  readonly bridge: Pick<HostBridge, "scanVault">;
  readonly documents: Pick<DocumentsService, "snapshot" | "applyExternalChanges">;
  readonly editorCore: Pick<
    EditorCore,
    "isComposing" | "whenCompositionSettled" | "flushPendingChanges"
  >;
  readonly state: VaultState;
}

/** One serial lane for desktop batches and full checks of the open tabs. */
export function createVaultRefresh({ bridge, documents, editorCore, state }: RefreshOptions) {
  let queue = Promise.resolve();
  let paused = false;
  let rescanPending = false;

  function enqueue(batch?: readonly ExternalChange[]): void {
    const vault = state.current.value;
    if (paused || !vault) return;
    const current = () => !paused && state.current.value === vault;

    const run = async (): Promise<void> => {
      if (!current()) return;
      const before = state.tree.value;
      try {
        const tree = await bridge.scanVault(vault.path);
        // A mutation may already have returned a more recent tree.
        if (current() && state.tree.value === before) state.applyTree(tree);
      } catch (error) {
        if (current() && state.tree.value === before) {
          state.errorMessage.value = `刷新书库失败：${errorText(error)}`;
        }
        // A failed directory scan does not invalidate a file notification.
      }
      if (!current()) return;
      const changes =
        batch ??
        documents.snapshot().tabs.map(({ id }) => ({ relPath: id, kind: "modified" as const }));
      if (!changes.length) return;

      // Sync committed text first. The kernel rechecks the same guard on
      // both sides of the disk read, including for a manual reload.
      while (current() && editorCore.isComposing()) await editorCore.whenCompositionSettled();
      if (!current()) return;
      await editorCore.flushPendingChanges();
      if (current()) await documents.applyExternalChanges(changes, editorCore);
    };

    queue = queue.then(run).catch((error: unknown) => {
      if (current()) state.errorMessage.value = `核对外部修改失败：${errorText(error)}`;
    });
  }

  function drainRescan(): void {
    if (!rescanPending || paused || state.loading.value || state.busy.value) return;
    rescanPending = false;
    enqueue();
  }

  // The shell that first mounted the workbench can be replaced by a Mod.
  const scope = effectScope(true);
  scope.run(() => watch([state.loading, state.busy], drainRescan, { flush: "sync" }));

  return {
    onVaultChanged(event: VaultChangedEvent) {
      if (event.vaultPath === state.vaultPath.value) enqueue(event.changes);
    },
    requestRescan() {
      rescanPending = true;
      drainRescan();
    },
    pauseAndDrain() {
      paused = true;
      return queue;
    },
    resume() {
      paused = false;
      drainRescan();
    },
    dispose() {
      paused = true;
      scope.stop();
    },
  };
}

export type VaultRefresh = ReturnType<typeof createVaultRefresh>;
