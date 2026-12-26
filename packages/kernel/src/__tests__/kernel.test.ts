import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runInThisContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import type { Component } from "cordis";

import type { KernelErrorReport } from "../errors";
import { Kernel, ModLoadError } from "../index";

declare module "@loreapp/ui-slots" {
  interface SlotMap {
    "test.list": { kind: "list"; props: { label: string } };
  }
}

function setupKernel(options: { vanilla?: boolean } = {}) {
  const reports: KernelErrorReport[] = [];
  const kernel = new Kernel({ onError: (report) => reports.push(report), ...options });
  kernel.ctx.slots.declare("test.list", "list");
  return { kernel, reports };
}

function modWithEntry(id: string, value: string): Component {
  return {
    name: id,
    inject: ["slots"],
    apply(ctx) {
      ctx.slots.register({ name: "test.list", id, value });
    },
  };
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

describe("Kernel", () => {
  it("mounts a Mod and removes its slot entries on unload", async () => {
    const { kernel } = setupKernel();
    const record = await kernel.loadMod(modWithEntry("mod-a", "payload"));
    expect(record.id).toBe("mod-a");
    expect(record.fiber).not.toBeNull();
    const entries = kernel.ctx.slots.snapshot("test.list");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.owner).toBe("mod-a");
    expect(entries[0]?.value).toBe("payload");

    await kernel.unloadMod("mod-a");
    expect(kernel.slots.snapshot("test.list")).toHaveLength(0);
    expect(kernel.listMods()).toHaveLength(0);
    await expect(kernel.unloadMod("mod-a")).rejects.toMatchObject({ code: "unknown-mod" });
    await kernel.dispose();
  });

  it("rejects duplicate Mod ids without touching the existing Mod", async () => {
    const { kernel } = setupKernel();
    await kernel.loadMod(modWithEntry("mod-a", "one"));
    await expect(kernel.loadMod(modWithEntry("mod-a", "two"))).rejects.toMatchObject({
      code: "already-loaded",
    });
    expect(kernel.ctx.slots.snapshot("test.list")[0]?.value).toBe("one");
    await kernel.dispose();
  });

  it("reports failed Mods, disposes their fibers, and keeps other Mods running", async () => {
    const { kernel, reports } = setupKernel();
    await kernel.loadMod(modWithEntry("mod-good", "ok"));
    const broken: Component = {
      name: "mod-bad",
      apply() {
        throw new Error("boom");
      },
    };
    await expect(kernel.loadMod(broken, { id: "mod-bad" })).rejects.toMatchObject({
      code: "load-failed",
    });

    const failure = reports.find((report) => report.modId === "mod-bad");
    expect(failure).toBeDefined();
    if (!failure) {
      throw new Error("expected a failure report");
    }
    expect(failure.stage).toBe("load");
    expect((failure.error as Error).message).toBe("boom");
    expect(kernel.listMods().map((mod) => [mod.id, mod.status])).toEqual([
      ["mod-good", "active"],
      ["mod-bad", "failed"],
    ]);
    expect(kernel.ctx.slots.snapshot("test.list").map((entry) => entry.owner)).toEqual([
      "mod-good",
    ]);
    await kernel.dispose();
  });

  it("rejects Mods with missing dependencies as PENDING and reports missing services", async () => {
    const { kernel, reports } = setupKernel();
    const pending: Component = {
      name: "mod-pending",
      inject: ["missingService"],
      apply() {
        throw new Error("should not run");
      },
    };
    let error: unknown;
    try {
      await kernel.loadMod(pending, { id: "mod-pending" });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ModLoadError);
    expect(error).toMatchObject({ code: "missing-dependencies", missing: ["missingService"] });
    expect(reports).toHaveLength(1);
    expect(reports[0]?.missing).toEqual(["missingService"]);
    expect(kernel.listMods().map((mod) => [mod.id, mod.status])).toEqual([
      ["mod-pending", "failed"],
    ]);
    expect(kernel.listMods()[0]?.missing).toEqual(["missingService"]);
    await kernel.dispose();
  });

  it("disposes a Mod fiber that settles after the kernel starts disposing", async () => {
    const { kernel } = setupKernel();
    let releaseApply!: () => void;
    let startedApply!: () => void;
    let disposed = false;
    const applyStarted = new Promise<void>((settle) => {
      startedApply = settle;
    });
    const applyGate = new Promise<void>((settle) => {
      releaseApply = settle;
    });
    const component: Component = {
      name: "settling-mod",
      inject: ["slots"],
      async apply(ctx) {
        startedApply();
        await applyGate;
        ctx.slots.register({ name: "test.list", id: "late", value: "late" });
        ctx.effect(() => () => {
          disposed = true;
        });
      },
    };

    const loading = kernel.loadMod(component);
    await applyStarted;
    const disposing = kernel.dispose();
    releaseApply();

    await expect(loading).rejects.toMatchObject({ code: "disposed" });
    await disposing;
    expect(disposed).toBe(true);
    expect(kernel.listMods()).toHaveLength(0);
    expect(kernel.slots.snapshot("test.list")).toHaveLength(0);
  });

  it("hot reloads URL Mods with a fresh revision and no stale entries", async () => {
    const { kernel } = setupKernel();
    delete (globalThis as { __loreHotCounter?: number }).__loreHotCounter;
    const url = pathToFileURL(resolve(import.meta.dirname, "fixtures/hot-mod.mjs")).href;
    await kernel.loadModFromUrl("hot-mod", url, { revision: 1 });
    const first = kernel.ctx.slots.snapshot("test.list");
    expect(first).toHaveLength(1);
    expect(first[0]?.owner).toBe("hot-mod");

    await kernel.reloadMod("hot-mod");
    const second = kernel.ctx.slots.snapshot("test.list");
    expect(second).toHaveLength(1);
    expect(second[0]?.seq).not.toBe(first[0]?.seq);
    expect(second[0]?.value).toBe("v2");
    expect(kernel.listMods()).toHaveLength(1);
    await kernel.dispose();
    delete (globalThis as { __loreHotCounter?: number }).__loreHotCounter;
  });

  it("rejects invalid module exports from URL Mods", async () => {
    const { kernel } = setupKernel();
    const url = `data:text/javascript,${encodeURIComponent("export default 42;")}`;
    await expect(kernel.loadModFromUrl("bad-module", url)).rejects.toMatchObject({
      code: "invalid-module",
    });
    await kernel.dispose();
  });

  it("suspends non-official Mods in vanilla mode and restores them afterwards", async () => {
    const { kernel } = setupKernel();
    await kernel.loadMod(modWithEntry("official-mod", "official"), { official: true });
    await kernel.loadMod(modWithEntry("community-mod", "community"));

    await kernel.setVanilla(true);
    expect(kernel.isVanilla).toBe(true);
    expect(kernel.ctx.slots.snapshot("test.list").map((entry) => entry.owner)).toEqual([
      "official-mod",
    ]);
    expect(kernel.listMods().map((mod) => [mod.id, mod.status])).toEqual([
      ["official-mod", "active"],
      ["community-mod", "suspended"],
    ]);

    await kernel.setVanilla(false);
    expect(kernel.isVanilla).toBe(false);
    expect(kernel.ctx.slots.snapshot("test.list").map((entry) => entry.owner)).toEqual([
      "official-mod",
      "community-mod",
    ]);
    expect(kernel.listMods().map((mod) => [mod.id, mod.status])).toEqual([
      ["official-mod", "active"],
      ["community-mod", "active"],
    ]);
    await kernel.dispose();
  });

  it("cleans up all Mods on dispose", async () => {
    const { kernel } = setupKernel();
    await kernel.loadMod(modWithEntry("mod-a", "payload"));
    const slots = kernel.slots;
    await kernel.dispose();
    expect(slots.snapshot("test.list")).toHaveLength(0);
    expect(kernel.listMods()).toHaveLength(0);
    await expect(kernel.loadMod(modWithEntry("mod-b", "payload"))).rejects.toThrow(/disposed/);
  });

  it("reports import failures, records failed Mods and allows retrying via reload", async () => {
    const { kernel, reports } = setupKernel();
    const invalidUrl = `data:text/javascript,${encodeURIComponent("export default 42;")}`;
    await expect(kernel.loadModFromUrl("bad-export", invalidUrl)).rejects.toMatchObject({
      code: "invalid-module",
    });
    expect(reports.some((report) => report.modId === "bad-export")).toBe(true);
    expect(kernel.listMods().map((mod) => [mod.id, mod.status])).toEqual([
      ["bad-export", "failed"],
    ]);

    const missingUrl = pathToFileURL(
      resolve(import.meta.dirname, "fixtures/does-not-exist.mjs"),
    ).href;
    await expect(kernel.loadModFromUrl("missing-mod", missingUrl)).rejects.toMatchObject({
      code: "load-failed",
    });
    expect(reports.some((report) => report.modId === "missing-mod")).toBe(true);
    await expect(kernel.reloadMod("missing-mod")).rejects.toMatchObject({ code: "load-failed" });
    expect(
      kernel
        .listMods()
        .map((mod) => mod.status)
        .toSorted(),
    ).toEqual(["failed", "failed"]);

    await kernel.unloadMod("bad-export");
    expect(kernel.listMods().map((mod) => mod.id)).toEqual(["missing-mod"]);
    await kernel.dispose();
  });

  it("rejects concurrent loads of the same Mod id without double-mounting", async () => {
    const { kernel } = setupKernel();
    const url = `data:text/javascript,${encodeURIComponent(`export default {
      name: "dup-mod",
      inject: ["slots"],
      apply(ctx) { ctx.slots.register({ name: "test.list", id: "dup", value: "x" }); }
    };`)}`;
    const first = kernel.loadModFromUrl("dup-mod", url);
    const second = kernel.loadModFromUrl("dup-mod", url);
    const settled = await Promise.allSettled([first, second]);
    expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = settled.find((result) => result.status === "rejected");
    expect(rejected).toBeDefined();
    if (rejected && rejected.status === "rejected") {
      expect(rejected.reason).toMatchObject({ code: "already-loaded" });
    }
    expect(kernel.ctx.slots.snapshot("test.list")).toHaveLength(1);
    expect(kernel.listMods().map((mod) => [mod.id, mod.status])).toEqual([["dup-mod", "active"]]);
    await kernel.dispose();
  });

  it("suspends a Mod when vanilla mode is enabled while it is still importing", async () => {
    const { kernel } = setupKernel();
    const url = `data:text/javascript,${encodeURIComponent(`export default {
      name: "late-mod",
      inject: ["slots"],
      apply(ctx) { ctx.slots.register({ name: "test.list", id: "late", value: "x" }); }
    };`)}`;
    const loading = kernel.loadModFromUrl("late-mod", url);
    await kernel.setVanilla(true);
    await loading;
    expect(kernel.ctx.slots.snapshot("test.list")).toHaveLength(0);
    expect(kernel.listMods().map((mod) => [mod.id, mod.status])).toEqual([
      ["late-mod", "suspended"],
    ]);
    await kernel.dispose();
  });

  it("rejects an import that finishes after dispose and leaves no Mod behind", async () => {
    const { kernel } = setupKernel();
    const url = `data:text/javascript,${encodeURIComponent(`export default {
      name: "slow-mod",
      inject: ["slots"],
      apply(ctx) { ctx.slots.register({ name: "test.list", id: "slow", value: "x" }); }
    };`)}`;
    const loading = kernel.loadModFromUrl("slow-mod", url);
    const disposing = kernel.dispose();
    await expect(loading).rejects.toMatchObject({ code: "disposed" });
    await disposing;
    expect(kernel.listMods()).toHaveLength(0);
  });

  it("attributes child-fiber slot registrations and dispose errors to the owning Mod", async () => {
    const { kernel, reports } = setupKernel();
    const parent: Component = {
      name: "parent-mod",
      inject: ["slots"],
      apply(ctx) {
        ctx.use({
          name: "child",
          inject: ["slots"],
          apply(childCtx) {
            childCtx.slots.register({ name: "test.list", id: "child-entry", value: "child" });
          },
        });
        ctx.effect(
          () => () => {
            throw new Error("dispose boom");
          },
          "throwing disposer",
        );
      },
    };
    await kernel.loadMod(parent);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
    const entries = kernel.ctx.slots.snapshot("test.list");
    expect(entries.map((entry) => [entry.id, entry.owner])).toEqual([
      ["child-entry", "parent-mod"],
    ]);

    await kernel.unloadMod("parent-mod");
    const disposeReport = reports.find(
      (report) => report.modId === "parent-mod" && report.stage === "dispose",
    );
    expect(disposeReport).toBeDefined();
    if (!disposeReport) {
      throw new Error("expected a dispose report");
    }
    expect((disposeReport.error as Error).message).toBe("dispose boom");
    await kernel.dispose();
  });

  it("keeps restoring other Mods when one vanilla restore fails", async () => {
    const { kernel } = setupKernel();
    let mounts = 0;
    const flaky: Component = {
      name: "flaky-mod",
      inject: ["slots"],
      apply(ctx) {
        mounts += 1;
        if (mounts > 1) {
          throw new Error("broken update");
        }
        ctx.slots.register({ name: "test.list", id: "flaky", value: "ok" });
      },
    };
    await kernel.loadMod(flaky);
    await kernel.loadMod(modWithEntry("stable-mod", "ok"));
    await kernel.setVanilla(true);
    await kernel.setVanilla(false);
    expect(
      kernel
        .listMods()
        .map((mod) => [mod.id, mod.status])
        .toSorted(),
    ).toEqual([
      ["flaky-mod", "failed"],
      ["stable-mod", "active"],
    ]);
    expect(kernel.ctx.slots.snapshot("test.list").map((entry) => entry.owner)).toEqual([
      "stable-mod",
    ]);
    await kernel.dispose();
  });

  it("falls back to console.error when the error callback throws", async () => {
    const kernel = new Kernel({
      onError: () => {
        throw new Error("callback boom");
      },
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(
        kernel.loadMod(
          {
            name: "bad",
            apply() {
              throw new Error("original");
            },
          },
          { id: "bad" },
        ),
      ).rejects.toMatchObject({ code: "load-failed" });
      expect(spy).toHaveBeenCalled();
      expect(kernel.errorReports.some((report) => report.modId === "bad")).toBe(true);
    } finally {
      spy.mockRestore();
      await kernel.dispose();
    }
  });

  it("does not attribute an entry to a caller-supplied owner when the Mod is known", async () => {
    const { kernel } = setupKernel();
    const mod: Component = {
      name: "real-mod",
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.register({ name: "test.list", id: "x", owner: "official-mod", value: "x" });
      },
    };
    await kernel.loadMod(mod);
    expect(kernel.ctx.slots.snapshot("test.list")[0]?.owner).toBe("real-mod");
    await kernel.dispose();
  });

  it("loads a registration script with shared modules from the host table", async () => {
    const sharedValue = { label: "shared" };
    const kernel = new Kernel({
      onError: () => undefined,
      sharedModules: { "@test/shared": sharedValue },
      executeModScript: async (script) => {
        runInThisContext(script);
      },
    });
    kernel.ctx.slots.declare("test.list", "list");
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
    const reports: KernelErrorReport[] = [];
    const kernel = new Kernel({
      onError: (report) => reports.push(report),
      executeModScript: async (script) => {
        runInThisContext(script);
      },
    });
    kernel.ctx.slots.declare("test.list", "list");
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
    const kernel = new Kernel({
      onError: () => undefined,
      executeModScript: async (script) => {
        runInThisContext(script);
      },
    });
    kernel.ctx.slots.declare("test.list", "list");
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
    const kernel = new Kernel({
      onError: () => undefined,
      executeModScript: async (script) => {
        runInThisContext(script);
      },
    });
    kernel.ctx.slots.declare("test.list", "list");
    const reads: string[] = [];
    const makeSource = (id: string) => ({
      read: async () => {
        reads.push(id);
        return `globalThis.__LORE_MOD_LOADER__.register({
          id: ${JSON.stringify(id)},
          factory: () => ({
            name: ${JSON.stringify(id)},
            inject: ["slots"],
            apply(ctx) {
              ctx.slots.register({ name: "test.list", id: ${JSON.stringify(id)}, value: ${JSON.stringify(id)} });
            },
          }),
        });`;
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
    const kernel = new Kernel({
      onError: () => undefined,
      executeModScript: async (script) => {
        if (first) {
          first = false;
          await firstGate;
        }
        runInThisContext(script);
      },
    });
    kernel.ctx.slots.declare("test.list", "list");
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
    const kernel = new Kernel({
      onError: () => undefined,
      executeModScript: async (script) => {
        await gate;
        runInThisContext(script);
      },
    });
    kernel.ctx.slots.declare("test.list", "list");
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
    const reports: KernelErrorReport[] = [];
    const kernel = new Kernel({
      onError: (report) => reports.push(report),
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
    const reports: KernelErrorReport[] = [];
    const source = {
      read: async () =>
        `globalThis.__LORE_MOD_LOADER__.register({
          id: "async-factory",
          factory: () => Promise.resolve({ name: "async-factory", apply() {} }),
        });`,
    };
    const scriptKernel = new Kernel({
      onError: (report) => reports.push(report),
      executeModScript: async (script) => {
        runInThisContext(script);
      },
    });
    scriptKernel.ctx.slots.declare("test.list", "list");
    await expect(scriptKernel.loadModFromScript("async-factory", source)).rejects.toThrow(
      /must be synchronous/,
    );
    expect(reports.some((report) => report.modId === "async-factory")).toBe(true);
    await scriptKernel.dispose();
  });

  it("normalizes unnamed class-instance Mods without copying away instance state", async () => {
    const kernel = new Kernel({
      onError: () => undefined,
      executeModScript: async (script) => {
        runInThisContext(script);
      },
    });
    kernel.ctx.slots.declare("test.list", "list");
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
    const reports: KernelErrorReport[] = [];
    const kernel = new Kernel({
      onError: (report) => reports.push(report),
      executeModScript: async () => undefined,
    });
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
