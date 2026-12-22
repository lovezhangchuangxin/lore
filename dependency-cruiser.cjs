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
      name: "ui-uses-editor-through-kernel",
      comment: "Vue components must reach CodeMirror only through @loreapp/editor-kernel.",
      severity: "error",
      from: { path: "^packages/ui/" },
      to: {
        path: "(^|/)node_modules/(@codemirror/|@lezer/|\\.pnpm/@codemirror\\+|\\.pnpm/@lezer\\+)|^@codemirror/|^@lezer/",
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
