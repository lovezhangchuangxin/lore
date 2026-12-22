#!/usr/bin/env node
// Enforce docs/architecture/monorepo.md: crates under crates/* must not depend
// on Tauri. Only apps/app/src-tauri (the thin shell) may depend on it.
import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const metadata = JSON.parse(
  execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], {
    cwd: root,
    encoding: "utf8",
  }),
);

const forbidden = (name) => name === "tauri" || name.startsWith("tauri-");

let failed = false;
for (const pkg of metadata.packages) {
  const manifest = path.resolve(pkg.manifest_path);
  const relManifest = path.relative(root, manifest);
  const isCoreCrate = relManifest.startsWith(`crates${path.sep}`);
  if (!isCoreCrate) {
    continue;
  }
  for (const dep of pkg.dependencies) {
    if (forbidden(dep.name)) {
      console.error(
        `[check-rust-deps] ${pkg.name} must not depend on ${dep.name} (${relManifest})`,
      );
      failed = true;
    }
  }
}

if (failed) {
  process.exit(1);
}
console.log("[check-rust-deps] crates/* do not depend on Tauri.");
