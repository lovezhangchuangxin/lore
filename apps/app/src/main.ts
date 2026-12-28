import { createHostBridge } from "@loreapp/host";
import { configureWorkbenchRuntime, getWorkbenchRuntime, type WorkbenchRuntime } from "@loreapp/ui";
import { createApp } from "vue";

import App from "./App.vue";
import { loadHostModSources } from "./mods";
import { createAppSharedModuleTable } from "./shared-modules";

const host = createHostBridge();

configureWorkbenchRuntime({
  onDiscardPreedit: host.discardMarkedText,
  sharedModules: createAppSharedModuleTable(),
  mods: (warn) => loadHostModSources(host, warn),
});

createApp(App).mount("#app");

if (import.meta.env.DEV) {
  Object.defineProperty(window, "__loreWorkbench", {
    configurable: true,
    value: { runtime: getWorkbenchRuntime() satisfies WorkbenchRuntime },
  });
}

if (import.meta.hot) {
  import.meta.hot.on("lore:mod-updated", (payload: { id?: unknown }) => {
    if (typeof payload?.id !== "string") return;
    const runtime = getWorkbenchRuntime();
    runtime.kernel.reloadMod(payload.id).catch((error: unknown) => {
      console.error(`[lore] failed to reload Mod ${payload.id}`, error);
    });
  });
}

// The main window starts hidden (performance budget #6); show it after the
// first painted frames so startup does not flash a blank window.
// requestAnimationFrame is paused while a window is hidden, so a timer is the
// fallback that breaks the deadlock.
let shown = false;
function showMainWindow(): void {
  if (shown) {
    return;
  }
  shown = true;
  host.showMainWindow().catch((error: unknown) => {
    // Browser-only `vite dev` has no Tauri window; that is expected.
    console.warn("[lore] could not show the main window", error);
  });
}

window.requestAnimationFrame(() => {
  window.requestAnimationFrame(showMainWindow);
});
window.setTimeout(showMainWindow, 120);
