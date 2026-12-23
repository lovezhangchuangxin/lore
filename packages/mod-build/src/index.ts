import type { UserConfig } from "tsdown";

/** Shared modules supplied by the host import map (ADR-0008). */
export const SHARED_MODULES = [
  "vue",
  "cordis",
  "@loreapp/mod-api",
  "@codemirror/state",
  "@codemirror/view",
  "@codemirror/language",
] as const;

export interface ModBuildOptions {
  /** Entry file relative to the Mod package root. */
  readonly entry?: string;
  readonly outDir?: string;
  /** Extra externals beyond the shared module table (must be in the import map). */
  readonly external?: readonly string[];
  /** Generate .d.ts files for Mod authors (off by default). */
  readonly dts?: boolean;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Match a package and its subpaths (e.g. `vue` and `vue/jsx-runtime`). */
function packagePatterns(modules: readonly string[]): RegExp[] {
  return modules.map((name) => new RegExp(`^${escapeRegExp(name)}(/|$)`));
}

/**
 * Unified build preset for official and third-party Mods (docs/architecture/mod-system.md §7):
 * shared modules stay external, component/fiber names are preserved, sourcemaps are emitted,
 * and imports outside the shared import map fail the build.
 */
export function createModConfig(options: ModBuildOptions = {}): UserConfig {
  const allowedExternal = [...SHARED_MODULES, ...(options.external ?? [])];
  return {
    entry: options.entry ?? "src/index.ts",
    outDir: options.outDir ?? "dist",
    format: ["esm"],
    platform: "browser",
    target: ["chrome119", "safari17.4"],
    clean: true,
    sourcemap: true,
    minify: false,
    dts: options.dts ?? false,
    deps: {
      neverBundle: packagePatterns(allowedExternal),
      onlyImport: allowedExternal,
    },
    outputOptions: {
      keepNames: true,
    },
  };
}
