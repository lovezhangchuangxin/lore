import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import type { Plugin } from "vite";

interface OfficialModPackage {
  readonly id: string;
  readonly version: string;
  readonly dir: string;
  readonly packageJson: unknown;
}

function resolveRepoRoot(): string {
  try {
    return resolve(fileURLToPath(new URL("../../..", import.meta.url)));
  } catch {
    return process.cwd();
  }
}

const repoRoot = resolveRepoRoot();

function readOfficialMods(): OfficialModPackage[] {
  const modsRoot = join(repoRoot, "mods");
  if (!existsSync(modsRoot)) {
    return [];
  }
  const found: OfficialModPackage[] = [];
  for (const entry of readdirSync(modsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dir = join(modsRoot, entry.name);
    const packagePath = join(dir, "package.json");
    if (!existsSync(packagePath)) {
      continue;
    }
    let packageJson: { name?: unknown; version?: unknown; lore?: { mod?: unknown } };
    try {
      packageJson = JSON.parse(readFileSync(packagePath, "utf8")) as typeof packageJson;
    } catch (error) {
      console.error(`[lore:mods] skipping invalid package.json in ${dir}`, error);
      continue;
    }
    if (
      typeof packageJson.name !== "string" ||
      typeof packageJson.version !== "string" ||
      packageJson.lore?.mod === undefined
    ) {
      continue;
    }
    found.push({
      id: packageJson.name,
      version: packageJson.version,
      dir,
      packageJson,
    });
  }
  return found;
}

function contentTypeFor(file: string): string {
  if (file.endsWith(".json") || file.endsWith(".map")) {
    return "application/json; charset=utf-8";
  }
  return "text/javascript; charset=utf-8";
}

function safeModPath(rest: string): string | null {
  const normalized = rest.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    normalized.split("/").some((part) => part === ".." || part === "")
  ) {
    return null;
  }
  return normalized;
}

export function resolveModRequest(
  mods: readonly OfficialModPackage[],
  rawUrl: string | undefined,
): { body: string | Buffer; contentType: string } | null {
  if (rawUrl === undefined) {
    return null;
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(rawUrl.split("?")[0] ?? "");
  } catch {
    return null;
  }
  if (pathname === "/mods/index.json") {
    const payload = mods.map((mod) => ({
      id: mod.id,
      version: mod.version,
      official: true,
      packageJson: mod.packageJson,
    }));
    return { body: JSON.stringify(payload), contentType: "application/json; charset=utf-8" };
  }
  if (!pathname.startsWith("/mods/")) {
    return null;
  }
  const mod = mods.find((entry) => pathname.startsWith(`/mods/${entry.id}/${entry.version}/`));
  if (!mod) {
    return null;
  }
  const rest = safeModPath(pathname.slice(`/mods/${mod.id}/${mod.version}/`.length));
  if (rest === null) {
    return null;
  }
  const file = resolve(mod.dir, rest);
  const modDir = resolve(mod.dir);
  if (!file.startsWith(modDir + sep) || !existsSync(file) || !statSync(file).isFile()) {
    return null;
  }
  try {
    if (!realpathSync(file).startsWith(realpathSync(modDir) + sep)) {
      return null;
    }
  } catch {
    return null;
  }
  return { body: readFileSync(file), contentType: contentTypeFor(file) };
}

/**
 * Dev-only Mod source endpoint used by browser e2e mocks (the Tauri shell reads
 * the same package layout through Rust IPC). Also watches each Mod's dist
 * directory and notifies pages to hot-reload the changed Mod.
 */
export function loreModsPlugin(): Plugin {
  let mods = readOfficialMods();
  return {
    name: "lore-mods-dev",
    configResolved() {
      mods = readOfficialMods();
    },
    configureServer(server) {
      mods = readOfficialMods();
      server.middlewares.use((req, res, next) => {
        mods = readOfficialMods();
        const resolved = resolveModRequest(mods, req.url);
        if (resolved === null) {
          next();
          return;
        }
        res.setHeader("Content-Type", resolved.contentType);
        res.setHeader("Cache-Control", "no-store");
        res.end(resolved.body);
      });

      for (const mod of mods) {
        const distDir = join(mod.dir, "dist");
        if (existsSync(distDir)) {
          server.watcher.add(distDir);
        }
      }
      const syncScript = resolve(repoRoot, "scripts/sync-mod-resources.mjs");
      const timers = new Map<string, ReturnType<typeof setTimeout>>();
      const notify = (file: string): void => {
        // Sourcemaps are written alongside entry scripts; reload once after the
        // rebuild settles instead of firing for every output file.
        if (file.endsWith(".map") || file.endsWith(".tmp") || file.includes(".tmp-")) {
          return;
        }
        mods = readOfficialMods();
        const changed = mods.find((mod) => {
          const distDir = join(mod.dir, "dist");
          return file.startsWith(distDir + sep);
        });
        if (!changed) return;
        const existing = timers.get(changed.id);
        if (existing !== undefined) {
          clearTimeout(existing);
        }
        timers.set(
          changed.id,
          setTimeout(() => {
            timers.delete(changed.id);
            try {
              execFileSync(process.execPath, [syncScript], { stdio: "ignore" });
            } catch (error) {
              console.error("[lore:mods] failed to sync Mod resources", error);
            }
            server.ws.send({
              type: "custom",
              event: "lore:mod-updated",
              data: { id: changed.id, version: changed.version },
            });
          }, 120),
        );
      };
      server.watcher.on("change", notify);
      server.watcher.on("add", notify);
    },
  };
}
