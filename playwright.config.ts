import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  // One worker: the suite exercises one shared dev server, and parallel
  // Chrome instances were starving each other while setting up contexts.
  workers: 1,
  fullyParallel: false,
  use: {
    baseURL: "http://localhost:1420",
    channel: "chrome",
    headless: true,
  },
  webServer: {
    command: "pnpm --filter @loreapp/app dev:web",
    url: "http://localhost:1420",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
