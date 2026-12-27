import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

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
}

export function caretVisible(view: EditorView): boolean {
  const scroller = view.scrollDOM.getBoundingClientRect();
  if (scroller.height <= 0) {
    return true;
  }
  const coords = view.coordsAtPos(view.state.selection.main.head);
  return coords !== null && coords.top >= scroller.top && coords.bottom <= scroller.bottom;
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
  if (caretVisible(target)) {
    return;
  }
  target.dispatch({ selection: { anchor: firstBodyPosition(target.state.doc) } });
  target.scrollDOM.scrollTop = 0;
}

export function saveScroll(target: EditorView, layoutVersion: number): SavedScroll {
  return {
    snapshot: target.scrollSnapshot(),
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
