import { beforeEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_TYPOGRAPHY_DEFAULTS, TYPOGRAPHY_STORAGE_KEY } from "../typography";
import { createTypographyStore } from "../typography-store";

describe("chapter typography store", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("preserves unknown preferences on initial load and after concurrent changes", () => {
    const original = '{"readingTheme":"unknown"}';
    localStorage.setItem(TYPOGRAPHY_STORAGE_KEY, original);
    const store = createTypographyStore({ applyTypography: vi.fn() });
    expect(store.issue.value).toBe("invalid");
    store.update({ fontSize: 24 });
    expect(store.typography.value.fontSize).toBe(24);
    store.replace(CHAPTER_TYPOGRAPHY_DEFAULTS);
    expect(localStorage.getItem(TYPOGRAPHY_STORAGE_KEY)).toBe(original);
    localStorage.removeItem(TYPOGRAPHY_STORAGE_KEY);
    store.update({ fontSize: 22 });
    expect(store.issue.value).toBeNull();
    localStorage.setItem(TYPOGRAPHY_STORAGE_KEY, "truncated");
    store.update({ lineHeight: 2 });
    expect(store.issue.value).toBe("invalid");
    expect(localStorage.getItem(TYPOGRAPHY_STORAGE_KEY)).toBe("truncated");
  });

  it("applies the stored preference, persists changes and ignores no-op updates", () => {
    localStorage.setItem(
      TYPOGRAPHY_STORAGE_KEY,
      JSON.stringify({ ...CHAPTER_TYPOGRAPHY_DEFAULTS, fontSize: 22 }),
    );

    const applyTypography = vi.fn();
    const store = createTypographyStore({ applyTypography });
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
