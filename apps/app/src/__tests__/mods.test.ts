import { describe, expect, it, vi } from "vitest";

import type { HostBridge, HostModEntry } from "@loreapp/host";

import { loadHostModSources } from "../mods";

function createHost(entries: HostModEntry[], files: Record<string, string>): HostBridge {
  return {
    listMods: vi.fn(async () => ({ entries, warnings: ["旧目录已保留"] })),
    readModFile: vi.fn(async (id: string, version: string, path: string) => {
      const body = files[`${id}@${version}/${path}`];
      if (body === undefined) {
        throw new Error(`missing fixture file: ${id}@${version}/${path}`);
      }
      return body;
    }),
  } as unknown as HostBridge;
}

const officialPackage = {
  name: "@loreapp/mod-word-count",
  version: "0.1.0",
  lore: {
    mod: {
      displayName: { "zh-CN": "字数统计" },
      engines: { lore: "^0.1.0" },
      entry: "./dist/main.js",
    },
  },
};

const communityPackage = {
  name: "community",
  version: "1.0.0",
  lore: {
    mod: {
      displayName: { "zh-CN": "社区" },
      engines: { lore: "^0.1.0" },
    },
  },
};

describe("loadHostModSources", () => {
  it("maps host entries to script sources, strips ./ from entry and skips invalid/duplicate Mods", async () => {
    const host = createHost(
      [
        {
          id: "@loreapp/mod-word-count",
          version: "0.1.0",
          official: true,
          packageJson: officialPackage,
        },
        {
          id: "community",
          version: "2.0.0",
          official: false,
          packageJson: { name: "community", version: "2.0.0", lore: { mod: {} } },
        },
        { id: "community", version: "1.0.0", official: false, packageJson: communityPackage },
        {
          id: "community",
          version: "0.9.0",
          official: false,
          packageJson: { ...communityPackage, version: "0.9.0" },
        },
      ],
      {
        "@loreapp/mod-word-count@0.1.0/dist/main.js": "official script",
        "community@1.0.0/dist/index.js": "community script",
      },
    );
    const warn = vi.fn();
    const sources = await loadHostModSources(host, warn);
    expect(warn).toHaveBeenCalledWith("旧目录已保留");
    expect(warn).toHaveBeenCalledWith("已跳过清单无效的 Mod：community@2.0.0");
    expect(sources.map((source) => [source.id, source.official])).toEqual([
      ["@loreapp/mod-word-count", true],
      ["community", false],
    ]);
    await expect(sources[0]?.source.read(1)).resolves.toBe("official script");
    await expect(sources[1]?.source.read(1)).resolves.toBe("community script");
    expect(host.readModFile).toHaveBeenCalledWith(
      "@loreapp/mod-word-count",
      "0.1.0",
      "dist/main.js",
      true,
    );
    expect(host.readModFile).toHaveBeenCalledWith("community", "1.0.0", "dist/index.js", false);
  });

  it("loads a Mod only on the platforms its manifest names, and says nothing about it", async () => {
    const desktopOnly = {
      name: "desktop-only",
      version: "2.0.0",
      lore: {
        mod: {
          displayName: { "zh-CN": "只在桌面" },
          engines: { lore: "^0.1.0" },
          platforms: ["macos", "windows", "linux"],
        },
      },
    };
    // An older release that never named platforms still runs everywhere.
    const everywhere = {
      ...desktopOnly,
      version: "1.0.0",
      lore: { mod: { ...desktopOnly.lore.mod, platforms: undefined } },
    };
    const host = createHost(
      [
        { id: "desktop-only", version: "2.0.0", official: true, packageJson: desktopOnly },
        { id: "desktop-only", version: "1.0.0", official: true, packageJson: everywhere },
        {
          id: "@loreapp/mod-word-count",
          version: "0.1.0",
          official: true,
          packageJson: officialPackage,
        },
      ],
      {
        "desktop-only@2.0.0/dist/index.js": "new",
        "desktop-only@1.0.0/dist/index.js": "old",
      },
    );
    const warn = vi.fn();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    const onMac = await loadHostModSources(host, warn, "macos");
    expect(onMac.map((source) => source.id)).toEqual(["desktop-only", "@loreapp/mod-word-count"]);
    await expect(onMac[0]?.source.read(1)).resolves.toBe("new");

    const onAndroid = await loadHostModSources(host, warn, "android");
    expect(onAndroid.map((source) => source.id)).toEqual([
      "desktop-only",
      "@loreapp/mod-word-count",
    ]);
    await expect(onAndroid[0]?.source.read(1)).resolves.toBe("old");

    // Skipping is the Mod's own declaration, not a problem to report.
    expect(warn.mock.calls).toEqual([["旧目录已保留"], ["旧目录已保留"]]);
    expect(info).toHaveBeenCalledWith("[lore] desktop-only@2.0.0 does not run on android");
    info.mockRestore();
  });
});
