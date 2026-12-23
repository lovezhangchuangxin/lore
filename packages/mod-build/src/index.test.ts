import { describe, expect, it } from "vitest";

import { SHARED_MODULES, createModConfig } from "./index";

describe("createModConfig", () => {
  it("externalizes shared modules and their subpaths for the WebView baseline", () => {
    const config = createModConfig();
    expect(config.target).toEqual(["chrome119", "safari17.4"]);
    expect(config.sourcemap).toBe(true);
    const neverBundle = config.deps?.neverBundle;
    expect(Array.isArray(neverBundle)).toBe(true);
    const patterns = neverBundle as RegExp[];
    expect(patterns.some((pattern) => pattern.test("vue"))).toBe(true);
    expect(patterns.some((pattern) => pattern.test("vue/jsx-runtime"))).toBe(true);
    expect(patterns.some((pattern) => pattern.test("@loreapp/mod-api/extra"))).toBe(true);
    expect(patterns.some((pattern) => pattern.test("vue-router"))).toBe(false);
    expect(config.deps?.onlyImport).toEqual(SHARED_MODULES);
  });

  it("adds extra externals to both the external patterns and allowed imports", () => {
    const config = createModConfig({ external: ["some-shared"], dts: true });
    expect(config.dts).toBe(true);
    expect(config.deps?.onlyImport).toContain("some-shared");
    const patterns = config.deps?.neverBundle as RegExp[];
    expect(patterns.some((pattern) => pattern.test("some-shared/sub"))).toBe(true);
  });
});
