import { describe, expect, it } from "vitest";

import {
  CHAPTER_TYPOGRAPHY_DEFAULTS,
  TYPOGRAPHY_STORAGE_KEY,
  normalizeChapterTypography,
  readChapterTypography,
  typographyCssVars,
  writeChapterTypography,
} from "../typography";

function memoryStorage(initial: string | null = null) {
  let value = initial;
  return {
    getItem: (key: string) => (key === TYPOGRAPHY_STORAGE_KEY ? value : null),
    setItem: (key: string, next: string) => {
      if (key === TYPOGRAPHY_STORAGE_KEY) value = next;
    },
    peek: () => value,
  };
}

describe("chapter typography preferences", () => {
  it("falls back field by field and clamps out-of-range values", () => {
    const value = normalizeChapterTypography({
      fontFamily: "unknown",
      fontSize: 120,
      lineHeight: 0.5,
      paragraphSpacing: 1.6,
      titleAlign: "center",
      gridStyle: "solid",
      gridColor: "#abcdef",
      gridOpacity: 2,
      gridEnabled: false,
    });
    expect(value.fontFamily).toBe(CHAPTER_TYPOGRAPHY_DEFAULTS.fontFamily);
    expect(value.fontSize).toBe(32);
    expect(value.lineHeight).toBe(1.4);
    expect(value.paragraphSpacing).toBe(1.6);
    expect(value.titleAlign).toBe("center");
    expect(value.gridStyle).toBe("solid");
    expect(value.gridColor).toBe("#abcdef");
    expect(value.gridOpacity).toBe(1);
    expect(value.gridEnabled).toBe(false);
  });

  it("reads and writes the device preference and survives corrupt data", () => {
    const storage = memoryStorage();
    expect(readChapterTypography(storage)).toEqual(CHAPTER_TYPOGRAPHY_DEFAULTS);

    const next = { ...CHAPTER_TYPOGRAPHY_DEFAULTS, fontSize: 22, contentWidth: 720 };
    expect(writeChapterTypography(next, storage)).toBeNull();
    expect(readChapterTypography(storage)).toEqual(next);

    for (const raw of [
      "{not json",
      "null",
      "[]",
      "{}",
      '{"fontSize":"21"}',
      '{"fontSize":20,"version":2}',
      '{"gridColor":"bad"}',
    ]) {
      const corrupt = memoryStorage(raw);
      expect(readChapterTypography(corrupt)).toBe("invalid");
      expect(writeChapterTypography(next, corrupt)).toBe("invalid");
      expect(corrupt.peek()).toBe(raw);
    }
    const blocked = {
      getItem: () => {
        throw Error("denied");
      },
      setItem: () => {
        throw Error("denied");
      },
    };
    expect(writeChapterTypography(next, blocked)).toBe("unavailable");
    expect(writeChapterTypography(next, { ...blocked, getItem: () => null })).toBe("unavailable");
  });

  it("rejects malformed hex colours and snaps stored values to the panel steps", () => {
    for (const gridColor of ["#12345", "#1234", "#gggggg", "red"]) {
      expect(
        normalizeChapterTypography({ ...CHAPTER_TYPOGRAPHY_DEFAULTS, gridColor }).gridColor,
      ).toBeNull();
    }
    for (const gridColor of ["#abc", "#abcdef", "#abcdef12"]) {
      expect(
        normalizeChapterTypography({ ...CHAPTER_TYPOGRAPHY_DEFAULTS, gridColor }).gridColor,
      ).toBe(gridColor);
    }

    const snapped = normalizeChapterTypography({
      ...CHAPTER_TYPOGRAPHY_DEFAULTS,
      fontSize: 18.5,
      horizontalPadding: 159,
      bottomPadding: 150,
      lineHeight: 1.57,
    });
    expect(snapped.fontSize).toBe(19);
    expect(snapped.horizontalPadding).toBe(160);
    expect(snapped.bottomPadding).toBe(160);
    expect(snapped.lineHeight).toBe(1.55);
  });

  it("emits CSS variables for paragraph spacing, title alignment and grid style", () => {
    const vars = typographyCssVars({
      ...CHAPTER_TYPOGRAPHY_DEFAULTS,
      fontSize: 20,
      lineHeight: 1.8,
      paragraphSpacing: 1.4,
      firstLineIndent: 0,
      titleAlign: "center",
      gridStyle: "solid",
      gridOpacity: 0.4,
    });
    expect(vars["--lore-editor-font-size"]).toBe("20px");
    expect(vars["--lore-editor-line-height"]).toBe("1.8");
    expect(vars["--lore-editor-paragraph-spacing"]).toBe("1.4em");
    expect(vars["--lore-editor-indent"]).toBe("0em");
    expect(vars["--lore-editor-title-align"]).toBe("center");
    expect(vars["--lore-editor-grid-opacity"]).toBe("0.4");
    expect(vars["--lore-editor-grid-mask"]).toBe("linear-gradient(#000, #000)");

    const hidden = typographyCssVars({ ...CHAPTER_TYPOGRAPHY_DEFAULTS, gridEnabled: false });
    expect(hidden["--lore-editor-grid-opacity"]).toBe("0");
  });
});
