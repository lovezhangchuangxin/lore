import { runInThisContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import * as Vue from "vue";

import { createWorkbenchRuntime } from "../runtime";

describe("workbench runtime", () => {
  it("loads a registered Mod script through the host shared module table", async () => {
    const source = `globalThis.__LORE_MOD_LOADER__.register({
      id: "@test/mod-fixture",
      factory: (require) => {
        const { defineComponent, h } = require("vue");
        const Status = defineComponent({
          name: "FixtureStatus",
          setup: () => () => h("span", { class: "fixture-status" }, "fixture"),
        });
        return {
          name: "@test/mod-fixture",
          inject: ["slots"],
          apply(ctx) {
            ctx.slots.register({
              name: "statusbar.items",
              id: "fixture",
              meta: { title: { "zh-CN": "测试" } },
              value: Status,
            });
            ctx.slots.register({
              name: "app.panels",
              id: "fixture",
              meta: { title: { "zh-CN": "测试面板" }, icon: "T" },
              value: Status,
            });
          },
        };
      },
    });`;
    const runtime = createWorkbenchRuntime({
      sharedModules: { vue: Vue },
      executeModScript: async (script) => {
        runInThisContext(script);
      },
      mods: [
        {
          id: "@test/mod-fixture",
          official: true,
          source: { read: async () => source },
        },
      ],
    });

    await vi.waitFor(() => {
      expect(runtime.kernel.ctx.slots.snapshot("statusbar.items")).toHaveLength(1);
      expect(runtime.kernel.ctx.slots.snapshot("app.panels").map((p) => p.id)).toEqual(
        expect.arrayContaining(["lore.search", "fixture"]),
      );
    });
    expect(runtime.kernel.ctx.slots.snapshot("statusbar.items")[0]?.owner).toBe(
      "@test/mod-fixture",
    );
    expect(
      runtime.kernel.ctx.slots.snapshot("app.panels").find((p) => p.id === "fixture")?.meta,
    ).toMatchObject({ icon: "T" });
    await runtime.dispose();
  });

  it("treats a Mod source without official flag as non-official in vanilla mode", async () => {
    const runtime = createWorkbenchRuntime({
      vanilla: true,
      executeModScript: async () => undefined,
      mods: [
        {
          id: "@test/community",
          source: { read: async () => "unused" },
        },
      ],
    });
    await runtime.ready;
    expect(runtime.kernel.isVanilla).toBe(true);
    expect(runtime.kernel.listMods().map((mod) => [mod.id, mod.official, mod.status])).toEqual([
      ["@test/community", false, "suspended"],
    ]);
    await runtime.dispose();
  });

  it("reports a load failure even when there is already a catalog warning", async () => {
    const runtime = createWorkbenchRuntime({
      mods: async (warn) => {
        warn("旧目录已保留");
        return [
          {
            id: "missing",
            source: {
              read: async () => {
                throw new Error("file removed");
              },
            },
          },
        ];
      },
    });
    await runtime.ready;
    expect(runtime.modWarning.value).toContain("旧目录已保留");
    expect(runtime.modWarning.value).toContain("Mod 加载失败，已跳过 missing");
    await runtime.dispose();
  });
});
