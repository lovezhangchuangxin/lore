import { StateEffect, StateField, Transaction, type EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SavedScroll } from "./viewport";

/** Callers keep only this small value. CM selections and scroll effects stay in the editor. */
export interface EditorBookmark {
  readonly token: symbol;
  readonly anchor: number;
  readonly head: number;
  readonly boundary: number;
  readonly context: string;
  readonly offset: number;
}

interface Location {
  token: symbol;
  selection: EditorSelection;
  scroll: SavedScroll;
}

const remember = StateEffect.define<Location>();
export const externalContent = StateEffect.define<null>();

/** Transactions map even a backwards selection and scroll anchor. Reloading a different
 * disk version invalidates the mapping; callers must then verify the surrounding text. */
export const bookmarks = StateField.define<readonly Location[]>({
  create: () => [],
  update(points, tr) {
    if (tr.effects.some((effect) => effect.is(externalContent))) return [];
    if (tr.docChanged && points.length) {
      points = points.map(({ selection, scroll, token }) => ({
        token,
        selection: selection.map(tr.changes),
        scroll: {
          ...scroll,
          snapshot: scroll.snapshot.map(tr.changes) ?? scroll.snapshot,
          editingPosition:
            scroll.editingPosition === undefined
              ? undefined
              : tr.changes.mapPos(scroll.editingPosition),
          layoutVersion: -1,
        },
      }));
    }
    for (const effect of tr.effects)
      if (effect.is(remember)) points = [...points.slice(-79), effect.value];
    return points;
  },
});

export function bookmark(view: EditorView, scroll: SavedScroll): EditorBookmark {
  const { selection, doc } = view.state;
  const { from, to, anchor, head } = selection.main;
  const start = Math.max(0, from - 36);
  const token = Symbol();
  view.dispatch({ effects: remember.of({ token, selection, scroll }) });
  return {
    token,
    head,
    anchor,
    boundary: from === to ? (scroll.editingPosition ?? from) : from,
    context: to - from > 256 ? "" : doc.sliceString(start, Math.min(doc.length, to + 36)),
    offset: start,
  };
}

export function restoreBookmark(
  view: EditorView,
  point: EditorBookmark,
  restore: (scroll: SavedScroll) => void,
): boolean {
  const found = view.state.field(bookmarks).find((p) => p.token === point.token);
  if (found) {
    view.dispatch({
      selection: found.selection,
      userEvent: "select.restore",
      annotations: Transaction.addToHistory.of(false),
    });
    restore(found.scroll);
    return true;
  }
  const text = view.state.doc.toString();
  const pos = text.indexOf(point.context);
  if (!point.context || pos < 0 || text.indexOf(point.context, pos + 1) >= 0) return false;
  const delta = pos - point.offset;
  revealRange(view, point.anchor + delta, point.head + delta);
  return true;
}

export function revealRange(view: EditorView, anchor: number, head: number) {
  view.dispatch({
    selection: { anchor, head },
    annotations: Transaction.addToHistory.of(false),
    effects: EditorView.scrollIntoView(anchor, { y: "center" }),
    userEvent: "select.reveal",
  });
}
