import { computed, shallowRef } from "vue";

import type { EditorCore } from "@loreapp/editor-kernel";
import {
  normalizeChapterTypography,
  readChapterTypography,
  typographyCssVars,
  writeChapterTypography,
  type ChapterTypography,
} from "./typography";

function load(): ChapterTypography {
  try {
    return readChapterTypography(window.localStorage);
  } catch {
    return readChapterTypography({
      getItem: () => null,
      setItem: () => undefined,
    });
  }
}

function persist(value: ChapterTypography): void {
  try {
    writeChapterTypography(window.localStorage, value);
  } catch {
    // Accessing localStorage itself can throw under restrictive webviews.
  }
}

function sameTypography(a: ChapterTypography, b: ChapterTypography): boolean {
  return (Object.keys(a) as Array<keyof ChapterTypography>).every((key) => a[key] === b[key]);
}

export function createTypographyStore(editor: Pick<EditorCore, "applyTypography">) {
  const typography = shallowRef<ChapterTypography>(load());
  const cssVars = computed(() => typographyCssVars(typography.value));

  editor.applyTypography(cssVars.value);

  function commit(next: ChapterTypography): void {
    if (sameTypography(typography.value, next)) return;
    typography.value = next;
    editor.applyTypography(cssVars.value);
    persist(next);
  }

  function update(patch: Partial<ChapterTypography>): void {
    commit(normalizeChapterTypography({ ...typography.value, ...patch }));
  }

  function replace(value: ChapterTypography): void {
    commit(normalizeChapterTypography(value));
  }

  return {
    typography: computed(() => typography.value),
    cssVars,
    update,
    replace,
  };
}
