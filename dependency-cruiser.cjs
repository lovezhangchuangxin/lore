/** @type {import('dependency-cruiser').IConfiguration} */
const tauriPath = "(^|/)node_modules/(@tauri-apps/|\\.pnpm/@tauri-apps\\+)|^@tauri-apps/";

module.exports = {
  forbidden: [
    {
      name: "host-owns-tauri-api",
      comment: "Only @loreapp/host may import @tauri-apps/* (docs/architecture/monorepo.md).",
      severity: "error",
      from: { pathNot: "^packages/host/" },
      to: { path: tauriPath },
    },
    {
      name: "editor-kernel-is-pure-ts",
      comment: "editor-kernel must not depend on Vue or host.",
      severity: "error",
      from: { path: "^packages/editor-kernel/" },
      to: {
        path: "(^|/)node_modules/(vue|@vue|@loreapp/(host|ui))/|^vue$|^@loreapp/(host|ui)(/|$)|^packages/(host|ui)/",
      },
    },
    {
      name: "ui-only-through-host",
      comment: "The UI layer reaches Tauri only through @loreapp/host.",
      severity: "error",
      from: { path: "^packages/ui/" },
      to: { path: tauriPath },
    },

    {
      name: "ui-slots-is-framework-free",
      comment: "ui-slots core must stay framework-agnostic (docs/architecture/monorepo.md).",
      severity: "error",
      from: { path: "^packages/ui-slots/" },
      to: {
        path: "(^|/)node_modules/(vue|@vue/|cordis|@tauri-apps/|@loreapp/)|^packages/(ui|ui-renderer-vue|host|kernel|mod-api)/|^vue$|^@vue/|^cordis$|^@tauri-apps/|^@loreapp/",
      },
    },
    {
      name: "mod-api-is-thin",
      comment: "mod-api holds schemas, types and thin helpers; it must not depend on UI or host.",
      severity: "error",
      from: { path: "^packages/mod-api/" },
      to: {
        path: "(^|/)node_modules/(vue|@vue/|@tauri-apps/|@loreapp/(host|ui(?![a-z-])|kernel|ui-renderer-vue))|^packages/(host|ui(?![a-z-])|kernel|ui-renderer-vue)/|^vue$|^@vue/|^@tauri-apps/",
      },
    },
    {
      name: "kernel-has-no-ui-or-host",
      comment: "kernel manages lifecycle and services; Vue and host stay outside it.",
      severity: "error",
      from: { path: "^packages/kernel/" },
      to: {
        path: "(^|/)node_modules/(vue|@vue/|@tauri-apps/|@loreapp/(host|ui(?![a-z-])|ui-renderer-vue))|^packages/(host|ui(?![a-z-])|ui-renderer-vue)/|^vue$|^@vue/|^@tauri-apps/",
      },
    },
    {
      name: "ui-renderer-vue-is-presentational",
      comment:
        "The Vue slot renderer only depends on vue and ui-slots, never host/kernel/editor-kernel.",
      severity: "error",
      from: { path: "^packages/ui-renderer-vue/" },
      to: {
        path: "(^|/)node_modules/(@tauri-apps/|@loreapp/(host|kernel|ui(?![a-z-])|editor-kernel))|^packages/(host|kernel|ui(?![a-z-])|editor-kernel)/|^@tauri-apps/",
      },
    },
    {
      name: "ui-uses-editor-through-kernel",
      comment: "Vue components must reach CodeMirror only through @loreapp/editor-kernel.",
      severity: "error",
      from: { path: "^packages/ui/" },
      to: {
        path: "(^|/)node_modules/(@codemirror/|@lezer/|\\.pnpm/@codemirror\\+|\\.pnpm/@lezer\\+)|^@codemirror/|^@lezer/",
      },
    },
    {
      name: "official-mods-use-mod-api",
      comment:
        "Official Mods only depend on mod-api, vue and shared CM6 modules (docs/architecture/monorepo.md).",
      severity: "error",
      from: { path: "^mods/" },
      to: {
        path: "(^|/)node_modules/(@tauri-apps/|cordis|@loreapp/(kernel|host|ui(?![a-z-])|editor-kernel|ui-slots|ui-renderer-vue))|^packages/(host|kernel|ui(?![a-z-])|editor-kernel|ui-slots|ui-renderer-vue)/|^@tauri-apps/|^cordis$|^@loreapp/(kernel|host|ui(?![a-z-])|editor-kernel|ui-slots|ui-renderer-vue)",
      },
    },
  ],
  options: {
    doNotFollow: { path: "(^|/)node_modules/" },
    exclude: { path: "(^|/)(dist|src-tauri|target|coverage|tmp)(/|$)" },
    tsConfig: { fileName: "tsconfig.base.json" },
    tsPreCompilationDeps: true,
  },
};
