import { computed, shallowRef } from "vue";

import type { EditorCore } from "@loreapp/editor-kernel";
import {
  CHAPTER_TYPOGRAPHY_DEFAULTS,
  normalizeChapterTypography,
  sameFont,
  type ChapterTypography,
  type TypographyIssue,
  readChapterTypography,
  typographyCssVars,
  writeChapterTypography,
} from "./typography";

function sameTypography(a: ChapterTypography, b: ChapterTypography): boolean {
  return (Object.keys(a) as Array<keyof ChapterTypography>).every((key) =>
    key === "fontFamily" ? sameFont(a.fontFamily, b.fontFamily) : a[key] === b[key],
  );
}

/** What typography needs to know about the fonts the user imported. */
export interface FontSource {
  /** The CSS family of a font that is registered with the WebView, else `null`. */
  family(id: string): string | null;
  /** Observe fonts that just became ready. */
  onLoaded(handler: () => void): () => void;
}

export function createTypographyStore(
  editor: Pick<EditorCore, "applyTypography">,
  customFonts?: FontSource,
) {
  const stored = readChapterTypography();
  const issue = shallowRef<TypographyIssue | null>(typeof stored === "string" ? stored : null);
  const typography = shallowRef<ChapterTypography>(
    typeof stored === "string" ? { ...CHAPTER_TYPOGRAPHY_DEFAULTS } : stored,
  );
  const cssVars = computed(() =>
    typographyCssVars(typography.value, (id) => customFonts?.family(id) ?? null),
  );

  editor.applyTypography(cssVars.value);

  // CodeMirror measures once when its view is created. A font that arrives
  // later changes the stack, and applying the change asks for a new measurement.
  const stopFonts = customFonts?.onLoaded(() => editor.applyTypography(cssVars.value));

  function commit(next: ChapterTypography): void {
    if (sameTypography(typography.value, next)) return;
    typography.value = next;
    editor.applyTypography(cssVars.value);
    issue.value = writeChapterTypography(next);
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
    issue: computed(() => issue.value),
    update,
    replace,
    dispose() {
      stopFonts?.();
    },
  };
}
