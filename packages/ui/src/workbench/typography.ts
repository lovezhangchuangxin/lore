import { isCustomFontId } from "./fonts/custom-fonts";

export const TYPOGRAPHY_STORAGE_KEY = "lore.editor.typography.v1";

export type TypographyFont = "wenkai" | "serif" | "sans" | "kai";

/** A font the user imported on this device, identified by its stored copy. */
export interface CustomFontSelection {
  readonly kind: "custom";
  readonly id: string;
}

export type FontSelection = TypographyFont | CustomFontSelection;

export interface ChapterTypography {
  readonly fontFamily: FontSelection;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly letterSpacing: number;
  readonly paragraphSpacing: number;
  readonly firstLineIndent: number;
  readonly contentWidth: number;
  readonly horizontalPadding: number;
  readonly topPadding: number;
  readonly bottomPadding: number;
  readonly titleScale: number;
  readonly titleAlign: "left" | "center";
  readonly titleSpacing: number;
  readonly gridEnabled: boolean;
  readonly gridStyle: "dashed" | "solid";
  /** `null` follows the active theme's text colour. */
  readonly gridColor: string | null;
  readonly gridOpacity: number;
}

export const CHAPTER_TYPOGRAPHY_DEFAULTS: ChapterTypography = {
  fontFamily: "wenkai",
  fontSize: 18,
  lineHeight: 1.55,
  letterSpacing: 0.2,
  paragraphSpacing: 1.1,
  firstLineIndent: 2,
  contentWidth: 800,
  horizontalPadding: 52,
  topPadding: 42,
  bottomPadding: 160,
  titleScale: 1.35,
  titleAlign: "left",
  titleSpacing: 1.4,
  gridEnabled: true,
  gridStyle: "dashed",
  gridColor: null,
  gridOpacity: 0.55,
};

const FONT_STACKS: Record<TypographyFont, string> = {
  wenkai: '"LXGW WenKai", "Kaiti SC", "STKaiti", "BiauKaiTC", Kai, "Songti SC", serif',
  serif: '"Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", Georgia, serif',
  sans: '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif',
  kai: '"Kaiti SC", "STKaiti", "BiauKaiTC", Kai, "LXGW WenKai", serif',
};

const FONTS: readonly TypographyFont[] = ["wenkai", "serif", "sans", "kai"];

export function isCustomFont(selection: FontSelection): selection is CustomFontSelection {
  return typeof selection === "object";
}

/** Two selections name the same font when they are the same preset or the same imported copy. */
export function sameFont(a: FontSelection, b: FontSelection): boolean {
  return isCustomFont(a) || isCustomFont(b)
    ? isCustomFont(a) && isCustomFont(b) && a.id === b.id
    : a === b;
}

function normalizeFontSelection(value: unknown): FontSelection {
  const fallback = CHAPTER_TYPOGRAPHY_DEFAULTS.fontFamily;
  if (typeof value === "string")
    return FONTS.includes(value as TypographyFont) ? (value as TypographyFont) : fallback;
  if (typeof value !== "object" || value === null) return fallback;
  const { kind, id } = value as Record<string, unknown>;
  return kind === "custom" && isCustomFontId(id) ? { kind: "custom", id } : fallback;
}

export interface NumericLimit {
  readonly min: number;
  readonly max: number;
  /** Slider step; stored values are snapped to it so controls never drift. */
  readonly step?: number;
}

/** Single source of truth for validation and the panel's range inputs. */
export const CHAPTER_TYPOGRAPHY_LIMITS = {
  fontSize: { min: 12, max: 32, step: 1 },
  lineHeight: { min: 1.4, max: 2.4, step: 0.05 },
  letterSpacing: { min: 0, max: 5, step: 0.1 },
  paragraphSpacing: { min: 0, max: 2, step: 0.1 },
  firstLineIndent: { min: 0, max: 4 },
  contentWidth: { min: 480, max: 1200, step: 20 },
  horizontalPadding: { min: 0, max: 160, step: 2 },
  topPadding: { min: 0, max: 160, step: 2 },
  bottomPadding: { min: 40, max: 360, step: 20 },
  titleScale: { min: 1.1, max: 2, step: 0.05 },
  titleSpacing: { min: 0, max: 4, step: 0.1 },
  gridOpacity: { min: 0.1, max: 1, step: 0.05 },
} as const satisfies Record<string, NumericLimit>;

function clamp(value: unknown, fallback: number, limit: NumericLimit): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  let next = Math.min(limit.max, Math.max(limit.min, value));
  if (limit.step !== undefined) {
    const step = limit.step;
    const decimals = (String(step).split(".")[1] ?? "").length;
    next = Number((limit.min + Math.round((next - limit.min) / step) * step).toFixed(decimals));
  }
  return next;
}

function optionalColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed) ? trimmed : null;
}

/** Validate stored or edited values; every invalid field falls back to its default. */
export function normalizeChapterTypography(raw: unknown): ChapterTypography {
  const defaults = CHAPTER_TYPOGRAPHY_DEFAULTS;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ...defaults };
  }
  const value = raw as Record<string, unknown>;
  const fontFamily = normalizeFontSelection(value.fontFamily);
  return {
    fontFamily,
    fontSize: clamp(value.fontSize, defaults.fontSize, CHAPTER_TYPOGRAPHY_LIMITS.fontSize),
    lineHeight: clamp(value.lineHeight, defaults.lineHeight, CHAPTER_TYPOGRAPHY_LIMITS.lineHeight),
    letterSpacing: clamp(
      value.letterSpacing,
      defaults.letterSpacing,
      CHAPTER_TYPOGRAPHY_LIMITS.letterSpacing,
    ),
    paragraphSpacing: clamp(
      value.paragraphSpacing,
      defaults.paragraphSpacing,
      CHAPTER_TYPOGRAPHY_LIMITS.paragraphSpacing,
    ),
    firstLineIndent: clamp(
      value.firstLineIndent,
      defaults.firstLineIndent,
      CHAPTER_TYPOGRAPHY_LIMITS.firstLineIndent,
    ),
    contentWidth: clamp(
      value.contentWidth,
      defaults.contentWidth,
      CHAPTER_TYPOGRAPHY_LIMITS.contentWidth,
    ),
    horizontalPadding: clamp(
      value.horizontalPadding,
      defaults.horizontalPadding,
      CHAPTER_TYPOGRAPHY_LIMITS.horizontalPadding,
    ),
    topPadding: clamp(value.topPadding, defaults.topPadding, CHAPTER_TYPOGRAPHY_LIMITS.topPadding),
    bottomPadding: clamp(
      value.bottomPadding,
      defaults.bottomPadding,
      CHAPTER_TYPOGRAPHY_LIMITS.bottomPadding,
    ),
    titleScale: clamp(value.titleScale, defaults.titleScale, CHAPTER_TYPOGRAPHY_LIMITS.titleScale),
    titleAlign:
      value.titleAlign === "center"
        ? "center"
        : value.titleAlign === "left"
          ? "left"
          : defaults.titleAlign,
    titleSpacing: clamp(
      value.titleSpacing,
      defaults.titleSpacing,
      CHAPTER_TYPOGRAPHY_LIMITS.titleSpacing,
    ),
    gridEnabled: typeof value.gridEnabled === "boolean" ? value.gridEnabled : defaults.gridEnabled,
    gridStyle:
      value.gridStyle === "solid"
        ? "solid"
        : value.gridStyle === "dashed"
          ? "dashed"
          : defaults.gridStyle,
    gridColor: optionalColor(value.gridColor),
    gridOpacity: clamp(
      value.gridOpacity,
      defaults.gridOpacity,
      CHAPTER_TYPOGRAPHY_LIMITS.gridOpacity,
    ),
  };
}

type TypographyStorage = Pick<Storage, "getItem" | "setItem">;

export type TypographyIssue = "invalid" | "unavailable";

/** The key identifies the v1 format. Accept partial settings but never treat
 * unrecognized data as an empty writable preference. */
export function readChapterTypography(
  storage?: TypographyStorage,
): ChapterTypography | TypographyIssue {
  let raw: string | null;
  try {
    raw = (storage ?? window.localStorage).getItem(TYPOGRAPHY_STORAGE_KEY);
  } catch {
    return "unavailable";
  }
  if (raw === null) return { ...CHAPTER_TYPOGRAPHY_DEFAULTS };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "invalid";
    const normalized = normalizeChapterTypography(parsed);
    const entries = Object.entries(parsed);
    if (
      !entries.length ||
      !entries.every(
        ([key, value]) =>
          Object.hasOwn(normalized, key) &&
          (key === "fontFamily"
            ? sameFont(normalized.fontFamily, value as FontSelection)
            : normalized[key as keyof ChapterTypography] === value),
      )
    )
      return "invalid";
    return normalized;
  } catch {
    return "invalid";
  }
}

/** Recheck before writing, even if the preference was valid at startup. */
export function writeChapterTypography(
  value: ChapterTypography,
  storage?: TypographyStorage,
): TypographyIssue | null {
  const current = readChapterTypography(storage);
  if (typeof current === "string") return current;
  try {
    (storage ?? window.localStorage).setItem(TYPOGRAPHY_STORAGE_KEY, JSON.stringify(value));
    return null;
  } catch {
    return "unavailable";
  }
}

export function typographyFontStack(font: TypographyFont): string {
  return FONT_STACKS[font];
}

/** The stack for any selection. A custom font that is not registered yet uses
 * the wenkai preset, so the text shows at once and takes the new face once
 * its bytes arrive. Either way the wenkai stack catches what the font lacks. */
export function fontSelectionStack(
  selection: FontSelection,
  customFamily: (id: string) => string | null = () => null,
): string {
  if (!isCustomFont(selection)) return FONT_STACKS[selection];
  const family = customFamily(selection.id);
  return family === null ? FONT_STACKS.wenkai : `${family}, ${FONT_STACKS.wenkai}`;
}

/** CSS variables consumed by the chapter editor, reader and typography sample. */
export function typographyCssVars(
  value: ChapterTypography,
  customFamily?: (id: string) => string | null,
): Record<string, string> {
  const gridMask =
    value.gridStyle === "solid"
      ? "linear-gradient(#000, #000)"
      : "repeating-linear-gradient(to right, #000 0 4px, transparent 4px 8px)";
  return {
    "--lore-editor-font": fontSelectionStack(value.fontFamily, customFamily),
    "--lore-editor-font-size": `${value.fontSize}px`,
    "--lore-editor-line-height": String(value.lineHeight),
    "--lore-editor-letter-spacing": `${value.letterSpacing}px`,
    "--lore-editor-paragraph-spacing": `${value.paragraphSpacing}em`,
    "--lore-editor-indent": `${value.firstLineIndent}em`,
    "--lore-editor-content-width": `${value.contentWidth}px`,
    "--lore-editor-padding-inline": `${value.horizontalPadding}px`,
    "--lore-editor-padding": `${value.topPadding}px ${value.horizontalPadding}px ${value.bottomPadding}px`,
    "--lore-editor-title-scale": String(value.titleScale),
    "--lore-editor-title-align": value.titleAlign,
    "--lore-editor-title-spacing": `${value.titleSpacing}em`,
    "--lore-editor-grid-color":
      value.gridColor ?? "color-mix(in srgb, var(--lore-on-surface) 28%, transparent)",
    "--lore-editor-grid-opacity": value.gridEnabled ? String(value.gridOpacity) : "0",
    "--lore-editor-grid-mask": gridMask,
  };
}
