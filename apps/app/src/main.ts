import { createHostBridge } from "@loreapp/host";
import { createApp } from "vue";

import App from "./App.vue";

createApp(App).mount("#app");

// The main window starts hidden (performance budget #6); show it after the
// first painted frames so startup does not flash a blank window.
// requestAnimationFrame is paused while a window is hidden, so a timer is the
// fallback that breaks the deadlock.
const host = createHostBridge();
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
