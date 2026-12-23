import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

import { loreModsPlugin } from "./scripts/lore-mods-plugin.ts";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [vue(), loreModsPlugin()],

  // Vite options tailored for Tauri development.
  // 1. Prevent Vite from obscuring Rust errors.
  clearScreen: false,
  // 2. Tauri expects a fixed port; fail if that port is not available.
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. Do not watch `src-tauri`.
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    // WebView baseline from ADR-0008: Android System WebView 119+ / WKWebView 17.4+.
    target: ["chrome119", "safari17.4"],
    sourcemap: true,
  },
});
