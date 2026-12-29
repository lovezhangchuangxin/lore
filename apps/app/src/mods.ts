import type { HostBridge } from "@loreapp/host";
import { resolveModManifest, type Platform } from "@loreapp/mod-api";
import { detectPlatform, type WorkbenchModSource } from "@loreapp/ui";

function scriptPath(entry: string): string {
  return entry.replace(/^\.\//, "");
}

/**
 * Build Mod script sources from the host's installed Mod catalog (official + third-party).
 * A Mod that names `platforms` loads only on those.
 */
export async function loadHostModSources(
  host: HostBridge,
  warn: (message: string) => void,
  platform: Platform = detectPlatform(),
): Promise<WorkbenchModSource[]> {
  const { entries, warnings } = await host.listMods();
  if (warnings.length) {
    console.warn("[lore] Mod catalog", warnings);
    warn(warnings.join("\n"));
  }
  const sources: WorkbenchModSource[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    try {
      const manifest = resolveModManifest(entry.packageJson);
      if (manifest.name !== entry.id || manifest.version !== entry.version) {
        throw new Error("Mod 清单与目录不符");
      }
      // Not an error: the Mod said where it runs. An older version may still fit:
      // the host lists releases newest first, and this one is left unseen so
      // that the next one is considered.
      if (manifest.platforms && !manifest.platforms.includes(platform)) {
        console.info(`[lore] ${entry.id}@${entry.version} does not run on ${platform}`);
        continue;
      }
      seen.add(entry.id);
      const entryPath = scriptPath(manifest.entry);
      sources.push({
        id: entry.id,
        official: entry.official,
        manifest,
        source: {
          read: () => host.readModFile(entry.id, entry.version, entryPath, entry.official),
        },
      });
    } catch (error) {
      warn("已跳过清单无效的 Mod：" + entry.id + "@" + entry.version);
      console.error(`[lore] skipping invalid Mod ${entry.id}@${entry.version}`, error);
    }
  }
  return sources;
}
