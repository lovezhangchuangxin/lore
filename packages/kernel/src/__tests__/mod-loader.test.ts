import { runInThisContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import { ModLoadError } from "../errors";
import { ModLoader } from "../loader/mod-loader";

function registrationScript(id: string): string {
  return `globalThis.__LORE_MOD_LOADER__.register({
    id: ${JSON.stringify(id)},
    factory: () => ({ name: ${JSON.stringify(id)}, apply() {} }),
  });`;
}

describe("ModLoader", () => {
  it("serializes scripts and restores a pre-existing loader facade", async () => {
    const globalStore = globalThis as Record<string, unknown>;
    const previousFacade = { host: true };
    const originalFacade = globalStore.__LORE_MOD_LOADER__;
    globalStore.__LORE_MOD_LOADER__ = previousFacade;

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;
    const loader = new ModLoader({
      sharedModules: {},
      reportLoadError: vi.fn(),
      executeModScript: async (script, id) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        events.push(`start:${id}`);
        try {
          if (id === "first") {
            await firstGate;
          }
          runInThisContext(script);
        } finally {
          events.push(`end:${id}`);
          active -= 1;
        }
      },
    });

    try {
      const first = loader.loadFromScript("first", registrationScript("first"));
      const second = loader.loadFromScript("second", registrationScript("second"));
      await Promise.resolve();
      expect(events).toEqual(["start:first"]);

      releaseFirst();
      const [firstComponent, secondComponent] = await Promise.all([first, second]);
      expect(firstComponent).toHaveProperty("name", "first");
      expect(secondComponent).toHaveProperty("name", "second");
      expect(maxActive).toBe(1);
      expect(events).toEqual(["start:first", "end:first", "start:second", "end:second"]);
      expect(globalStore.__LORE_MOD_LOADER__).toBe(previousFacade);
    } finally {
      releaseFirst();
      if (originalFacade === undefined) {
        delete globalStore.__LORE_MOD_LOADER__;
      } else {
        globalStore.__LORE_MOD_LOADER__ = originalFacade;
      }
    }
  });

  it("rejects scripts that request a shared module the host does not provide", async () => {
    const reports: ModLoadError[] = [];
    const loader = new ModLoader({
      sharedModules: { "@test/shared": { label: "available" } },
      reportLoadError: (_id, error) => reports.push(error),
      executeModScript: async (script) => {
        runInThisContext(script);
      },
    });
    const script = `globalThis.__LORE_MOD_LOADER__.register({
      id: "needs-missing",
      factory: (require) => {
        require("not-provided");
        return { name: "needs-missing", apply() {} };
      },
    });`;

    await expect(loader.loadFromScript("needs-missing", script)).rejects.toMatchObject({
      code: "missing-shared-module",
    });
    expect(reports.map((report) => report.code)).toEqual(["missing-shared-module"]);
    expect("__LORE_MOD_LOADER__" in globalThis).toBe(false);
  });

  it("normalizes default exports and reports invalid modules", async () => {
    const reports: ModLoadError[] = [];
    const loader = new ModLoader({
      sharedModules: {},
      reportLoadError: (_id, error) => reports.push(error),
      executeModScript: vi.fn(async () => undefined),
    });

    const validUrl = `data:text/javascript,${encodeURIComponent("export default { apply() {} };")}`;
    const component = await loader.loadFromUrl("normalized-mod", validUrl, 1);
    expect(component).toHaveProperty("name", "normalized-mod");

    const invalidUrl = `data:text/javascript,${encodeURIComponent("export default 42;")}`;
    await expect(loader.loadFromUrl("invalid-mod", invalidUrl, 1)).rejects.toMatchObject({
      code: "invalid-module",
    });
    expect(reports.map((report) => report.code)).toEqual(["invalid-module"]);
  });
});
