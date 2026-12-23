import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveModRequest } from "../lore-mods-plugin";

function setupModDir() {
  const dir = mkdtempSync(join(tmpdir(), "lore-mods-plugin-"));
  mkdirSync(join(dir, "dist"));
  writeFileSync(join(dir, "package.json"), '{"name":"@loreapp/mod-test","version":"0.1.0"}');
  writeFileSync(join(dir, "dist/index.js"), "console.log('mod');");
  return dir;
}

describe("lore-mods-plugin", () => {
  it("serves the Mod index and files with traversal protection", () => {
    const dir = setupModDir();
    try {
      const mod = {
        id: "@loreapp/mod-test",
        version: "0.1.0",
        dir,
        packageJson: { name: "@loreapp/mod-test", version: "0.1.0" },
      };
      const index = resolveModRequest([mod], "/mods/index.json");
      expect(index?.contentType).toContain("application/json");
      expect(JSON.parse(String(index?.body))).toEqual([
        {
          id: "@loreapp/mod-test",
          version: "0.1.0",
          official: true,
          packageJson: mod.packageJson,
        },
      ]);

      const file = resolveModRequest([mod], "/mods/@loreapp/mod-test/0.1.0/dist/index.js");
      expect(file?.contentType).toContain("text/javascript");
      expect(String(file?.body)).toContain("console.log");

      expect(resolveModRequest([mod], "/mods/@loreapp/mod-test/0.1.0/../package.json")).toBeNull();
      expect(
        resolveModRequest([mod], "/mods/@loreapp/mod-test/0.1.0/%2e%2e/package.json"),
      ).toBeNull();
      expect(resolveModRequest([mod], "/other")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
