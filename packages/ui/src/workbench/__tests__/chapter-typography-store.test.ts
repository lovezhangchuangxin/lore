import { beforeEach, describe, expect, it, vi } from "vitest";

const applyTypography = vi.hoisted(() => vi.fn());

vi.mock("../../runtime", () => ({
  getWorkbenchRuntime: () => ({ editorCore: { applyTypography } }),
}));

import { CHAPTER_TYPOGRAPHY_DEFAULTS, TYPOGRAPHY_STORAGE_KEY } from "../typography";
import { resetChapterTypographyStore, useChapterTypography } from "../useChapterTypography";

describe("chapter typography store", () => {
  beforeEach(() => {
    localStorage.clear();
    resetChapterTypographyStore();
    applyTypography.mockClear();
  });

  it("applies the stored preference, persists changes and ignores no-op updates", () => {
    localStorage.setItem(
      TYPOGRAPHY_STORAGE_KEY,
      JSON.stringify({ ...CHAPTER_TYPOGRAPHY_DEFAULTS, fontSize: 22 }),
    );

    const store = useChapterTypography();
    expect(store.typography.value.fontSize).toBe(22);
    expect(applyTypography).toHaveBeenCalledWith(
      expect.objectContaining({ "--lore-editor-font-size": "22px" }),
    );

    applyTypography.mockClear();
    store.update({ fontSize: 24 });
    expect(applyTypography).toHaveBeenLastCalledWith(
      expect.objectContaining({ "--lore-editor-font-size": "24px" }),
    );
    expect(JSON.parse(localStorage.getItem(TYPOGRAPHY_STORAGE_KEY) ?? "null")).toMatchObject({
      fontSize: 24,
    });

    applyTypography.mockClear();
    store.update({ fontSize: 24 });
    expect(applyTypography).not.toHaveBeenCalled();

    store.replace({ ...CHAPTER_TYPOGRAPHY_DEFAULTS });
    expect(applyTypography).toHaveBeenLastCalledWith(
      expect.objectContaining({ "--lore-editor-font-size": "18px" }),
    );
    expect(JSON.parse(localStorage.getItem(TYPOGRAPHY_STORAGE_KEY) ?? "null")).toMatchObject({
      fontSize: 18,
    });
  });
});
