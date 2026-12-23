import { describe, expect, it } from "vitest";

import { KERNEL_SHARED_MODULES } from "@loreapp/kernel";
import { SHARED_MODULES } from "@loreapp/mod-build";
import * as Vue from "vue";

import { createAppSharedModuleTable } from "../shared-modules";

describe("host shared module table", () => {
  it("wires every shared module expected by the Mod build preset", () => {
    const provided = createAppSharedModuleTable();
    expect(Object.keys(provided).toSorted()).toEqual([...SHARED_MODULES].toSorted());
    expect(provided.vue).toBe(Vue);
    expect(provided["@loreapp/mod-api"]).toBe(KERNEL_SHARED_MODULES["@loreapp/mod-api"]);
    expect(provided.cordis).toBe(KERNEL_SHARED_MODULES.cordis);
  });
});
