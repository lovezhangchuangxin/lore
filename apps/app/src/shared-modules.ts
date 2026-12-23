import { CODEMIRROR_SHARED_MODULES } from "@loreapp/editor-kernel";
import { KERNEL_SHARED_MODULES } from "@loreapp/kernel";
import * as Vue from "vue";

/** Host module identities supplied by the app shell (ADR-0011). */
export function createHostSharedModules(): Readonly<Record<string, unknown>> {
  return {
    vue: Vue,
    ...CODEMIRROR_SHARED_MODULES,
  };
}

/** Complete app shared-module table passed to the workbench runtime. */
export function createAppSharedModuleTable(): Readonly<Record<string, unknown>> {
  return {
    ...KERNEL_SHARED_MODULES,
    ...createHostSharedModules(),
  };
}
