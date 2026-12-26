import type { HostBridge } from "@loreapp/host";

import type { ShellKind } from "../platform";
import type { VaultRefresh } from "./vault-refresh";

/** The host has a single desktop watcher, shared across all vaults. */
export function createVaultWatcher(
  bridge: Pick<HostBridge, "onVaultChanged" | "startWatching" | "stopWatching">,
  shell: ShellKind,
  refresh: Pick<VaultRefresh, "onVaultChanged" | "requestRescan">,
) {
  let unlisten: (() => void) | null = null;
  let watching = false;
  let queue = Promise.resolve();

  function onVisibilityChange(): void {
    if (document.visibilityState === "visible") refresh.requestRescan();
  }

  function listen(): void {
    if (unlisten) return;
    if (shell === "mobile") {
      document.addEventListener("visibilitychange", onVisibilityChange);
      unlisten = () => document.removeEventListener("visibilitychange", onVisibilityChange);
    } else {
      unlisten = bridge.onVaultChanged(refresh.onVaultChanged);
    }
  }

  function schedule(operation: () => Promise<void>): Promise<void> {
    queue = queue.then(operation, operation);
    return queue;
  }

  function start(path: string): Promise<void> {
    if (shell === "mobile") return Promise.resolve();
    return schedule(async () => {
      if (!unlisten) return;
      await bridge.startWatching(path);
      watching = true;
    });
  }

  function stop(): Promise<void> {
    // Check ownership inside the queue: a start may still be in flight.
    return schedule(async () => {
      if (!watching) return;
      await bridge.stopWatching();
      // A failed stop keeps ownership so disposal can try again.
      watching = false;
    });
  }

  function dispose(): Promise<void> {
    unlisten?.();
    unlisten = null;
    return stop().catch((error: unknown) => {
      console.warn("[lore:workbench] failed to stop file watcher", error);
    });
  }

  return { listen, start, stop, dispose };
}

export type VaultWatcher = ReturnType<typeof createVaultWatcher>;
