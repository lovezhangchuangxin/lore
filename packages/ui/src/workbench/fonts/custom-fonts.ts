/**
 * Fonts the user imported on this device. The list is a device preference like
 * the typography it belongs to; the bytes live in the app data directory,
 * named by `id`.
 */

export const CUSTOM_FONTS_STORAGE_KEY = "lore.editor.fonts.v1";

export interface CustomFont {
  readonly id: string;
  /** Name the user picked, as the host reported it. */
  readonly fileName: string;
}

/** Why the list could not be used or saved. Same vocabulary as `TypographyIssue`. */
export type CustomFontsIssue = "invalid" | "unavailable";

type CustomFontsStorage = Pick<Storage, "getItem" | "setItem">;

const FAMILY_PREFIX = "LoreUser-";
/** Host ids are UUIDs; anything else could not name a stored file. */
const ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

export function isCustomFontId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

/** The family a font's bytes are registered under. One per id, so two fonts never collide. */
export function customFontFamilyName(id: string): string {
  return FAMILY_PREFIX + id;
}

/** The same family as it appears in a CSS font stack. */
export function customFontFamily(id: string): string {
  return JSON.stringify(customFontFamilyName(id));
}

/** The font's name in lists: the picked file's name without its extension. */
export function customFontLabel(font: CustomFont): string {
  return font.fileName.replace(/\.[A-Za-z0-9]{1,5}$/, "") || font.fileName;
}

function parseList(raw: unknown): CustomFont[] | null {
  if (!Array.isArray(raw)) return null;
  const fonts: CustomFont[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") return null;
    const { id, fileName } = item as Record<string, unknown>;
    if (!isCustomFontId(id) || typeof fileName !== "string" || !fileName) return null;
    if (fonts.some((font) => font.id === id)) return null;
    fonts.push({ id, fileName });
  }
  return fonts;
}

/** The key identifies the v1 format. Unrecognized data is reported, never
 * treated as an empty writable list. */
export function readCustomFonts(storage?: CustomFontsStorage): CustomFont[] | CustomFontsIssue {
  let raw: string | null;
  try {
    raw = (storage ?? window.localStorage).getItem(CUSTOM_FONTS_STORAGE_KEY);
  } catch {
    return "unavailable";
  }
  if (raw === null) return [];
  try {
    const fonts = parseList(JSON.parse(raw));
    return fonts === null ? "invalid" : fonts;
  } catch {
    return "invalid";
  }
}

/** Recheck before writing, even if the list was valid at startup. Only what
 * identifies a font is written; the runtime state of an entry stays out. */
export function writeCustomFonts(
  fonts: readonly CustomFont[],
  storage?: CustomFontsStorage,
): CustomFontsIssue | null {
  const current = readCustomFonts(storage);
  if (typeof current === "string") return current;
  try {
    (storage ?? window.localStorage).setItem(
      CUSTOM_FONTS_STORAGE_KEY,
      JSON.stringify(fonts.map(({ id, fileName }) => ({ id, fileName }))),
    );
    return null;
  } catch {
    return "unavailable";
  }
}
