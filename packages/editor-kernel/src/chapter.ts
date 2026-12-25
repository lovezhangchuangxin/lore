import type { Extension, Range } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";

import type { EditorDecorationContext } from "@loreapp/mod-api";

import { parseChapterLine, type HeadingKind, type InlineKind } from "./syntax";

function headingLineDecoration(kind: HeadingKind): Decoration {
  const className =
    kind === "title" ? "cm-chapter-title" : kind === "h2" ? "cm-chapter-h2" : "cm-chapter-h3";
  return Decoration.line({ class: className });
}

function markDecoration(kind: InlineKind): Decoration {
  const className = kind === "strong" ? "cm-strong" : kind === "em" ? "cm-em" : "cm-strong-em";
  return Decoration.mark({ class: className });
}

function selectionTouches(view: EditorView["state"], from: number, to: number): boolean {
  for (const range of view.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

/**
 * Chapter syntax as the built-in decoration source of the writing view
 * (ADR-0006): headings, bold, italic, and hiding the markers when the
 * selection does not touch them. Visible lines only.
 */
export function chapterSyntaxProvider({ view }: EditorDecorationContext): Range<Decoration>[] {
  const ranges: Range<Decoration>[] = [];
  const { doc } = view.state;
  const seenLines = new Set<number>();

  for (const visible of view.visibleRanges) {
    let lineNumber = doc.lineAt(visible.from).number;
    const lastLineNumber = doc.lineAt(visible.to).number;
    while (lineNumber <= lastLineNumber) {
      if (!seenLines.has(lineNumber)) {
        seenLines.add(lineNumber);
        const line = doc.line(lineNumber);
        const parsed = parseChapterLine(line.text, line.from, lineNumber === 1);
        if (parsed.heading) {
          ranges.push(headingLineDecoration(parsed.heading).range(line.from));
        } else if (line.text.trim().length === 0) {
          // An empty line is an intentional empty paragraph: one line tall,
          // without paragraph padding or a grid rule that would double it.
          // The zero-length line after the file's final newline is only the
          // terminator, not an authored empty paragraph.
          const trailing = doc.length > 0 && line.from === doc.length;
          const className = trailing ? "cm-chapter-trailing" : "cm-chapter-empty";
          ranges.push(Decoration.line({ class: className }).range(line.from));
        }
        for (const marker of parsed.markers) {
          if (selectionTouches(view.state, marker.from, marker.to)) {
            ranges.push(
              Decoration.mark({ class: "cm-syntax-marker" }).range(marker.from, marker.to),
            );
          } else {
            ranges.push(Decoration.replace({}).range(marker.from, marker.to));
          }
        }
        for (const mark of parsed.marks) {
          ranges.push(markDecoration(mark.kind).range(mark.from, mark.to));
        }
      }
      lineNumber += 1;
    }
  }

  return ranges;
}

const BODY_LINE =
  ".cm-line:not(.cm-chapter-title):not(.cm-chapter-h2):not(.cm-chapter-h3):not(.cm-chapter-empty):not(.cm-chapter-trailing)";
const BODY_GRID = `${BODY_LINE}::before`;

/** Writing-view theme. Typography is driven by CSS variables so it can be re-laid-out without touching CodeMirror. */
export const chapterExtensions: Extension = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "var(--lore-editor-font-size, 18px)",
    color: "var(--lore-fg, #191c1e)",
    backgroundColor: "transparent",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: 'var(--lore-editor-font, "LXGW WenKai", "Kaiti SC", "STKaiti", "Songti SC", serif)',
    lineHeight: "var(--lore-editor-line-height, 1.55)",
    letterSpacing: "var(--lore-editor-letter-spacing, 0.2px)",
    overflow: "auto",
    overscrollBehavior: "contain",
  },
  ".cm-content": {
    // The configured width is the net text measure; horizontal padding sits outside it.
    maxWidth:
      "calc(var(--lore-editor-content-width, 800px) + 2 * var(--lore-editor-padding-inline, 52px))",
    margin: "0 auto",
    padding: "var(--lore-editor-padding, 42px 52px 160px)",
    caretColor: "var(--lore-caret, rgba(25, 28, 30, 0.82))",
  },
  ".cm-line": {
    padding: "0",
    position: "relative",
    isolation: "isolate",
  },
  [BODY_LINE]: {
    textIndent: "var(--lore-editor-indent, 2em)",
    paddingBottom: "var(--lore-editor-paragraph-spacing, 1.1em)",
  },
  ".cm-line.cm-chapter-empty, .cm-line.cm-chapter-trailing": {
    // Keep the paragraph indent on an empty line: the caret waits where the
    // first character will land, so starting a paragraph (or committing an IME
    // composition) does not shift the text sideways. The line still has no
    // paragraph spacing or grid rule.
    textIndent: "var(--lore-editor-indent, 2em)",
    paddingBottom: "0",
  },
  [BODY_GRID]: {
    content: '""',
    position: "absolute",
    top: "0",
    right: "0",
    // Exclude the paragraph gap: each rule belongs to one wrapped text line.
    bottom: "var(--lore-editor-paragraph-spacing, 1.1em)",
    left: "0",
    zIndex: "-1",
    pointerEvents: "none",
    opacity: "var(--lore-editor-grid-opacity, 0.55)",
    backgroundImage:
      "repeating-linear-gradient(to bottom, transparent 0 calc(var(--lore-editor-line-height-px, 27.9px) - 1px), var(--lore-editor-grid-color, rgba(25, 28, 30, 0.2)) calc(var(--lore-editor-line-height-px, 27.9px) - 1px) var(--lore-editor-line-height-px, 27.9px))",
    WebkitMaskImage:
      "var(--lore-editor-grid-mask, repeating-linear-gradient(to right, #000 0 4px, transparent 4px 8px))",
    maskImage:
      "var(--lore-editor-grid-mask, repeating-linear-gradient(to right, #000 0 4px, transparent 4px 8px))",
  },
  ".cm-line.cm-chapter-title": {
    fontSize: "calc(1em * var(--lore-editor-title-scale, 1.35))",
    fontWeight: "700",
    textAlign: "var(--lore-editor-title-align, left)",
    lineHeight: "1.25",
    paddingBottom: "var(--lore-editor-title-spacing, 1.4em)",
  },
  ".cm-line.cm-chapter-h2": {
    fontSize: "1.2em",
    fontWeight: "700",
    lineHeight: "1.35",
    paddingBottom: "0.7em",
  },
  ".cm-line.cm-chapter-h3": {
    fontSize: "1.1em",
    fontWeight: "700",
    lineHeight: "1.35",
    paddingBottom: "0.5em",
  },
  ".cm-syntax-marker": {
    color: "var(--lore-muted, #9ca3af)",
    fontWeight: "400",
    fontStyle: "normal",
  },
  ".cm-strong": { fontWeight: "700" },
  ".cm-em": { fontStyle: "italic" },
  ".cm-strong-em": { fontWeight: "700", fontStyle: "italic" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
    {
      backgroundColor: "var(--lore-selection, rgba(124, 58, 237, 0.18))",
    },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--lore-caret, rgba(25, 28, 30, 0.82))",
  },
});
