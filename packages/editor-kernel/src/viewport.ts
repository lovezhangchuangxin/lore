import { StateField, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

// An initial or scroll-restored caret is only a typing target. It must not
// expand the last image, table row or emphasis marker on opening a file.
export const automaticCaret = StateField.define<boolean>({
  create: () => true,
  update(value, tr) {
    if (tr.selection) return tr.isUserEvent("select.reveal");
    return value && !tr.docChanged;
  },
});

export function placeCaret(anchor: number | undefined) {
  return anchor === undefined ? {} : { selection: { anchor }, userEvent: "select.reveal" };
}

/** `view.scrollSnapshot()` result: a line-anchored scroll position. */
type ScrollSnapshot = ReturnType<EditorView["scrollSnapshot"]>;

export interface SavedScroll {
  /** Line-anchored position for layout changes while the document was away. */
  readonly snapshot: ScrollSnapshot;
  /** Exact pixel offset at stash time, applied after the snapshot measures. */
  readonly top: number;
  /** Viewport size when the offset was captured; a different layout uses the snapshot. */
  readonly height: number;
  readonly width: number;
  /** Typography revision the pixel offset was captured under. */
  readonly layoutVersion: number;
  /** An off-screen caret must not become the input target after reading. */
  readonly editingPosition?: number;
}

/** The native viewport ends at the keyboard, but a floating pinyin strip
 * can still cover its last line. Report only that strip to CodeMirror so
 * normal typing scrolls naturally and a short landscape view stays usable. */
export function keyboardCover(view: EditorView) {
  if (view.dom.ownerDocument.documentElement.dataset.imeVisible !== "true") return null;
  const rect = view.scrollDOM.getBoundingClientRect();
  const height = Math.min(44, Math.max(28, view.defaultLineHeight), rect.height / 5);
  return { elt: view.scrollDOM, bottom: rect.bottom - height };
}

export function caretVisible(view: EditorView, bottomLimit?: number): boolean {
  const scroller = view.scrollDOM.getBoundingClientRect();
  if (scroller.height <= 0) {
    return true;
  }
  const coords = view.coordsAtPos(view.state.selection.main.head);
  return (
    coords !== null &&
    coords.top >= scroller.top &&
    coords.bottom <= (bottomLimit ?? scroller.bottom)
  );
}

/** Returning to editing after scrolling in another mode should not send the
 * next keystroke to a hidden selection. Resolve a real source position at the
 * start of a visible line, including the continuation of a long paragraph. */
export function visibleEditingPosition(view: EditorView): number | undefined {
  // A short page can scroll a little while its automatic end caret is still
  // visible. Anchor near the top before a keyboard covers the bottom half.
  const { state } = view;
  const scrolledPastStart =
    view.scrollDOM.scrollTop > 0 &&
    state.field(automaticCaret) &&
    state.selection.main.head === state.doc.length;
  if (!scrolledPastStart && caretVisible(view)) return undefined;
  const box = view.scrollDOM.getBoundingClientRect();
  const x = Math.max(box.left, view.contentDOM.getBoundingClientRect().left) + 1;
  const y = box.top + Math.min(box.height / 3, view.defaultLineHeight * 2);
  return view.posAtCoords({ x, y }, false);
}

/** Where the caret goes when a long chapter opens at the top for the first time. */
function firstBodyPosition(doc: EditorState["doc"]): number {
  if (doc.length === 0) {
    return 0;
  }
  let lineNumber = 1;
  if (doc.line(1).text.startsWith("# ")) {
    lineNumber = 2;
    while (lineNumber <= doc.lines && doc.line(lineNumber).text.trim() === "") {
      lineNumber += 1;
    }
  }
  return lineNumber <= doc.lines ? doc.line(lineNumber).from : 0;
}

/** Keep a freshly opened long document at the top with a visible caret. */
export function revealInitialCaret(target: EditorView): void {
  if (caretVisible(target, keyboardCover(target)?.bottom)) {
    return;
  }
  target.dispatch(placeCaret(firstBodyPosition(target.state.doc)));
  target.scrollDOM.scrollTop = 0;
}

export function saveScroll(
  target: EditorView,
  layoutVersion: number,
  reading = false,
): SavedScroll {
  return {
    snapshot: target.scrollSnapshot(),
    editingPosition: reading ? visibleEditingPosition(target) : undefined,
    top: target.scrollDOM.scrollTop,
    height: target.scrollDOM.clientHeight,
    width: target.scrollDOM.clientWidth,
    layoutVersion,
  };
}

export function sameViewport(
  target: EditorView,
  saved: SavedScroll,
  layoutVersion: number,
): boolean {
  return (
    target.scrollDOM.clientHeight === saved.height &&
    target.scrollDOM.clientWidth === saved.width &&
    saved.layoutVersion === layoutVersion
  );
}
