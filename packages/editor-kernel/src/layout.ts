import { EditorView, type ViewUpdate } from "@codemirror/view";

import { hasPreedit } from "./composition/history";
import { editorPresentation, editorReadOnly } from "./presentation";
import {
  automaticCaret,
  caretVisible,
  keyboardCover,
  revealInitialCaret,
  saveScroll,
  sameViewport,
  type SavedScroll,
} from "./viewport";

type Typography = Readonly<Record<string, string>>;

/** Live geometry belongs to the one mounted view. Documents keep only a
 * snapshot, with the typography revision it was measured under. */
export function createEditorLayout() {
  let requested: Typography = {};
  let applied: Typography = {};
  let revision = 0;
  let automaticEndCaret = false;
  let restoreFrame: { id: number; saved: SavedScroll } | null = null;

  function manualCaret() {
    automaticEndCaret = false;
  }

  const observers = EditorView.domEventObservers({
    pointerdown: manualCaret,
    keydown: manualCaret,
  });

  function updated(update: ViewUpdate) {
    if (update.selectionSet || update.docChanged || (update.focusChanged && !update.view.hasFocus))
      manualCaret();
  }

  function request(vars: Typography) {
    const keys = Object.keys(vars);
    if (
      keys.length !== Object.keys(requested).length ||
      keys.some((key) => vars[key] !== requested[key])
    )
      requested = { ...vars };
  }

  // Change the revision only when the layout actually lands. A request can
  // wait through an IME composition, including a tab switch during preedit.
  function write(target: EditorView) {
    for (const key of Object.keys(applied)) {
      if (!(key in requested)) target.dom.style.removeProperty(key);
    }
    for (const [key, value] of Object.entries(requested)) {
      target.dom.style.setProperty(key, value);
    }
    if (applied !== requested) revision++;
    applied = requested;
  }

  // Called once the composition has settled. A pending tab restore supplies
  // its own anchor, so taking a live snapshot there would override it.
  function flush(target: EditorView, anchor: boolean) {
    if (applied === requested) return;
    const { clientHeight, clientWidth } = target.scrollDOM;
    const snapshot = anchor && clientHeight && clientWidth ? target.scrollSnapshot() : null;
    write(target);
    if (snapshot) target.dispatch({ effects: snapshot });
    target.requestMeasure();
  }

  // Android may shrink the viewport only after the first layout. Arm the
  // check when input becomes possible, even after tapping a locked page.
  function prepareKeyboard(target: EditorView) {
    automaticEndCaret =
      target.dom.ownerDocument.documentElement.dataset.imeVisible !== undefined &&
      !editorReadOnly(target.state) &&
      target.state.field(automaticCaret) &&
      target.scrollDOM.scrollTop === 0 &&
      target.state.selection.main.head === target.state.doc.length;
  }

  function revealSelection(view: EditorView | null) {
    // Scrolling with a transaction during composition can restart the input
    // connection on rotation. Let the IME keep its preedit.
    if (!view || hasPreedit(view)) return;
    const cover = keyboardCover(view);
    if (automaticEndCaret && cover) {
      view.scrollDOM.scrollTop = 0;
      revealInitialCaret(view);
    }
    if (caretVisible(view, cover?.bottom)) return;
    view.dispatch({
      effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "nearest" }),
    });
  }

  function cancel() {
    manualCaret();
    if (restoreFrame) window.cancelAnimationFrame(restoreFrame.id);
    restoreFrame = null;
  }

  function capture(target: EditorView, previous?: SavedScroll | null): SavedScroll {
    // A mobile page may remount in the same tick, before CM has actually
    // measured the restored line. Keep the original snapshot in that case.
    if (previous && previous === restoreFrame?.saved) return previous;
    const reading = target.state.facet(editorPresentation) === "reading";
    return saveScroll(target, revision, reading);
  }

  function restore(target: EditorView, saved: SavedScroll | null, exact = true) {
    cancel();
    if (!saved) {
      revealInitialCaret(target);
      prepareKeyboard(target);
      return;
    }
    target.dispatch({ effects: saved.snapshot });
    // Finish measuring a caret moved into the visible paragraph before the
    // first keystroke can replace the snapshot with a nearest-edge scroll.
    if (saved.editingPosition === target.state.selection.main.head && !editorReadOnly(target.state))
      revealSelection(target);
    const adjust = exact && sameViewport(target, saved, revision);
    const id = window.requestAnimationFrame(() => {
      restoreFrame = null;
      // Virtualized off-screen paragraphs can have new estimated heights.
      // Correct only rounding noise, and only under the original layout.
      if (
        adjust &&
        sameViewport(target, saved, revision) &&
        Math.abs(target.scrollDOM.scrollTop - saved.top) <= 2
      )
        target.scrollDOM.scrollTop = saved.top;
    });
    restoreFrame = { id, saved };
  }

  return {
    observers,
    updated,
    request,
    /** The typography asked for so far; the writing view shows it once a composition settles. */
    requested: (): Typography => requested,
    write,
    flush,
    prepareKeyboard,
    revealSelection,
    cancel,
    capture,
    restore,
  };
}
