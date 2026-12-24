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
    lineHeight: "var(--lore-editor-line-height, 1.45)",
    letterSpacing: "var(--lore-editor-letter-spacing, 0.2px)",
    overflow: "auto",
    overscrollBehavior: "contain",
  },
  ".cm-content": {
    maxWidth: "900px",
    margin: "0 auto",
    padding: "var(--lore-editor-padding, 42px 52px 160px)",
    caretColor: "var(--lore-caret, rgba(25, 28, 30, 0.82))",
  },
  ".cm-line": { padding: "0" },
  ".cm-line:not(.cm-chapter-title):not(.cm-chapter-h2):not(.cm-chapter-h3)": {
    textIndent: "2em",
  },
  ".cm-line.cm-chapter-title": {
    fontSize: "1.3em",
    fontWeight: "700",
    textAlign: "left",
    lineHeight: "1.2",
  },
  ".cm-line.cm-chapter-h2": { fontSize: "1.25em", fontWeight: "700" },
  ".cm-line.cm-chapter-h3": { fontSize: "1.1em", fontWeight: "700" },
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
