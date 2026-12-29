import { describe, expect, it } from "vitest";

import {
  CUSTOM_FONTS_STORAGE_KEY,
  customFontFamily,
  customFontFamilyName,
  customFontLabel,
  readCustomFonts,
  writeCustomFonts,
} from "../custom-fonts";

function memoryStorage(initial: string | null = null) {
  let value = initial;
  return {
    getItem: (key: string) => (key === CUSTOM_FONTS_STORAGE_KEY ? value : null),
    setItem: (key: string, next: string) => {
      if (key === CUSTOM_FONTS_STORAGE_KEY) value = next;
    },
    peek: () => value,
  };
}

describe("custom font list", () => {
  it("derives the CSS family and the list label from what the host stored", () => {
    const id = "6dc1b7f2-1c3e-4c8a-9a51-0f2d6b4e7a10";
    expect(customFontFamilyName(id)).toBe("LoreUser-" + id);
    expect(customFontFamily(id)).toBe('"LoreUser-' + id + '"');
    expect(customFontLabel({ id, fileName: "思源宋体-Regular.otf" })).toBe("思源宋体-Regular");
    expect(customFontLabel({ id, fileName: "字体-1a2b3c4d" })).toBe("字体-1a2b3c4d");
    expect(customFontLabel({ id, fileName: ".woff2" })).toBe(".woff2");
  });

  it("reads and writes the device list, keeping only what identifies a font", () => {
    const storage = memoryStorage();
    expect(readCustomFonts(storage)).toEqual([]);

    const fonts = [{ id: "a-1", fileName: "楷.ttf", state: "ready", problem: null }];
    expect(writeCustomFonts(fonts, storage)).toBeNull();
    expect(JSON.parse(storage.peek() ?? "")).toEqual([{ id: "a-1", fileName: "楷.ttf" }]);
    expect(readCustomFonts(storage)).toEqual([{ id: "a-1", fileName: "楷.ttf" }]);
  });

  it("never treats unrecognized data as an empty writable list", () => {
    const next = [{ id: "a-1", fileName: "楷.ttf" }];
    for (const raw of [
      "{not json",
      "null",
      "{}",
      "[1]",
      '[{"id":"a"}]',
      '[{"id":"a","fileName":""}]',
      '[{"id":"../x","fileName":"a.ttf"}]',
      '[{"id":"a b","fileName":"a.ttf"}]',
      '[{"id":"a","fileName":"a.ttf"},{"id":"a","fileName":"b.ttf"}]',
    ]) {
      const corrupt = memoryStorage(raw);
      expect(readCustomFonts(corrupt), raw).toBe("invalid");
      expect(writeCustomFonts(next, corrupt), raw).toBe("invalid");
      expect(corrupt.peek()).toBe(raw);
    }
  });

  it("reports storage it cannot reach", () => {
    const denied = {
      getItem: () => {
        throw Error("denied");
      },
      setItem: () => {
        throw Error("denied");
      },
    };
    expect(readCustomFonts(denied)).toBe("unavailable");
    expect(writeCustomFonts([], denied)).toBe("unavailable");
    expect(writeCustomFonts([], { ...denied, getItem: () => null })).toBe("unavailable");
  });
});
