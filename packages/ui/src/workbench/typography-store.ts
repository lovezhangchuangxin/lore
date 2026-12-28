import { computed, shallowRef } from "vue";

import type { EditorCore } from "@loreapp/editor-kernel";
import {
  CHAPTER_TYPOGRAPHY_DEFAULTS,
  normalizeChapterTypography,
  type TypographyIssue,
  readChapterTypography,
  typographyCssVars,
  writeChapterTypography,
  type ChapterTypography,
} from "./typography";

function sameTypography(a: ChapterTypography, b: ChapterTypography): boolean {
  return (Object.keys(a) as Array<keyof ChapterTypography>).every((key) => a[key] === b[key]);
}

export function createTypographyStore(editor: Pick<EditorCore, "applyTypography">) {
  const stored = readChapterTypography();
  const issue = shallowRef<TypographyIssue | null>(typeof stored === "string" ? stored : null);
  const typography = shallowRef<ChapterTypography>(
    typeof stored === "string" ? { ...CHAPTER_TYPOGRAPHY_DEFAULTS } : stored,
  );
  const cssVars = computed(() => typographyCssVars(typography.value));

  editor.applyTypography(cssVars.value);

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
  };
}
