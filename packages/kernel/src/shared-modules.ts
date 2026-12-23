import * as Cordis from "cordis";

import * as ModApi from "@loreapp/mod-api";

/** Host-provided module identities that the kernel itself can supply (ADR-0011). */
export const KERNEL_SHARED_MODULES: Readonly<Record<string, unknown>> = {
  cordis: Cordis,
  "@loreapp/mod-api": ModApi,
};
