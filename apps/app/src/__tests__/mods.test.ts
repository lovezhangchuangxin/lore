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
});
