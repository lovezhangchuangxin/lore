import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  Annotation,
  EditorState,
  StateEffect,
  Transaction,
  type Extension,
  type Range,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  drawSelection,
  keymap,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";

import { parseChapterLine, type HeadingKind, type InlineKind } from "./syntax";

const externalContent = Annotation.define<boolean>();

export interface ChapterEditorOptions {
  parent: HTMLElement;
  doc: string;
  onChange?: (text: string) => void;
}

export interface EditorHandle {
  readonly view: EditorView;
  getContent(): string;
  setContent(text: string): void;
  focus(): void;
  destroy(): void;
}

function headingLineDecoration(kind: HeadingKind): Decoration {
  const className =
    kind === "title" ? "cm-chapter-title" : kind === "h2" ? "cm-chapter-h2" : "cm-chapter-h3";
  return Decoration.line({ class: className });
}

function markDecoration(kind: InlineKind): Decoration {
  const className = kind === "strong" ? "cm-strong" : kind === "em" ? "cm-em" : "cm-strong-em";
  return Decoration.mark({ class: className });
}

function selectionTouches(view: ViewUpdate["view"], from: number, to: number): boolean {
  const { selection } = view.state;
  for (const range of selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function buildDecorations(view: EditorView): DecorationSet {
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
          if (selectionTouches(view, marker.from, marker.to)) {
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

  return Decoration.set(ranges, true);
}

const forceDecorationRebuild = StateEffect.define<null>();

const chapterSyntaxPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private stale = false;

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }

    update(update: ViewUpdate) {
      // Do not re-parse while an IME composition is in progress, but keep the
      // existing decorations mapped through document changes. Leaving them
      // unmapped makes CodeMirror read the composed text against stale offsets
      // and corrupts the document.
      if (update.view.composing) {
        this.decorations = this.decorations.map(update.changes);
        this.stale = true;
        return;
      }
      const forced = update.transactions.some((tr) =>
        tr.effects.some((effect) => effect.is(forceDecorationRebuild)),
      );
      if (
        this.stale ||
        forced ||
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged
      ) {
        this.stale = false;
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// Composition can end without a following document change (for example when
// an IME commits its preedit text as-is). Nudge the plugin once composition is
// finished so any deferred decoration rebuild happens.
const compositionEndRebuild = EditorView.domEventHandlers({
  compositionend(_event, view) {
    window.setTimeout(() => {
      if (view.dom.isConnected) {
        view.dispatch({ effects: forceDecorationRebuild.of(null) });
      }
    }, 0);
    return false;
  },
});

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "var(--lore-editor-font-size, 18px)",
    color: "var(--lore-fg, #1f2328)",
    backgroundColor: "transparent",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily:
      'var(--lore-editor-font, "Songti SC", "Noto Serif SC", "Source Han Serif SC", Georgia, serif)',
    lineHeight: "var(--lore-editor-line-height, 1.9)",
    overflow: "auto",
    overscrollBehavior: "contain",
  },
  ".cm-content": {
    maxWidth: "760px",
    margin: "0 auto",
    padding: "var(--lore-editor-padding, 56px 64px 160px)",
    caretColor: "var(--lore-accent, #7c3aed)",
  },
  ".cm-line": { padding: "0" },
  ".cm-line.cm-chapter-title": {
    fontSize: "1.5em",
    fontWeight: "700",
    textAlign: "center",
    lineHeight: "1.7",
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
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--lore-accent, #7c3aed)" },
});

const chapterExtensions: Extension[] = [
  history({ minDepth: 200 }),
  drawSelection(),
  EditorView.lineWrapping,
  keymap.of([...defaultKeymap, ...historyKeymap]),
  chapterSyntaxPlugin,
  compositionEndRebuild,
  editorTheme,
];

/**
 * Mount the chapter writing view (chapter syntax, WYSIWYG decorations).
 *
 * The returned handle owns an `EditorView`; callers must keep it outside Vue's
 * deep reactivity and call `destroy()` when done.
 */
export function createChapterEditor(options: ChapterEditorOptions): EditorHandle {
  const state = EditorState.create({
    doc: options.doc,
    // Start at the end of the chapter, where the author continues writing;
    // this also keeps the first-line title marker hidden.
    selection: { anchor: options.doc.length },
    extensions: [
      ...chapterExtensions,
      EditorView.updateListener.of((update) => {
        if (
          update.docChanged &&
          !update.transactions.some((transaction) => transaction.annotation(externalContent))
        ) {
          options.onChange?.(update.state.doc.toString());
        }
      }),
    ],
  });
  const view = new EditorView({ state, parent: options.parent });

  return {
    view,
    getContent: () => view.state.doc.toString(),
    setContent: (text: string) => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        annotations: [externalContent.of(true), Transaction.addToHistory.of(false)],
      });
    },
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}
