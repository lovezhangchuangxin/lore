import type { HostBridge } from "@loreapp/host";
import { resolveModManifest } from "@loreapp/mod-api";
import type { WorkbenchModSource } from "@loreapp/ui";

function appDataEntryPath(entry: string): string {
  return entry.replace(/^\.\//, "");
}

/** Build Mod script sources from the host's installed Mod catalog (official + third-party). */
export async function loadHostModSources(host: HostBridge): Promise<WorkbenchModSource[]> {
  const entries = await host.listMods();
  const sources: WorkbenchModSource[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    try {
      const manifest = resolveModManifest(entry.packageJson);
      if (seen.has(entry.id)) {
        console.warn(`[lore] skipping duplicate Mod ${entry.id}@${entry.version}`);
        continue;
      }
      seen.add(entry.id);
      const entryPath = appDataEntryPath(manifest.entry);
      sources.push({
        id: entry.id,
        official: entry.official,
        manifest,
        source: {
          read: () => host.readModFile(entry.id, entry.version, entryPath),
        },
      });
    } catch (error) {
      console.error(`[lore] skipping invalid Mod ${entry.id}@${entry.version}`, error);
    }
  }
  return sources;
}
