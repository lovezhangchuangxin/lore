import { defineConfig } from "@playwright/test";

const baseURL = process.env.LORE_E2E_BASE_URL ?? "http://localhost:1420";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  // One worker: the suite exercises one shared dev server, and parallel
  // Chrome instances were starving each other while setting up contexts.
  workers: 1,
  fullyParallel: false,
  use: {
    baseURL,
    channel: "chrome",
    headless: true,
  },
  webServer: process.env.LORE_E2E_BASE_URL
    ? undefined
    : {
        command: "pnpm --filter @loreapp/app dev:web",
        url: "http://localhost:1420",
        reuseExistingServer: true,
        timeout: 60_000,
      },
});
