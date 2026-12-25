import { computed, shallowRef, watch } from "vue";

import { getWorkbenchRuntime } from "../runtime";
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

function createStore() {
  const typography = shallowRef<ChapterTypography>(load());
  const cssVars = computed(() => typographyCssVars(typography.value));

  function syncEditor(): void {
    getWorkbenchRuntime().editorCore.applyTypography(cssVars.value);
  }

  watch(
    cssVars,
    () => {
      syncEditor();
    },
    { flush: "sync" },
  );
  syncEditor();

  function sameTypography(a: ChapterTypography, b: ChapterTypography): boolean {
    return (Object.keys(a) as Array<keyof ChapterTypography>).every((key) => a[key] === b[key]);
  }

  function commit(next: ChapterTypography): void {
    if (sameTypography(typography.value, next)) return;
    typography.value = next;
    persist(next);
  }

  function update(patch: Partial<ChapterTypography>): void {
    commit(normalizeChapterTypography({ ...typography.value, ...patch }));
  }

  function replace(value: ChapterTypography): void {
    commit(normalizeChapterTypography(value));
  }

  return {
    typography,
    cssVars,
    update,
    replace,
  };
}

let store: ReturnType<typeof createStore> | null = null;

/** Device-level typography preference shared by the desktop and mobile shells. */
export function useChapterTypography() {
  store ??= createStore();
  return store;
}

/** Test hook: forget the loaded preference before resetting localStorage. */
export function resetChapterTypographyStore(): void {
  store = null;
}
