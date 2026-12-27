// @vitest-environment node
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { ICruiseResult } from "dependency-cruiser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "../../../..");
const parent = mkdtempSync(join(tmpdir(), "lore-depcruise-"));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

function createProject() {
  const root = mkdtempSync(join(parent, "project-"));
  function write(file: string, content: string) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }

  function linkPackage(name: string, dir: string) {
    const link = join(root, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(join(root, dir), link, "junction");
  }

  function run(args: string[], env = process.env) {
    const result = spawnSync(
      "depcruise",
      [...args, "--config", join(repo, ".dependency-cruiser.mjs")],
      {
        cwd: root,
        encoding: "utf8",
        env,
      },
    );
    if (result.error) throw result.error;
    return result;
  }

  function graph(...paths: string[]): ICruiseResult {
    // The JSON reporter always exits with 0. The lint result is in the summary.
    const result = run([...paths, "--output-type", "json"]);
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  }

  copyFileSync(join(repo, "tsconfig.base.json"), join(root, "tsconfig.base.json"));
  // The workspace packages have no main field or index file to fall back to.
  for (const pkg of [
    "host",
    "editor-kernel",
    "kernel",
    "mod-api",
    "mod-build",
    "ui",
    "ui-slots",
    "ui-renderer-vue",
  ]) {
    const name = "@loreapp/" + pkg;
    const dir = "packages/" + pkg;
    write(dir + "/package.json", JSON.stringify({ name, exports: { ".": "./src/public.ts" } }));
    write(dir + "/src/public.ts", "export type Contract = string;");
    linkPackage(name, dir);
  }
  for (const name of [
    "vue",
    "cordis",
    "vitest",
    "@codemirror/view",
    "@codemirror/state",
    "@codemirror/language",
    "@codemirror/commands",
    "@lezer/markdown",
    "@tauri-apps/api",
    "@tauri-apps/plugin-dialog",
  ]) {
    // pnpm resolves this symlink into its virtual store, including the nested node_modules.
    const dir = `node_modules/.pnpm/${name.replace("/", "+")}@1.0.0/node_modules/${name}`;
    const entry = name === "@tauri-apps/api" ? "./core" : ".";
    const exports = { [entry]: { import: "./dist/index.js" } };
    write(dir + "/package.json", JSON.stringify({ name, exports }));
    write(dir + "/dist/index.js", 'import "do-not-follow-third-party-code";');
    linkPackage(name, dir);
  }
  return { write, run, graph, root };
}

it("resolves workspace exports, type imports and Vue scripts without scanning built code", () => {
  const { write, graph } = createProject();
  write("packages/ui/src/Legal.vue", '<script setup lang="ts">import "@loreapp/host";</script>');
  write(
    "packages/host/src/legal.ts",
    'import "@tauri-apps/api/core"; import "@tauri-apps/plugin-dialog";',
  );
  write(
    "packages/editor-kernel/src/legal.ts",
    'import type { Contract } from "@loreapp/mod-api"; import "@codemirror/view"; import "@lezer/markdown";',
  );
  write("packages/mod-api/src/editor.ts", 'import type { EditorView } from "@codemirror/view";');
  write("packages/ui-renderer-vue/src/legal.ts", 'import "vue"; import "@loreapp/ui-slots";');
  write("mods/sample/tsdown.config.ts", 'import "@loreapp/mod-build";');
  write(
    "mods/sample/src/legal.ts",
    'import "@loreapp/mod-api"; import "vue"; import "@codemirror/state"; import "@codemirror/language";',
  );
  write("mods/sample/src/__tests__/legal.test.ts", 'import "vitest";');
  write("mods/sample/dist/index.js", 'import "missing-build-dependency";');
  write("apps/app/src-tauri/generated.js", 'import "missing-native-artifact";');
  write(
    "node_modules/vite/package.json",
    JSON.stringify({ name: "vite", exports: { "./client": { types: "./client.d.ts" } } }),
  );
  write("node_modules/vite/client.d.ts", "export type Client = string;");
  write("apps/app/src/env.d.ts", '/// <reference types="vite/client" />');
  const { modules, summary } = graph("apps", "packages", "mods");
  expect(summary.violations).toEqual([]);
  expect(summary.advisedExitCode).toBe(0);
  const dependencies = (source: string) => modules.find((m) => m.source === source)?.dependencies;
  expect(dependencies("apps/app/src/env.d.ts")).toContainEqual(
    expect.objectContaining({ resolved: "node_modules/vite/client.d.ts" }),
  );
  expect(dependencies("packages/ui/src/Legal.vue")).toContainEqual(
    expect.objectContaining({ resolved: "packages/host/src/public.ts", couldNotResolve: false }),
  );
  expect(dependencies("packages/editor-kernel/src/legal.ts")).toContainEqual(
    expect.objectContaining({
      resolved: expect.stringMatching(/\/node_modules\/@codemirror\/view\/dist\/index\.js$/),
      couldNotResolve: false,
    }),
  );
  expect(dependencies("packages/mod-api/src/editor.ts")).toContainEqual(
    expect.objectContaining({
      module: "@codemirror/view",
      dependencyTypes: expect.arrayContaining(["type-only"]),
    }),
  );
});

const violations = [
  ["packages/kernel", "@loreapp/host", "kernel-has-no-ui-or-host"],
  ["packages/kernel", "vue", "kernel-has-no-ui-or-host"],
  ["packages/kernel", "@loreapp/ui", "kernel-has-no-ui-or-host"],
  ["packages/kernel", "@loreapp/ui-renderer-vue", "kernel-has-no-ui-or-host"],
  ["packages/kernel", "@loreapp/editor-kernel", "kernel-has-no-ui-or-host"],
  ["packages/kernel", "@codemirror/view", "kernel-no-cm"],
  ["packages/editor-kernel", "vue", "editor-kernel-is-pure-ts"],
  ["packages/editor-kernel", "@loreapp/host", "editor-kernel-is-pure-ts"],
  ["packages/editor-kernel", "@loreapp/mod-api", "editor-kernel-mod-api-types-only"],
  ["packages/ui", "@tauri-apps/api/core", "host-owns-tauri-api"],
  ["apps/app", "@tauri-apps/plugin-dialog", "host-owns-tauri-api"],
  ["packages/ui", "@codemirror/view", "ui-uses-editor-through-kernel"],
  ["packages/ui", "@lezer/markdown", "ui-uses-editor-through-kernel"],
  ["apps/app", "@codemirror/state", "ui-uses-editor-through-kernel"],
  ["packages/ui-slots", "vue", "ui-slots-is-framework-free"],
  ["packages/ui-slots", "cordis", "ui-slots-is-framework-free"],
  ["packages/ui-renderer-vue", "@loreapp/kernel", "ui-renderer-vue-is-presentational"],
  ["packages/ui-renderer-vue", "@loreapp/host", "ui-renderer-vue-is-presentational"],
  ["packages/ui-renderer-vue", "@loreapp/editor-kernel", "ui-renderer-vue-is-presentational"],
  ["packages/mod-api", "@loreapp/host", "mod-api-is-thin"],
  ["packages/mod-api", "@codemirror/view", "mod-api-cm-types-only"],
  ["mods/sample", "@loreapp/host", "official-mods-use-mod-api"],
  ["mods/sample", "@loreapp/ui", "official-mods-use-mod-api"],
  ["mods/sample", "@loreapp/editor-kernel", "official-mods-use-mod-api"],
  ["mods/sample", "@loreapp/ui-renderer-vue", "official-mods-use-mod-api"],
  ["mods/sample", "vitest", "test-tools-only-in-tests"],
  ["mods/sample", "@loreapp/kernel", "official-mods-use-mod-api"],
  ["mods/sample", "@loreapp/ui-slots", "official-mods-use-mod-api"],
  ["mods/sample", "@loreapp/mod-build", "mod-build-only-in-build-config"],
  ["mods/sample", "cordis", "official-mods-use-mod-api"],
  ["mods/sample", "@codemirror/commands", "official-mods-use-mod-api"],
] as const;

function sourceFile(dir: string, target: string) {
  const ext = dir === "packages/ui" || dir === "apps/app" ? ".vue" : ".ts";
  return `${dir}/src/${target.replaceAll("/", "-")}${ext}`;
}

describe("architectural boundaries", () => {
  let report: ICruiseResult;

  beforeAll(() => {
    const { write, graph } = createProject();
    for (const [dir, target] of violations) {
      const file = sourceFile(dir, target);
      const source = `import "${target}";`;
      write(file, file.endsWith(".vue") ? `<script setup lang="ts">${source}</script>` : source);
    }
    report = graph("apps", "packages", "mods");
    expect(report.summary.advisedExitCode).toBeGreaterThan(0);
  });

  it.each(violations)("rejects %s → %s via %s", (dir, target, name) => {
    const file = report.modules.find((m) => m.source === sourceFile(dir, target));
    const edge = file?.dependencies.find((d) => d.module === target);
    expect(edge).toMatchObject({ couldNotResolve: false, rules: [{ name, severity: "error" }] });
  });
});

it("rejects forbidden type imports even when they emit no JavaScript", () => {
  const { write, run } = createProject();
  write("packages/kernel/src/types.ts", 'import type { EditorView } from "@codemirror/view";');
  write("packages/mod-api/src/editor.ts", 'import type { Command } from "@codemirror/commands";');
  const result = run(["packages"]);
  expect(result.status).toBeGreaterThan(0);
  expect(result.stdout).toContain("kernel-no-cm");
  expect(result.stdout).toContain("mod-api-is-thin");
  expect(result.stdout).not.toContain("no-unresolved");
});

it("fails lint on an unresolved import", () => {
  const { write, run } = createProject();
  write("missing.ts", 'import "@loreapp/missing";');
  const result = run(["missing.ts"]);
  expect(result.status).toBeGreaterThan(0);
  expect(result.stdout).toContain("no-unresolved");
  expect(result.stdout).toContain("@loreapp/missing");
});

it("fails explicitly if dependency-cruiser cannot load the Vue 3 compiler", () => {
  const { write, run, root } = createProject();
  // Hide the compiler in this child process only. Never change the installed packages.
  write(
    "hide-sfc.mjs",
    `
    import { registerHooks } from "node:module";
    registerHooks({ resolve(name, context, next) {
      if (name.startsWith("@vue/compiler-sfc")) throw new Error("missing");
      return next(name, context);
    }});
  `,
  );
  const preload = pathToFileURL(join(root, "hide-sfc.mjs"));
  const result = run(["packages"], { ...process.env, NODE_OPTIONS: "--import=" + preload.href });
  expect(result.status).toBeGreaterThan(0);
  expect(result.stderr).toContain("dependency-cruiser cannot load @vue/compiler-sfc");
});
