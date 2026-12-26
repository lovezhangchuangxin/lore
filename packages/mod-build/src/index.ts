import { readFileSync, lstatSync } from "node:fs";
import { resolve, dirname, relative, isAbsolute, sep } from "node:path";

import type { UserConfig } from "tsdown";

/** Shared modules supplied by the host module table (ADR-0008, ADR-0011). */
export const SHARED_MODULES = [
  "vue",
  "cordis",
  "@loreapp/mod-api",
  "@codemirror/state",
  "@codemirror/view",
  "@codemirror/language",
] as const;

/** Global registration facade used by Mod script artifacts (ADR-0011). */
export const MOD_LOADER_GLOBAL = "__LORE_MOD_LOADER__";

export interface ModBuildOptions {
  /** Entry file relative to the Mod package root. */
  readonly entry?: string;
  readonly outDir?: string;
  /** Extra externals beyond the shared module table (must be in the host module table). */
  readonly external?: readonly string[];
  /** Generate .d.ts files for Mod authors (off by default). */
  readonly dts?: boolean;
  /** Mod package directory used to read the package name for registration. */
  readonly packageDir?: string;
  /** Override the Mod id written into the registration script. */
  readonly id?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Match exact shared module names only; subpaths are not identity-compatible. */
function sharedModulePatterns(modules: readonly string[]): RegExp[] {
  return modules.map((name) => new RegExp(`^${escapeRegExp(name)}$`));
}

function readPackageId(packageDir: string): string {
  let raw: string;
  try {
    raw = readFileSync(resolve(packageDir, "package.json"), "utf8");
  } catch (error) {
    throw new Error(`mod-build: cannot read package.json in ${packageDir}`, { cause: error });
  }
  const parsed: unknown = JSON.parse(raw);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("name" in parsed) ||
    typeof parsed.name !== "string" ||
    parsed.name.length === 0
  ) {
    throw new Error(`mod-build: package.json in ${packageDir} declares no package name`);
  }
  return parsed.name;
}

/**
 * Unified build preset for official and third-party Mods (docs/architecture/mod-system.md §7):
 * the artifact is a classic registration script whose factory receives host shared modules via
 * `require`; only exact shared module names stay external (subpaths are rejected because the host
 * table keys are exact), component/fiber names are preserved, sourcemaps are emitted, and imports
 * outside the shared table fail the build.
 */
export function createModConfig(options: ModBuildOptions = {}): UserConfig {
  const allowedExternal = [...SHARED_MODULES, ...(options.external ?? [])];
  const allowedSet = new Set(allowedExternal);
  const id = options.id ?? readPackageId(options.packageDir ?? process.cwd());
  const banner = `globalThis.${MOD_LOADER_GLOBAL}.register({ id: ${JSON.stringify(id)}, factory: (require) => {\nvar module = { exports: {} };\nvar exports = module.exports;\n`;
  const footer = `\nreturn module.exports;\n} });`;
  return {
    entry: options.entry ?? "src/index.ts",
    outDir: options.outDir ?? "dist",
    format: ["cjs"],
    platform: "browser",
    // CJS output otherwise defaults to Node semantics; keep browser resolution.
    inputOptions: { platform: "browser" },
    target: ["chrome119", "safari17.4"],
    // Only the declared entry is distributed. Leave unrelated files untouched.
    clean: false,
    sourcemap: true,
    minify: false,
    dts: options.dts ?? false,
    deps: {
      neverBundle: sharedModulePatterns(allowedExternal),
      onlyImport: allowedExternal,
    },
    plugins: [
      {
        name: "lore-mod-shared-modules",
        // Watch mode can outlive a replaced dist directory. Check each emit.
        generateBundle(output, bundle) {
          const dir = resolve(output.dir ?? options.outDir ?? "dist");
          for (const name of Object.keys(bundle)) {
            const file = resolve(dir, name);
            const rel = relative(dir, file);
            if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
              throw new Error("mod-build: output escapes its directory: " + file);
            }
            // The configured output directory may itself sit under a link.
            // Check ancestors from the filesystem root before inspecting the file.
            const parents: string[] = [];
            for (let parent = dirname(file); dirname(parent) !== parent; parent = dirname(parent)) {
              parents.push(parent);
            }
            for (const parent of parents.toReversed()) {
              const meta = lstatSync(parent, { throwIfNoEntry: false });
              if (meta && !meta.isDirectory()) {
                throw new Error("mod-build: invalid output directory: " + parent);
              }
            }
            const stat = lstatSync(file, { throwIfNoEntry: false });
            if (stat && (!stat.isFile() || stat.nlink !== 1)) {
              throw new Error("mod-build: refusing to replace linked or non-file output: " + file);
            }
          }
        },
        resolveId(source: string) {
          if (allowedSet.has(source)) {
            return { id: source, external: true };
          }
          for (const name of allowedExternal) {
            if (source.startsWith(`${name}/`)) {
              this.error(
                `mod-build: "${source}" is a subpath of shared module "${name}"; the host module table only provides exact module names`,
              );
            }
          }
          return null;
        },
      },
    ],
    outputOptions: {
      keepNames: true,
      entryFileNames: "index.js",
      banner,
      footer,
    },
  };
}
