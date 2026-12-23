import { describe, expect, it } from "vitest";

import { MOD_LOADER_GLOBAL, SHARED_MODULES, createModConfig } from "../index";

describe("createModConfig", () => {
  it("externalizes exact shared modules and rejects subpath imports", () => {
    const config = createModConfig({ id: "@loreapp/mod-test" });
    expect(config.target).toEqual(["chrome119", "safari17.4"]);
    expect(config.sourcemap).toBe(true);
    expect(config.format).toEqual(["cjs"]);
    const neverBundle = config.deps?.neverBundle;
    expect(Array.isArray(neverBundle)).toBe(true);
    const patterns = neverBundle as RegExp[];
    expect(patterns.some((pattern) => pattern.test("vue"))).toBe(true);
    expect(patterns.some((pattern) => pattern.test("vue/jsx-runtime"))).toBe(false);
    expect(patterns.some((pattern) => pattern.test("@loreapp/mod-api/extra"))).toBe(false);
    expect(patterns.some((pattern) => pattern.test("vue-router"))).toBe(false);
    expect(config.deps?.onlyImport).toEqual(SHARED_MODULES);

    const plugin = (
      config.plugins as Array<{
        resolveId?: (this: { error(message: string): never }, source: string) => unknown;
      }>
    )[0];
    expect(
      plugin?.resolveId?.call(
        {
          error: () => {
            throw new Error("subpath rejected");
          },
        },
        "vue",
      ),
    ).toEqual({
      id: "vue",
      external: true,
    });
    expect(() =>
      plugin?.resolveId?.call(
        {
          error: (message: string) => {
            throw new Error(message);
          },
        },
        "vue/jsx-runtime",
      ),
    ).toThrow(/subpath/);
  });

  it("wraps the CJS bundle in a registration script that receives shared modules", () => {
    const config = createModConfig({ id: "@loreapp/mod-test" });
    const output = config.outputOptions as {
      keepNames?: boolean;
      entryFileNames?: string;
      banner?: string;
      footer?: string;
    };
    expect(output.keepNames).toBe(true);
    expect(output.entryFileNames).toBe("index.js");
    expect(output.banner).toContain(`globalThis.${MOD_LOADER_GLOBAL}.register`);
    expect(output.banner).toContain('id: "@loreapp/mod-test"');
    expect(output.banner).toContain("factory: (require)");
    expect(output.banner).toContain("var module = { exports: {} }");
    expect(output.footer).toContain("return module.exports");
    expect(output.footer).toContain("} });");
  });

  it("adds extra externals to both the external patterns and allowed imports", () => {
    const config = createModConfig({
      id: "@loreapp/mod-test",
      external: ["some-shared"],
      dts: true,
    });
    expect(config.dts).toBe(true);
    expect(config.deps?.onlyImport).toContain("some-shared");
    const patterns = config.deps?.neverBundle as RegExp[];
    expect(patterns.some((pattern) => pattern.test("some-shared"))).toBe(true);
    expect(patterns.some((pattern) => pattern.test("some-shared/sub"))).toBe(false);
  });
});
