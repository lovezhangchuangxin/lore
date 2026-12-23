import { describe, expect, it } from "vitest";

import {
  ModManifestSchema,
  ModpackSchema,
  PUBLIC_SLOTS,
  defineMod,
  getJsonSchemas,
  localizeText,
  resolveModManifest,
  type SlotEntryInput,
} from "../index";

const packageJson = {
  name: "hello-mod",
  version: "0.1.0",
  type: "module",
  exports: { ".": "./dist/index.js" },
  lore: {
    mod: {
      displayName: { "zh-CN": "你好 Mod", en: "Hello Mod" },
      description: { "zh-CN": "在状态栏显示 Hello。" },
      engines: { lore: "^0.1.0" },
      platforms: ["macos", "android"],
      permissions: ["ui:slots", "commands", "notifications"],
      external: ["vue"],
    },
  },
};

describe("Mod manifest schemas", () => {
  it("resolves lore.mod metadata with package identity and defaults", () => {
    const manifest = resolveModManifest(packageJson);
    expect(manifest.name).toBe("hello-mod");
    expect(manifest.version).toBe("0.1.0");
    expect(manifest.entry).toBe("./dist/index.js");
    expect(manifest.displayName["zh-CN"]).toBe("你好 Mod");
    expect(manifest.permissions).toEqual(["ui:slots", "commands", "notifications"]);
  });

  it("accepts scoped packages and applies defaults for optional lists", () => {
    const manifest = resolveModManifest({
      name: "@loreapp/mod-word-count",
      version: "1.2.3-beta.1",
      lore: {
        mod: {
          displayName: { "zh-CN": "字数目标" },
          engines: { lore: "^0.1.0" },
        },
      },
    });
    expect(manifest.permissions).toEqual([]);
    expect(manifest.external).toEqual([]);
    expect(manifest.name).toBe("@loreapp/mod-word-count");
  });

  it("rejects invalid package names, versions, and empty display names", () => {
    expect(() => ModManifestSchema.parse({ name: "Bad Name", version: "0.1.0" })).toThrow();
    expect(() =>
      resolveModManifest({
        ...packageJson,
        version: "not-semver",
      }),
    ).toThrow();
    expect(() =>
      resolveModManifest({
        ...packageJson,
        lore: { mod: { ...packageJson.lore.mod, displayName: {} } },
      }),
    ).toThrow();
  });

  it("validates modpacks with fixed Mod versions", () => {
    const pack = ModpackSchema.parse({
      id: "loreapp.web-novel-daily",
      version: "0.1.0",
      displayName: { "zh-CN": "日更整合包" },
      mods: [
        { name: "@loreapp/mod-focus", version: "0.1.0" },
        { name: "@loreapp/mod-word-goal", version: "0.1.0" },
      ],
    });
    expect(pack.mods).toHaveLength(2);
    expect(() =>
      ModpackSchema.parse({
        id: "Bad Pack",
        version: "0.1.0",
        displayName: { "zh-CN": "x" },
        mods: [],
      }),
    ).toThrow();
  });

  it("generates JSON Schema for tooling", () => {
    const schemas = getJsonSchemas();
    expect(schemas.modManifest).toHaveProperty("type", "object");
    expect(schemas.modManifest).toHaveProperty("properties.name");
    expect(schemas.modpack).toHaveProperty("type", "object");
  });
});

describe("Mod author helpers", () => {
  it("lists each public slot once", () => {
    const names = PUBLIC_SLOTS.map((slot) => slot.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("narrows Mod context to injected services and types slot entries", () => {
    const typedMod = defineMod({
      name: "typed-mod",
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.snapshot("statusbar.items");
      },
    });
    expect(typedMod.name).toBe("typed-mod");

    const missingInject = defineMod({
      name: "missing-inject",
      apply(ctx) {
        // @ts-expect-error slots must be declared in inject before use
        return ctx.slots;
      },
    });
    void missingInject;

    // @ts-expect-error app.panels requires PanelMeta
    const missingMeta: SlotEntryInput<"app.panels"> = {
      name: "app.panels",
      id: "panel",
      value: {},
    };
    void missingMeta;

    const badValue: SlotEntryInput<"app.panels"> = {
      name: "app.panels",
      id: "panel",
      meta: { title: { "zh-CN": "面板" } },
      // @ts-expect-error panel value must be a component-like value
      value: "not-a-component",
    };
    void badValue;
  });

  it("picks the best matching localized text", () => {
    const text = { "zh-CN": "字数", en: "Words" };
    expect(localizeText(text, "zh-CN")).toBe("字数");
    expect(localizeText(text, "en-US")).toBe("Words");
    expect(localizeText(text, "fr-FR")).toBe("字数");
  });
});
