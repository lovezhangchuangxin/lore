export type { Emphasis } from "./formatting";
export type { EditorPresentation } from "./presentation";
export { createEditorCore } from "./core";
export type { EditorCore, EditorCoreOptions } from "./core";
export { chapterExtensions, chapterSyntaxProvider } from "./chapter";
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
export { occurrences } from "./search/matching";
export type { EditorBookmark } from "./navigation";
export {
  projectText,
  displayPosition,
  sourceRange,
  type Heading,
  type SearchProjection,
} from "./search/projection";
