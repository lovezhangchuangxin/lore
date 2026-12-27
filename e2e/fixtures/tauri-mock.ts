import type { Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import type { WriteOutcome } from "../../packages/host/src/index";
import type { InstallTauriMockOptions } from "./tauri/types";

export type * from "./tauri/types";
export * from "./tauri/books";

// Playwright serializes functions without their imports. Bundle the browser
// modules once per worker and install them in a single synchronous init script.
let browserBundle: Promise<string> | undefined;
async function buildBrowserMock(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: "error",
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(new URL("./tauri/browser.ts", import.meta.url)),
        name: "LoreTauriMock",
        formats: ["iife"],
      },
    },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (output && "output" in output) {
    const entry = output.output.find((item) => item.type === "chunk" && item.isEntry);
    if (entry?.type === "chunk") return entry.code;
  }
  throw new Error("Missing Tauri mock browser bundle");
}

export async function installTauriMock(
  page: Page,
  options: InstallTauriMockOptions = {},
): Promise<void> {
  const code = await (browserBundle ??= buildBrowserMock());
  const json = JSON.stringify(JSON.stringify(options));
  await page.addInitScript({
    content: "(() => {\n" + code + "\nLoreTauriMock.install(JSON.parse(" + json + "));\n})();",
  });
}

/** Hold one host response after the operation completed, optionally simulating
 * a transport disconnect after the host has published a committed write. */
export async function interceptNextReply(
  page: Page,
  command: string,
  options: { hold?: boolean; drop?: boolean },
) {
  await page.evaluate(
    ({ name, hold, drop }) => {
      const host = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke(cmd: string, args: Record<string, unknown>): Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      const released = hold
        ? new Promise<void>((resolve) =>
            window.addEventListener("release-response", () => resolve(), { once: true }),
          )
        : undefined;
      host.invoke = async (cmd, args) => {
        if (cmd !== name) return invoke(cmd, args);
        host.invoke = invoke;
        try {
          const result = await invoke(cmd, args);
          if (
            drop &&
            (result as { result?: WriteOutcome<unknown> })?.result?.status === "committed"
          )
            throw new Error("回执传输中断");
          return result;
        } finally {
          if (released) await released;
        }
      };
    },
    { name: command, ...options },
  );
  return () =>
    page.evaluate(() => {
      window.dispatchEvent(new Event("release-response"));
    });
}
