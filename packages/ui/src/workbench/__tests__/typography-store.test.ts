import { afterEach, describe, expect, it, vi } from "vitest";
import { shallowRef } from "vue";

import {
  CHAPTER_TYPOGRAPHY_DEFAULTS,
  TYPOGRAPHY_STORAGE_KEY,
  typographyCssVars,
} from "../typography";
import { createTypographyStore, type FontSource } from "../typography-store";

afterEach(() => {
  localStorage.clear();
});

const CUSTOM = { kind: "custom" as const, id: "abc" };
const WENKAI = typographyCssVars(CHAPTER_TYPOGRAPHY_DEFAULTS)["--lore-editor-font"];

function setup(withFonts = true) {
  const families = shallowRef(new Map<string, string>());
  const handlers = new Set<() => void>();
  const source: FontSource = {
    family: (id) => families.value.get(id) ?? null,
    onLoaded(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
  };
  const editor = { applyTypography: vi.fn() };
  const store = createTypographyStore(editor, withFonts ? source : undefined);
  const register = (id: string, family: string) => {
    families.value = new Map(families.value).set(id, family);
    for (const handler of handlers) handler();
  };
  return { store, editor, handlers, register };
}

function storedFont(): unknown {
  return JSON.parse(localStorage.getItem(TYPOGRAPHY_STORAGE_KEY) ?? "{}").fontFamily;
}

describe("typography store with imported fonts", () => {
  it("shows a selected imported font in the fallback until it is registered", () => {
    localStorage.setItem(
      TYPOGRAPHY_STORAGE_KEY,
      JSON.stringify({ ...CHAPTER_TYPOGRAPHY_DEFAULTS, fontFamily: CUSTOM }),
    );
    const { store, editor, register } = setup();
    expect(store.typography.value.fontFamily).toEqual(CUSTOM);
    expect(editor.applyTypography).toHaveBeenCalledTimes(1);
    expect(editor.applyTypography).toHaveBeenLastCalledWith(
      expect.objectContaining({ "--lore-editor-font": WENKAI }),
    );

    // The font finishes loading: the stack changes and the editor is asked to measure again.
    register("abc", '"LoreUser-abc"');
    expect(editor.applyTypography).toHaveBeenCalledTimes(2);
    expect(editor.applyTypography).toHaveBeenLastCalledWith(
      expect.objectContaining({ "--lore-editor-font": `"LoreUser-abc", ${WENKAI}` }),
    );
    expect(storedFont()).toEqual(CUSTOM);
  });

  it("selects an imported font, writes it once and does not rewrite the same choice", () => {
    const { store, editor, register } = setup();
    store.update({ fontFamily: CUSTOM });
    expect(editor.applyTypography).toHaveBeenLastCalledWith(
      expect.objectContaining({ "--lore-editor-font": WENKAI }),
    );
    expect(storedFont()).toEqual(CUSTOM);

    const calls = editor.applyTypography.mock.calls.length;
    store.update({ fontFamily: { kind: "custom", id: "abc" } });
    store.update({ fontSize: CHAPTER_TYPOGRAPHY_DEFAULTS.fontSize });
    expect(editor.applyTypography).toHaveBeenCalledTimes(calls);

    register("abc", '"LoreUser-abc"');
    expect(editor.applyTypography).toHaveBeenLastCalledWith(
      expect.objectContaining({ "--lore-editor-font": `"LoreUser-abc", ${WENKAI}` }),
    );

    store.update({ fontFamily: "wenkai" });
    expect(storedFont()).toBe("wenkai");
  });

  it("stops following fonts once disposed and works without any", () => {
    const { store, handlers } = setup();
    expect(handlers.size).toBe(1);
    store.dispose();
    expect(handlers.size).toBe(0);

    const plain = setup(false);
    plain.store.update({ fontFamily: "kai" });
    expect(plain.editor.applyTypography).toHaveBeenLastCalledWith(
      expect.objectContaining({
        "--lore-editor-font": typographyCssVars({
          ...CHAPTER_TYPOGRAPHY_DEFAULTS,
          fontFamily: "kai",
        })["--lore-editor-font"],
      }),
    );
  });
});
