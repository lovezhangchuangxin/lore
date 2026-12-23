import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const modsRoot = join(repoRoot, "mods");
const targetRoot = join(repoRoot, "apps/app/src-tauri/bundled-mods");
let tempCounter = 0;

function collectFiles(root, current, out = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) {
      collectFiles(root, full, out);
    } else if (entry.isFile()) {
      out.push(relative(root, full).split(sep).join("/"));
    }
  }
  return out;
}

function writeIfChanged(target, bytes) {
  if (existsSync(target)) {
    try {
      if (statSync(target).isFile() && readFileSync(target).equals(bytes)) {
        return false;
      }
    } catch {
      // Replace unreadable or non-file targets below.
    }
  }
  const tmp = `${target}.tmp-${process.pid}-${tempCounter++}`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, target);
  return true;
}

function pruneUnexpected(dir, expected) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = relative(targetRoot, full).split(sep).join("/");
    if (entry.isDirectory()) {
      const prefix = `${rel}/`;
      const needed = [...expected].some((path) => path.startsWith(prefix));
      if (!needed) {
        rmSync(full, { recursive: true, force: true });
      } else {
        pruneUnexpected(full, expected);
      }
    } else if (!expected.has(rel)) {
      rmSync(full, { force: true });
    }
  }
}

const officialMods = [];
for (const entry of readdirSync(modsRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const modDir = join(modsRoot, entry.name);
  const packagePath = join(modDir, "package.json");
  if (!existsSync(packagePath)) continue;
  const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
  if (!pkg?.lore?.mod) continue;
  const distDir = join(modDir, "dist");
  if (!existsSync(join(distDir, "index.js"))) {
    throw new Error(
      `sync-mod-resources: ${relative(repoRoot, modDir)} has no built dist/index.js; build the Mod first`,
    );
  }
  const files = [
    ["package.json", packagePath],
    ...collectFiles(distDir, distDir).map((rel) => [`dist/${rel}`, join(distDir, rel)]),
  ];
  officialMods.push({ entryName: entry.name, files });
}

if (officialMods.length === 0) {
  throw new Error("sync-mod-resources: no built official Mods found under mods/");
}

mkdirSync(targetRoot, { recursive: true });
const expected = new Set([".gitkeep"]);
const keepPath = join(targetRoot, ".gitkeep");
if (!existsSync(keepPath)) {
  writeFileSync(keepPath, "");
}
for (const mod of officialMods) {
  for (const [rel, source] of mod.files) {
    const targetRel = `${mod.entryName}/${rel}`;
    expected.add(targetRel);
    const target = join(targetRoot, targetRel);
    mkdirSync(dirname(target), { recursive: true });
    writeIfChanged(target, readFileSync(source));
  }
}
pruneUnexpected(targetRoot, expected);

console.log(
  `sync-mod-resources: synced ${officialMods.length} official Mod(s) to ${relative(repoRoot, targetRoot)}`,
);
