import { getAvailableTranspilers } from "dependency-cruiser";

// Without a supported compiler depcruise silently skips that file extension.
const transpilers = getAvailableTranspilers();
for (const name of ["typescript", "@vue/compiler-sfc"]) {
  const compiler = transpilers.find((item) => item.name === name);
  if (!compiler?.available || !compiler.currentVersion.startsWith(name + "@")) {
    throw new Error(
      `dependency-cruiser cannot load ${name}. Check pnpm exec depcruise --info and reinstall with pnpm install --frozen-lockfile.`,
    );
  }
}

// Resolve workspace symlinks to source. For npm packages match the actual package
// directory, independent of pnpm's virtual store names and peer suffixes.
const npm = (name) => `(^|/)node_modules/${name}/`;
const vue = npm("vue");
const vueLayer = [vue, npm("@vue"), "\\.vue$"];
const codeMirror = npm("@codemirror");
const modApi = "^packages/mod-api/";
const uiSlots = "^packages/ui-slots/";
const implementations = "^packages/(host|ui|ui-renderer-vue|editor-kernel)/";
const vitest = npm("vitest");
const vueTestUtils = npm("@vue/test-utils");

/** @type {import("dependency-cruiser").IConfiguration} */
export default {
  forbidden: [
    {
      name: "no-unresolved",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "host-owns-tauri-api",
      severity: "error",
      from: { pathNot: "^packages/host/" },
      to: { path: npm("@tauri-apps") },
    },
    {
      name: "editor-kernel-is-pure-ts",
      severity: "error",
      from: { path: "^packages/editor-kernel/" },
      to: {
        pathNot: [
          "^packages/editor-kernel/(?!node_modules/|.*\\.vue$)",
          modApi,
          codeMirror,
          npm("@lezer/markdown"),
          npm("@lezer/common"),
          npm("entities"),
          vitest,
        ],
      },
    },
    {
      name: "editor-kernel-mod-api-types-only",
      severity: "error",
      from: { path: "^packages/editor-kernel/" },
      to: { path: modApi, dependencyTypesNot: ["type-only", "type-import"] },
    },
    {
      name: "ui-slots-is-framework-free",
      severity: "error",
      from: { path: uiSlots },
      to: {
        path: [...vueLayer, npm("cordis"), "^packages/(?!ui-slots/)", "^(apps|mods)/"],
      },
    },
    {
      name: "mod-api-is-thin",
      severity: "error",
      from: { path: modApi },
      to: {
        path: [...vueLayer, implementations, "^packages/kernel/", codeMirror + "(?!(state|view)/)"],
      },
    },
    {
      name: "mod-api-cm-types-only",
      severity: "error",
      from: { path: modApi },
      to: { path: codeMirror, dependencyTypesNot: ["type-only"] },
    },
    {
      name: "kernel-has-no-ui-or-host",
      severity: "error",
      from: { path: "^packages/kernel/" },
      to: { path: [...vueLayer, implementations] },
    },
    {
      name: "kernel-no-cm",
      severity: "error",
      from: { path: "^packages/kernel/" },
      to: { path: codeMirror },
    },
    {
      name: "ui-renderer-vue-is-presentational",
      severity: "error",
      from: { path: "^packages/ui-renderer-vue/" },
      to: {
        pathNot: [
          "^packages/ui-renderer-vue/(?!node_modules/)",
          vue,
          uiSlots,
          vitest,
          vueTestUtils,
        ],
      },
    },
    {
      name: "ui-uses-editor-through-kernel",
      severity: "error",
      from: { path: ["^packages/ui/", "^apps/[^/]+/src/"] },
      to: { path: [codeMirror, npm("@lezer")] },
    },
    {
      name: "official-mods-use-mod-api",
      severity: "error",
      from: { path: "^mods/([^/]+)/" },
      to: {
        pathNot: [
          "^mods/$1/(?!node_modules/)",
          modApi,
          vue,
          codeMirror + "(state|view|language)/",
          vitest,
          "^packages/mod-build/",
        ],
      },
    },
    {
      name: "mod-build-only-in-build-config",
      severity: "error",
      from: { path: "^mods/", pathNot: "^mods/[^/]+/tsdown\\.config\\.ts$" },
      to: { path: "^packages/mod-build/" },
    },
    {
      name: "test-tools-only-in-tests",
      severity: "error",
      from: {
        path: ["^packages/(editor-kernel|ui-renderer-vue)/src/", "^mods/[^/]+/src/"],
        pathNot: "/__tests__/",
      },
      to: { path: [vitest, vueTestUtils] },
    },
  ],
  options: {
    // Skip scanning generated and external code, but keep imports of their
    // entry points in the graph. In particular, CodeMirror exports dist/.
    doNotFollow: {
      path: [
        "(^|/)node_modules/",
        "^apps/app/src-tauri(/|$)",
        "^(apps|packages|mods)/[^/]+/(dist|coverage|target)(/|$)",
      ],
    },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      mainFields: ["module", "main", "types"],
    },
    tsConfig: { fileName: "tsconfig.base.json" },
    tsPreCompilationDeps: true,
  },
};
