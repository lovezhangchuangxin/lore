import { effectScope, watch } from "vue";

import type { EditorCore } from "@loreapp/editor-kernel";
import type { HostBridge, VaultChangedEvent } from "@loreapp/host";
import type { DocumentsService, ExternalChange } from "@loreapp/kernel";

import { errorText } from "../format";
import { pathAffected } from "../tree";
import type { VaultState } from "./state";

interface RefreshOptions {
  readonly bridge: Pick<HostBridge, "scanVault">;
  readonly documents: Pick<
    DocumentsService,
    "snapshot" | "waitForPendingOpens" | "applyExternalChanges"
  >;
  readonly editorCore: Pick<
    EditorCore,
    "isComposing" | "whenCompositionSettled" | "flushPendingChanges" | "invalidateDecorations"
  >;
  readonly state: VaultState;
  readonly onFilesChanged?: (changes?: readonly ExternalChange[]) => void;
}

/** One serial lane for desktop batches and full checks of the open tabs. */
export function createVaultRefresh({
  bridge,
  documents,
  editorCore,
  state,
  onFilesChanged,
}: RefreshOptions) {
  let queue = Promise.resolve();
  let paused = false;
  let rescanPending = false;
  let restoringPath: string | null = null;
  let deferred: Map<string, ExternalChange> | null = null;
  let interruptOpenWait: (() => void) | undefined;

  // The host reports the state at the end of each batch. Keep the last
  // observation per path, including an empty batch for a tree-only check.
  function defer(batch: readonly ExternalChange[]): void {
    deferred ??= new Map();
    for (const change of batch) deferred.set(change.relPath, change);
  }

  async function refreshTree(path: string, current: () => boolean): Promise<void> {
    if (state.busy.value) return defer([]);
    const before = state.tree.value;
    try {
      const tree = await bridge.scanVault(path);
      if (!current() || state.tree.value !== before) return;
      // The operation may still return an older snapshot. Reconcile once
      // idle, keeping this earlier notification in order for the documents.
      if (state.busy.value) return defer([]);
      state.applyTree(tree);
    } catch (error) {
      if (current() && state.tree.value === before) {
        if (state.busy.value) return defer([]);
        state.errorMessage.value = `刷新书库失败：${errorText(error)}`;
      }
    }
  }

  function enqueue(batch?: readonly ExternalChange[]): void {
    const vault = state.current.value;
    if (paused || !vault) return;
    const current = () => !paused && state.current.value === vault;

    const run = async (): Promise<void> => {
      if (!current()) return;
      // A failed directory scan does not invalidate a file notification.
      await refreshTree(vault.path, current);
      if (!current()) return;
      onFilesChanged?.(batch);
      if (state.images.invalidate(batch)) editorCore.invalidateDecorations();
      // A manual open can outlive the background restore. A batch applied
      // before that read publishes its tab would miss the file entirely.
      if (batch?.length === 0) return;
      const opened = documents.waitForPendingOpens(
        (id) =>
          !batch ||
          batch.some(({ relPath, kind }) =>
            kind === "deleted" ? pathAffected(id, relPath) : id === relPath,
          ),
      );
      // A switch cancels pending opens on detach. Only the serial queue's
      // current wait can be interrupted, never a reload already in the kernel.
      const interrupted = new Promise<void>((resolve) => {
        interruptOpenWait = resolve;
      });
      await Promise.race([opened, interrupted]);
      interruptOpenWait = undefined;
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

  function drainDeferred(): void {
    if (paused || state.loading.value || state.busy.value) return;
    restoringPath = null;
    if (rescanPending) enqueue();
    else if (deferred) enqueue([...deferred.values()]);
    rescanPending = false;
    deferred = null;
  }

  // The shell that first mounted the workbench can be replaced by a Mod.
  const scope = effectScope(true);
  scope.run(() => {
    watch([state.loading, state.busy], drainDeferred, { flush: "sync" });
    // Own moves don't arrive through the filesystem watcher. Both the old
    // location and a previously missing destination may be in open notes.
    watch(
      state.pathChange,
      (change) => {
        if (!change) return;
        const changes: ExternalChange[] = [{ relPath: change.from, kind: "deleted" }];
        if (change.to) changes.push({ relPath: change.to, kind: "modified" });
        if (state.images.invalidate(changes)) editorCore.invalidateDecorations();
      },
      { flush: "sync" },
    );
  });

  return {
    // Only the new attachment is deferred. The old vault remains live while
    // the picker is open and during preflight, when loading is also true.
    beginRestore(path: string) {
      restoringPath = path;
    },
    onVaultChanged(event: VaultChangedEvent) {
      if (event.vaultPath === restoringPath) return defer(event.changes);
      if (event.vaultPath !== state.vaultPath.value) return;
      if (state.busy.value) defer(event.changes);
      else enqueue(event.changes);
    },
    requestRescan() {
      rescanPending = true;
      drainDeferred();
    },
    pauseAndDrain() {
      paused = true;
      interruptOpenWait?.();
      return queue;
    },
    resume() {
      paused = false;
      drainDeferred();
    },
    dispose() {
      paused = true;
      interruptOpenWait?.();
      restoringPath = null;
      deferred = null;
      scope.stop();
    },
  };
}

export type VaultRefresh = ReturnType<typeof createVaultRefresh>;
