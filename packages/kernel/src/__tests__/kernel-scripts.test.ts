import { runInThisContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { setupKernel } from "./fixtures/kernel";

async function executeModScript(script: string) {
  runInThisContext(script);
}

/** A script source for a Mod that registers one `test.list` entry named after its id. */
function scriptSource(id: string) {
  return {
    read: async () =>
      `globalThis.__LORE_MOD_LOADER__.register({
        id: ${JSON.stringify(id)},
        factory: () => ({
          name: ${JSON.stringify(id)},
          inject: ["slots"],
          apply(ctx) {
            ctx.slots.register({ name: "test.list", id: ${JSON.stringify(id)}, value: ${JSON.stringify(id)} });
          },
        }),
      });`,
  };
}

describe("Kernel script Mods", () => {
  it("loads a registration script with shared modules from the host table", async () => {
    const sharedValue = { label: "shared" };
    const { kernel } = setupKernel({
      sharedModules: { "@test/shared": sharedValue },
      executeModScript,
    });
    const source = {
      read: async () =>
        `globalThis.__LORE_MOD_LOADER__.register({
          id: "script-mod",
          factory: (require) => {
            const shared = require("@test/shared");
            return {
              name: "script-mod",
              inject: ["slots"],
              apply(ctx) {
                ctx.slots.register({ name: "test.list", id: "script", value: shared.label });
              },
            };
          },
        });`,
    };
    const record = await kernel.loadModFromScript("script-mod", source);
    expect(record.status).toBe("active");
    const entries = kernel.ctx.slots.snapshot("test.list");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.value).toBe("shared");
    expect(entries[0]?.owner).toBe("script-mod");
    await kernel.dispose();
  });

  it("rejects scripts that request modules outside the host shared table", async () => {
    const { kernel, reports } = setupKernel({ executeModScript });
    const source = {
      read: async () =>
        `globalThis.__LORE_MOD_LOADER__.register({
          id: "missing-shared",
          factory: (require) => {
            require("not-provided");
            return { name: "missing-shared", apply() {} };
          },
        });`,
    };
    await expect(kernel.loadModFromScript("missing-shared", source)).rejects.toMatchObject({
      code: "missing-shared-module",
    });
    expect(reports.some((report) => report.modId === "missing-shared")).toBe(true);
    expect(kernel.listMods().map((mod) => [mod.id, mod.status])).toEqual([
      ["missing-shared", "failed"],
    ]);
    await kernel.dispose();
  });

  it("reloads script Mods with a fresh revision and no stale entries", async () => {
    const { kernel } = setupKernel({ executeModScript });
    const seen: number[] = [];
    let mounts = 0;
    const source = {
      read: async (revision: number) => {
        seen.push(revision);
        mounts += 1;
        const value = `v${mounts}`;
        return `globalThis.__LORE_MOD_LOADER__.register({
          id: "hot-script",
          factory: () => ({
            name: "hot-script",
            inject: ["slots"],
            apply(ctx) {
              ctx.slots.register({ name: "test.list", id: "hot", value: ${JSON.stringify(value)} });
            },
          }),
        });`;
      },
    };
    await kernel.loadModFromScript("hot-script", source, { revision: 1 });
    const first = kernel.ctx.slots.snapshot("test.list");
    expect(first.map((entry) => entry.value)).toEqual(["v1"]);
    await kernel.reloadMod("hot-script");
    expect(seen).toEqual([1, 2]);
    const second = kernel.ctx.slots.snapshot("test.list");
    expect(second).toHaveLength(1);
    expect(second[0]?.value).toBe("v2");
    expect(second[0]?.seq).not.toBe(first[0]?.seq);
    await kernel.dispose();
  });

  it("suspends and restores script Mods in vanilla mode without loading non-official scripts", async () => {
    const { kernel } = setupKernel({ executeModScript });
    const reads: string[] = [];
    const makeSource = (id: string) => ({
      read: async () => {
        reads.push(id);
        return scriptSource(id).read();
      },
    });
    await kernel.loadModFromScript("official-script", makeSource("official-script"), {
      official: true,
    });
    await kernel.loadModFromScript("community-script", makeSource("community-script"));
    await kernel.setVanilla(true);
    expect(kernel.ctx.slots.snapshot("test.list").map((entry) => entry.owner)).toEqual([
      "official-script",
    ]);
    await kernel.setVanilla(false);
    expect(kernel.ctx.slots.snapshot("test.list").map((entry) => entry.owner)).toEqual([
      "official-script",
      "community-script",
    ]);
    expect(reads).toEqual(["official-script", "community-script", "community-script"]);
    await kernel.dispose();
  });

  it("restores the loader facade cleanly when script loads overlap", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolveGate) => {
      releaseFirst = resolveGate;
    });
    let first = true;
    const { kernel } = setupKernel({
      executeModScript: async (script) => {
        if (first) {
          first = false;
          await firstGate;
        }
        runInThisContext(script);
      },
    });
    const loadingA = kernel.loadModFromScript("slow-script", scriptSource("slow-script"));
    const loadingB = kernel.loadModFromScript("fast-script", scriptSource("fast-script"));
    releaseFirst();
    await Promise.all([loadingA, loadingB]);
    expect("__LORE_MOD_LOADER__" in globalThis).toBe(false);
    expect(kernel.ctx.slots.snapshot("test.list")).toHaveLength(2);
    await kernel.dispose();
  });

  it("suspends a script Mod when vanilla mode turns on during script execution", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const { kernel } = setupKernel({
      executeModScript: async (script) => {
        await gate;
        runInThisContext(script);
      },
    });
    const source = {
      read: async () =>
        `globalThis.__LORE_MOD_LOADER__.register({
          id: "racing-script",
          factory: () => ({
            name: "racing-script",
            inject: ["slots"],
            apply(ctx) {
              ctx.slots.register({ name: "test.list", id: "racing", value: "racing" });
            },
          }),
        });`,
    };
    const loading = kernel.loadModFromScript("racing-script", source);
    await kernel.setVanilla(true);
    release();
    const record = await loading;
    expect(record.status).toBe("suspended");
    expect(kernel.ctx.slots.snapshot("test.list")).toHaveLength(0);
    expect(kernel.listMods().map((mod) => [mod.id, mod.status])).toEqual([
      ["racing-script", "suspended"],
    ]);
    await kernel.dispose();
  });

  it("rejects a script load that completes after dispose without reporting an error", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const { kernel, reports } = setupKernel({
      executeModScript: async (script) => {
        await gate;
        runInThisContext(script);
      },
    });
    const loading = kernel.loadModFromScript("slow-script", {
      read: async () =>
        `globalThis.__LORE_MOD_LOADER__.register({
          id: "slow-script",
          factory: () => ({ name: "slow-script", apply() {} }),
        });`,
    });
    const disposing = kernel.dispose();
    release();
    await expect(loading).rejects.toMatchObject({ code: "disposed" });
    await disposing;
    expect(reports).toHaveLength(0);
    expect(kernel.listMods()).toHaveLength(0);
  });

  it("rejects async script factories with a synchronous-factory error", async () => {
    const source = {
      read: async () =>
        `globalThis.__LORE_MOD_LOADER__.register({
          id: "async-factory",
          factory: () => Promise.resolve({ name: "async-factory", apply() {} }),
        });`,
    };
    const { kernel: scriptKernel, reports } = setupKernel({ executeModScript });
    await expect(scriptKernel.loadModFromScript("async-factory", source)).rejects.toThrow(
      /must be synchronous/,
    );
    expect(reports.some((report) => report.modId === "async-factory")).toBe(true);
    await scriptKernel.dispose();
  });

  it("normalizes unnamed class-instance Mods without copying away instance state", async () => {
    const { kernel } = setupKernel({ executeModScript });
    const source = {
      read: async () =>
        `globalThis.__LORE_MOD_LOADER__.register({
          id: "class-instance",
          factory: () => {
            class InstanceMod {
              constructor() {
                Object.defineProperty(this, "apply", {
                  enumerable: false,
                  value: (ctx) => {
                    ctx.slots.register({ name: "test.list", id: "instance", value: "kept" });
                  },
                });
              }
            }
            return new InstanceMod();
          },
        });`,
    };
    await kernel.loadModFromScript("class-instance", source);
    expect(kernel.ctx.slots.snapshot("test.list").map((entry) => entry.value)).toEqual(["kept"]);
    await kernel.dispose();
  });

  it("reports script read failures as failed Mods", async () => {
    const { kernel, reports } = setupKernel({ executeModScript: async () => undefined });
    const source = {
      read: async () => {
        throw new Error("ipc read failed");
      },
    };
    await expect(kernel.loadModFromScript("read-fail", source)).rejects.toMatchObject({
      code: "load-failed",
    });
    expect(reports.some((report) => report.modId === "read-fail")).toBe(true);
    expect(kernel.listMods().map((mod) => [mod.id, mod.status])).toEqual([["read-fail", "failed"]]);
    await kernel.dispose();
  });
});
