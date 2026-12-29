import { z } from "zod";

/**
 * Field-level contracts for Mods and modpacks. These schemas are the source of
 * truth; TypeScript types and JSON Schema are derived from them.
 */

export const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
export const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export const MODPACK_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

export const PlatformSchema = z.enum(["macos", "windows", "linux", "android", "ios"]);
export type Platform = z.infer<typeof PlatformSchema>;

export const ModPermissionSchema = z.enum([
  "ui:slots",
  "commands",
  "notifications",
  "documents",
  "editor",
  "search",
  "navigation",
  "vault",
  "settings",
  "storage",
  "network",
  "ai",
]);
export type ModPermission = z.infer<typeof ModPermissionSchema>;

export const LocalizedTextSchema = z
  .record(z.string().min(1), z.string().min(1))
  .refine((texts) => Object.keys(texts).length > 0, {
    message: "at least one locale is required",
  });
export type LocalizedText = z.infer<typeof LocalizedTextSchema>;

export const ModEnginesSchema = z.object({
  /** Semver range of Lore versions the Mod supports, e.g. "^0.1.0". */
  lore: z.string().min(1),
});

/** Fields stored under `package.json` → `lore.mod`. */
export const ModMetadataSchema = z.object({
  displayName: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  entry: z.string().min(1).default("./dist/index.js"),
  engines: ModEnginesSchema,
  platforms: z.array(PlatformSchema).min(1).optional(),
  permissions: z.array(ModPermissionSchema).default([]),
  /** Shared modules supplied by the host module table and kept external in builds. */
  external: z.array(z.string().min(1)).default([]),
});
export type ModMetadata = z.infer<typeof ModMetadataSchema>;

/** Resolved manifest used by the loader; combines package.json identity with `lore.mod`. */
export const ModManifestSchema = ModMetadataSchema.extend({
  name: z.string().regex(PACKAGE_NAME_PATTERN, "must be a valid npm package name"),
  version: z.string().regex(SEMVER_PATTERN, "must be a semver version"),
});
export type ModManifest = z.infer<typeof ModManifestSchema>;

export const ModPackageSchema = z.object({
  name: z.string().regex(PACKAGE_NAME_PATTERN, "must be a valid npm package name"),
  version: z.string().regex(SEMVER_PATTERN, "must be a semver version"),
  lore: z.object({
    mod: ModMetadataSchema,
  }),
});
export type ModPackage = z.infer<typeof ModPackageSchema>;

export const ModpackModSchema = z.object({
  name: z.string().regex(PACKAGE_NAME_PATTERN, "must be a valid npm package name"),
  version: z.string().regex(SEMVER_PATTERN, "must be a semver version"),
});

export const ModpackSchema = z.object({
  id: z.string().regex(MODPACK_ID_PATTERN, "must be a modpack id"),
  version: z.string().regex(SEMVER_PATTERN, "must be a semver version"),
  displayName: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  mods: z.array(ModpackModSchema).min(1),
});
export type Modpack = z.infer<typeof ModpackSchema>;

/** Parse a package.json-shaped object and merge it into a resolved Mod manifest. */
export function resolveModManifest(packageJson: unknown): ModManifest {
  const pkg = ModPackageSchema.parse(packageJson);
  return ModManifestSchema.parse({
    ...pkg.lore.mod,
    name: pkg.name,
    version: pkg.version,
  });
}

/** Generate JSON Schema objects from the Zod definitions. */
export function getJsonSchemas() {
  return {
    modMetadata: z.toJSONSchema(ModMetadataSchema),
    modManifest: z.toJSONSchema(ModManifestSchema),
    modpack: z.toJSONSchema(ModpackSchema),
  };
}
