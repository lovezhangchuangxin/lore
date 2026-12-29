import { isolateHistory } from "@codemirror/commands";
import { EditorState, Prec, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

import { hasPreedit } from "./history";

// Chrome Android moving one end of a selection makes CM 6.44 defer DOM
// selection updates for a second to protect touch dragging. An EditContext
// edit or a navigation command ends the drag. Flush the new selection
// before reflow can overwrite it. CM has no public API to end this delay.
function finishSelectionDrag(view: EditorView) {
  const { inputState } = view as unknown as { inputState?: { endAndroidSelection?(): void } };
  inputState?.endAndroidSelection?.();
}

export function createEditContextInput(attached: () => boolean) {
  // CM 6.44 can expand an EditContext diff to replace the whole selection.
  // When a committed word shares a prefix with that selection, the resulting
  // mismatch can truncate the native text after it. Later keys then land at
  // the wrong offset. Keep the native diff for the equivalent single edit.
  let nativeDiff: { state: EditorState; from: number; to: number; insert: string } | undefined;
  return [
    EditorView.updateListener.of(({ view, docChanged, selectionSet, transactions }) => {
      if (!attached()) return;
      if (
        docChanged ||
        (selectionSet &&
          transactions.some(
            (tr) => tr.isUserEvent("select.reveal") || tr.isUserEvent("select.restore"),
          ))
      )
        finishSelectionDrag(view);
    }),
    Prec.lowest(
      EditorView.inputHandler.of((view, from, to, text, insert) => {
        const { selection } = view.state;
        if (
          !attached() ||
          hasPreedit(view) ||
          selection.ranges.length !== 1 ||
          from <= selection.main.from ||
          to !== selection.main.to ||
          from >= to
        )
          return false;
        // Scope the diff to the default transaction, preserving other input
        // handlers and running Mod filters just once.
        let tr: Transaction;
        nativeDiff = { state: view.state, from, to, insert: text };
        try {
          tr = insert();
        } finally {
          nativeDiff = undefined;
        }
        view.dispatch(tr);
        return true;
      }),
    ),
    Prec.lowest(
      EditorState.transactionFilter.of((tr) => {
        const diff = nativeDiff;
        if (
          !diff ||
          diff.state !== tr.startState ||
          tr.annotation(Transaction.userEvent) !== "input.type" ||
          tr.effects.length ||
          !tr.newSelection.main.empty ||
          tr.newSelection.main.head !== diff.from + diff.insert.length
        )
          return tr;
        const { from, to } = tr.startState.selection.main;
        let expanded = false;
        let count = 0;
        tr.changes.iterChanges((start, stop, _a, _b, inserted) => {
          count++;
          expanded =
            start === from &&
            stop === to &&
            inserted.toString() === tr.startState.sliceDoc(from, diff.from) + diff.insert;
        });
        if (count !== 1 || !expanded) return tr;
        return {
          changes: { from: diff.from, to: diff.to, insert: diff.insert },
          selection: tr.newSelection,
          scrollIntoView: tr.scrollIntoView,
          userEvent: "input.type",
          annotations: isolateHistory.of("full"),
        };
      }),
    ),
  ];
}
