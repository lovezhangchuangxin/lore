export const TYPOGRAPHY_STORAGE_KEY = "lore.editor.typography.v1";

export type TypographyFont = "wenkai" | "serif" | "sans" | "kai";

export interface ChapterTypography {
  readonly fontFamily: TypographyFont;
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

interface NumericLimit {
  readonly min: number;
  readonly max: number;
}

const LIMITS = {
  fontSize: { min: 12, max: 32 },
  lineHeight: { min: 1.4, max: 2.4 },
  letterSpacing: { min: 0, max: 5 },
  paragraphSpacing: { min: 0, max: 2 },
  firstLineIndent: { min: 0, max: 4 },
  contentWidth: { min: 480, max: 1200 },
  horizontalPadding: { min: 0, max: 160 },
  topPadding: { min: 0, max: 160 },
  bottomPadding: { min: 40, max: 360 },
  titleScale: { min: 1.1, max: 2 },
  titleSpacing: { min: 0, max: 4 },
  gridOpacity: { min: 0.1, max: 1 },
} as const satisfies Record<string, NumericLimit>;

function clamp(value: unknown, fallback: number, limit: NumericLimit): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(limit.max, Math.max(limit.min, value));
}

function optionalColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^#[0-9a-f]{3}(?:[0-9a-f]{3})?(?:[0-9a-f]{2})?$/i.test(trimmed) ? trimmed : null;
}

/** Validate stored or edited values; every invalid field falls back to its default. */
export function normalizeChapterTypography(raw: unknown): ChapterTypography {
  const defaults = CHAPTER_TYPOGRAPHY_DEFAULTS;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ...defaults };
  }
  const value = raw as Record<string, unknown>;
  const fontFamily = FONTS.includes(value.fontFamily as TypographyFont)
    ? (value.fontFamily as TypographyFont)
    : defaults.fontFamily;
  return {
    fontFamily,
    fontSize: clamp(value.fontSize, defaults.fontSize, LIMITS.fontSize),
    lineHeight: clamp(value.lineHeight, defaults.lineHeight, LIMITS.lineHeight),
    letterSpacing: clamp(value.letterSpacing, defaults.letterSpacing, LIMITS.letterSpacing),
    paragraphSpacing: clamp(
      value.paragraphSpacing,
      defaults.paragraphSpacing,
      LIMITS.paragraphSpacing,
    ),
    firstLineIndent: clamp(value.firstLineIndent, defaults.firstLineIndent, LIMITS.firstLineIndent),
    contentWidth: clamp(value.contentWidth, defaults.contentWidth, LIMITS.contentWidth),
    horizontalPadding: clamp(
      value.horizontalPadding,
      defaults.horizontalPadding,
      LIMITS.horizontalPadding,
    ),
    topPadding: clamp(value.topPadding, defaults.topPadding, LIMITS.topPadding),
    bottomPadding: clamp(value.bottomPadding, defaults.bottomPadding, LIMITS.bottomPadding),
    titleScale: clamp(value.titleScale, defaults.titleScale, LIMITS.titleScale),
    titleAlign:
      value.titleAlign === "center"
        ? "center"
        : value.titleAlign === "left"
          ? "left"
          : defaults.titleAlign,
    titleSpacing: clamp(value.titleSpacing, defaults.titleSpacing, LIMITS.titleSpacing),
    gridEnabled: typeof value.gridEnabled === "boolean" ? value.gridEnabled : defaults.gridEnabled,
    gridStyle:
      value.gridStyle === "solid"
        ? "solid"
        : value.gridStyle === "dashed"
          ? "dashed"
          : defaults.gridStyle,
    gridColor: optionalColor(value.gridColor),
    gridOpacity: clamp(value.gridOpacity, defaults.gridOpacity, LIMITS.gridOpacity),
  };
}

type TypographyStorage = Pick<Storage, "getItem" | "setItem">;

export function readChapterTypography(storage: TypographyStorage): ChapterTypography {
  try {
    const raw = storage.getItem(TYPOGRAPHY_STORAGE_KEY);
    if (raw === null) return { ...CHAPTER_TYPOGRAPHY_DEFAULTS };
    return normalizeChapterTypography(JSON.parse(raw) as unknown);
  } catch {
    return { ...CHAPTER_TYPOGRAPHY_DEFAULTS };
  }
}

/** Best-effort write: typography stays usable when storage is blocked or full. */
export function writeChapterTypography(storage: TypographyStorage, value: ChapterTypography): void {
  try {
    storage.setItem(TYPOGRAPHY_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Device-level preference; the in-memory value still applies.
  }
}

export function typographyFontStack(font: TypographyFont): string {
  return FONT_STACKS[font];
}

/** CSS variables consumed by the chapter writing view and mobile reading mode. */
export function typographyCssVars(value: ChapterTypography): Record<string, string> {
  const lineHeightPx = value.fontSize * value.lineHeight;
  const gridMask =
    value.gridStyle === "solid"
      ? "linear-gradient(#000, #000)"
      : "repeating-linear-gradient(to right, #000 0 4px, transparent 4px 8px)";
  return {
    "--lore-editor-font": typographyFontStack(value.fontFamily),
    "--lore-editor-font-size": `${value.fontSize}px`,
    "--lore-editor-line-height": String(value.lineHeight),
    "--lore-editor-line-height-px": `${lineHeightPx}px`,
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
