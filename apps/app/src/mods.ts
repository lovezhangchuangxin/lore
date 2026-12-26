import type { HostBridge } from "@loreapp/host";
import { resolveModManifest } from "@loreapp/mod-api";
import type { WorkbenchModSource } from "@loreapp/ui";

function scriptPath(entry: string): string {
  return entry.replace(/^\.\//, "");
}

/** Build Mod script sources from the host's installed Mod catalog (official + third-party). */
export async function loadHostModSources(
  host: HostBridge,
  warn: (message: string) => void,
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
