import { isolateHistory } from "@codemirror/commands";
import { type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import type { EditorDecorationProvider, EditorViewKind } from "@loreapp/mod-api";
import { requestDecorationRebuild } from "../decorations";
import { editorPresentation, editorReadOnly } from "../presentation";
import { revealRange } from "../navigation";
import { atOrAfter, matches, rangeAt, replacements, type Matches } from "./matching";
import { displayPosition } from "./projection";

interface FindContext {
  view(): EditorView | null;
  id(): string | null;
  kind(): EditorViewKind;
  composing(): boolean;
  cancelScroll(): void;
}
interface Session {
  readonly id: string;
  readonly doc: Text;
  readonly set: Matches;
  at: number;
}
const hit = Decoration.mark({ class: "cm-lore-match" });
const currentHit = Decoration.mark({ class: "cm-lore-match cm-lore-current" });

/** Highlight just the visible ranges, including in source mode. Do not retain stale text after edits. */
export function createFind(context: FindContext) {
  let active: Session | null = null;
  const valid = (view: EditorView, s: Session) =>
    context.id() === s.id &&
    s.doc === view.state.doc &&
    s.set.raw === (view.state.facet(editorPresentation) === "source");
  const decorate: EditorDecorationProvider = ({ view }) => {
    if (!active || !valid(view, active)) return [];
    const { set, at } = active;
    const result: Range<Decoration>[] = [];
    let last = -1;
    for (const { from, to } of view.visibleRanges) {
      let i = Math.max(
        last + 1,
        atOrAfter(set.positions, displayPosition(set.projection, from) - set.length + 1),
      );
      while (i < set.positions.length) {
        const range = rangeAt(set, i);
        if (range.from >= to) break;
        if (range.to > from && range.to > range.from)
          result.push((i === at ? currentHit : hit).range(range.from, range.to));
        last = i++;
      }
    }
    return result;
  };
  function clear() {
    if (!active) return;
    active = null;
    const view = context.view();
    if (view && !context.composing()) requestDecorationRebuild(view);
  }
  function select(s: Session, index: number, scroll: boolean) {
    const view = context.view();
    if (!view || context.composing() || !valid(view, s)) return null;
    const count = s.set.positions.length;
    s.at = count ? (index + count) % count : -1;
    active = s;
    if (s.at !== -1 && scroll) {
      const { from, to } = rangeAt(s.set, s.at);
      context.cancelScroll();
      revealRange(view, from, to);
    } else requestDecorationRebuild(view);
    return { index: s.at, count };
  }
  function start(
    query: string,
    matchCase: boolean,
    scroll = true,
    offset?: number,
    until?: number,
  ) {
    const view = context.view(),
      id = context.id();
    if (!id || !view || context.composing()) return null;
    if (!query) {
      clear();
      return { index: -1, count: 0 };
    }
    const doc = view.state.doc;
    let set = matches(
      doc.toString(),
      context.kind(),
      query,
      matchCase,
      view.state.facet(editorPresentation) === "source",
    );
    if (until !== undefined)
      set = {
        ...set,
        positions: set.positions.slice(0, atOrAfter(set.positions, until - query.length + 1)),
      };
    const index = atOrAfter(
      set.positions,
      offset ?? displayPosition(set.projection, view.state.selection.main.from),
    );
    return select({ doc, id, set, at: -1 }, index, scroll);
  }
  function revealCurrent() {
    const view = context.view();
    if (!view || !active || active.at < 0 || context.composing() || !valid(view, active)) return;
    const { from, to } = rangeAt(active.set, active.at);
    const selection = view.state.selection.main;
    if (selection.from === from && selection.to === to)
      view.dispatch({ effects: EditorView.scrollIntoView(from, { y: "center" }) });
  }
  function step(direction: 1 | -1) {
    if (!active) return null;
    const index = active.at + direction;
    const result = select(active, index, true);
    return (
      result && { ...result, wrapped: result.count > 0 && (index < 0 || index >= result.count) }
    );
  }
  /** Preview and commit operate on the identical immutable CM text and presentation. */
  function prepare(insert: string, all: boolean) {
    const view = context.view(),
      s = active;
    if (
      !view ||
      !s ||
      s.at < 0 ||
      !valid(view, s) ||
      context.composing() ||
      editorReadOnly(view.state)
    )
      return null;
    const index = s.at;
    const { changes, skipped } = replacements(s.set, insert, all ? "all" : index);
    return {
      count: changes.length,
      skipped,
      apply() {
        if (
          view !== context.view() ||
          active !== s ||
          !valid(view, s) ||
          context.composing() ||
          editorReadOnly(view.state) ||
          (!all && index !== s.at) ||
          !changes.length
        )
          return false;
        const before = view.state.doc;
        const end = changes[0]!.from + insert.length;
        view.dispatch({
          changes,
          selection: { anchor: end },
          annotations: isolateHistory.of("full"),
          userEvent: "input.replace",
          scrollIntoView: true,
        });
        if (before === view.state.doc) return false;
        active = null;
        return true;
      },
    };
  }
  return { decorate, clear, start, step, prepare, revealCurrent };
}
export type EditorFind = Omit<ReturnType<typeof createFind>, "decorate">;
