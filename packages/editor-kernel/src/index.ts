export { createChapterEditor } from "./chapter";
export type { ChapterEditorOptions, EditorHandle } from "./chapter";
export { CODEMIRROR_SHARED_MODULES } from "./shared";
export {
  parseChapterDocument,
  parseChapterLine,
  type ChapterLineToken,
  type HeadingKind,
  type InlineKind,
  type InlineMark,
  type LineDecorations,
  type MarkerRange,
} from "./syntax";
