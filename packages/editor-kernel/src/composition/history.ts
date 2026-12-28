import { historyField, invertedEffects, isolateHistory } from "@codemirror/commands";
import {
  Compartment,
  EditorSelection,
  EditorState,
  Facet,
  Prec,
  StateEffect,
  Transaction,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

// An EditContext can remain in preedit after a backspace has reset
// CodeMirror's composing flag. Use the native lifetime for every input path.
export const nativeComposition = Facet.define<() => EditorState | undefined>();
export function hasPreedit(view: EditorView) {
  return view.compositionStarted || view.composing || !!view.state.facet(nativeComposition)[0]?.();
}

// Transaction filters run in reverse order. Normalize the provisional
// deletion of a multi-line selection, Android's synthetic Backspace and
// later corrections before table handling or history can consume them.
export const compositionInput = Prec.lowest(
  EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;
    const before = tr.startState.facet(nativeComposition)[0]?.();
    if (!before) return tr;
    const userEvent = before.doc.eq(tr.startState.doc)
      ? "input.type.compose.start"
      : "input.type.compose";
    return tr.annotation(Transaction.userEvent) === userEvent ? tr : [{ userEvent }, tr];
  }),
);

// CM infers the redo selection from the original one, which can select the
// new candidate and overwrite it on the next key. Remember the direction
// of the replaced range through undo/redo, but drop it on external reload.
const replaced = StateEffect.define<EditorSelection>({ map: () => undefined });
export const replacementHistory = invertedEffects.of((tr) => {
  if (!tr.docChanged) return [];
  for (const effect of tr.effects) if (effect.is(replaced)) return [effect];
  // The IME can select its entire Pinyin string. Those offsets only exist
  // in preedit and must never be restored into the original document.
  if (tr.annotation(Transaction.userEvent) === "input.type.compose") return [];
  const original = tr.startState.selection;
  if (original.ranges.length !== 1 || original.main.empty) return [];
  if (!tr.newSelection.main.empty && !tr.isUserEvent("input.type.compose.start")) return [];
  if (!tr.isUserEvent("input.type") && !tr.isUserEvent("input.paste")) return [];
  return [replaced.of(original)];
});

export function replacementSelection(tr: Transaction) {
  for (const effect of tr.effects) {
    if (!effect.is(replaced)) continue;
    const selection = tr.isUserEvent("undo")
      ? effect.value
      : EditorSelection.single(tr.changes.mapPos(effect.value.main.to, 1));
    if (!tr.newSelection.eq(selection)) {
      return tr.state.update({
        selection,
        scrollIntoView: true,
        annotations: Transaction.addToHistory.of(false),
      });
    }
  }
  return null;
}

// Chromium can leave the replaced selection deleted when compositionend
// reports cancellation. Only undo that exact deletion, never another edit.
export function cancelledSelection(state: EditorState, before: EditorState) {
  const { from, to } = before.selection.main;
  if (from === to || state.doc.length !== before.doc.length - (to - from)) return null;
  const original = before.doc.slice(from, to);
  if (!state.doc.replace(from, from, original).eq(before.doc)) return null;
  return state.update({
    changes: { from, insert: original },
    selection: before.selection,
    annotations: Transaction.addToHistory.of(false),
  });
}

// WebKit may remove all preedit before inserting the candidate. An empty
// history entry cannot join that next change. If the original text is back,
// restore just the history field so the next input starts a fresh group.
// This also preserves redo when the user cancels the composition.
export const historyOverride = new Compartment();
export function preeditHistoryReset(state: EditorState, before: EditorState): Transaction[] {
  if (state.doc === before.doc || !state.doc.eq(before.doc)) return [];
  const saved = before.field(historyField);
  if (saved === state.field(historyField)) return [];
  const restore = state.update({
    effects: historyOverride.reconfigure(historyField.init(() => saved)),
  });
  // Release the initializer and its reference to the previous history.
  return [restore, restore.state.update({ effects: historyOverride.reconfigure([]) })];
}

// CodeMirror groups nearby input for 500 ms by default. Start a fresh group
// for each composition. Its intermediate replacements always join the start
// (including the table's missing pipes), even when isolated from later typing.
export const compositionHistory = EditorState.transactionExtender.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input.type")) return null;
  if (tr.isUserEvent("input.type.compose")) {
    return {
      annotations: isolateHistory.of(tr.isUserEvent("input.type.compose.start") ? "full" : "after"),
    };
  }
  // Some keyboards (e.g. Baidu on Android) keep preedit entirely inside the
  // keyboard. Only the confirmed phrase reaches the WebView as plain input.
  let directCommit = false;
  tr.changes.iterChanges((_from, _to, _a, _b, inserted) => {
    if (/\p{Script=Han}/u.test(inserted.sliceString(0, 2))) directCommit = true;
  });
  return directCommit ? { annotations: isolateHistory.of("full") } : null;
});
