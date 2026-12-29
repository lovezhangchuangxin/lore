import type { EditorState, StateEffect, Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

import { createCompositionEvents, type SelectionEnd } from "./events";
import {
  reconcileSelection,
  compositionHistory,
  compositionInput,
  historyOverride,
  nativeComposition,
  preeditHistoryReset,
  replacementHistory,
  replacementSelection,
} from "./history";

interface CompositionHost {
  view(): EditorView | null;
  documentId(): string | null;
  onDiscardPreedit?(): void;
  cancelPreedit(): void;
  publish(view: EditorView): void;
  settled(view: EditorView): void;
}

interface Snapshot {
  readonly documentId: string | null;
  readonly state: EditorState;
}

/** Own the interval from the first preedit through the last DOM change.
 * The active snapshot can be discarded. A confirmed edit may still need a
 * frame to settle, and must be published before an immediate tab switch. */
export function createCompositionSession(host: CompositionHost) {
  let active: Snapshot | null = null;
  let pendingSelection: (Snapshot & { result: SelectionEnd }) | null = null;
  const pending = new Set<Promise<void>>();
  const waiters = new Set<() => void>();

  function isComposing() {
    const view = host.view();
    return !!active || pending.size > 0 || !!view?.composing || !!view?.compositionStarted;
  }

  function settle() {
    if (!waiters.size || isComposing()) return;
    for (const done of waiters) done();
    waiters.clear();
  }

  function whenSettled() {
    if (!isComposing()) return Promise.resolve();
    return new Promise<void>((resolve) => waiters.add(resolve));
  }

  // Exiting may wait for a confirmed edit, never for an unfinished preedit.
  async function flush() {
    while (pending.size) await Promise.all(pending);
    const view = host.view();
    if (view && !active && !view.composing) host.publish(view);
    settle();
  }

  function finish(view: EditorView, before: Snapshot, result?: SelectionEnd) {
    if (result && !before.state.selection.main.empty) {
      const restore = reconcileSelection(view.state, before.state, result);
      if (restore) view.dispatch(restore);
      else pendingSelection = { ...before, result };
    }
    queueMicrotask(() => {
      if (
        host.view() !== view ||
        host.documentId() !== before.documentId ||
        active ||
        view.compositionStarted
      )
        return;
      const reset = preeditHistoryReset(view.state, before.state);
      if (reset.length) view.dispatch(reset);
    });
  }

  const events = createCompositionEvents({
    start(view) {
      if (host.view() !== view || active) return;
      pendingSelection = null;
      active = { documentId: host.documentId(), state: view.state };
    },
    cancel(view) {
      if (host.view() === view && active) host.cancelPreedit();
    },
    end(view, finalTextReady, result) {
      if (host.view() !== view) return;
      const id = host.documentId();
      const current = () => host.view() === view && host.documentId() === id;
      const publish = () => {
        if (current() && !active && !view.composing) host.publish(view);
      };
      let done!: () => void;
      const task = new Promise<void>((resolve) => {
        done = resolve;
      });
      pending.add(task);
      const before = active;
      active = null;
      if (before) finish(view, before, result);
      const selection = pendingSelection;
      if (finalTextReady) publish();
      // Some DOM inputs replace the preedit on the following frame. Check
      // again even after a synchronous commit. The host ignores duplicates.
      window.requestAnimationFrame(() => {
        window.setTimeout(() => {
          try {
            if (pendingSelection === selection) pendingSelection = null;
            publish();
          } finally {
            pending.delete(task);
            settle();
            done();
            if (current() && !isComposing()) host.settled(view);
          }
        }, 0);
      });
    },
  });

  /** Append corrections to the same view update as the input. Listeners
   * must never see a provisional selection deletion or a stale redo caret. */
  function corrections(last: Transaction, view: EditorView): readonly Transaction[] {
    if (host.view() !== view) return [];
    if (active) return preeditHistoryReset(last.state, active.state);
    if (pendingSelection && pendingSelection.documentId === host.documentId()) {
      const { state: before, result } = pendingSelection;
      pendingSelection = null;
      const restore =
        last.isUserEvent("input.type.compose") && reconcileSelection(last.state, before, result);
      if (restore) return [restore, ...preeditHistoryReset(restore.state, before)];
    }
    if (view.composing || view.compositionStarted) return [];
    const selection = replacementSelection(last);
    return selection ? [selection] : [];
  }

  function discard(): EditorState | undefined {
    const before = active;
    active = null;
    if (before) host.onDiscardPreedit?.();
    return before?.documentId === host.documentId() ? before.state : undefined;
  }

  return {
    extensions: [
      nativeComposition.of(() => active?.state),
      compositionInput,
      compositionHistory,
      replacementHistory,
      historyOverride.of([]),
      events.domHandlers,
    ],
    get active() {
      return active !== null;
    },
    isComposing,
    whenSettled,
    settle,
    flush,
    corrections,
    discard,
    sync: events.sync,
    beforeReadOnly(view: EditorView) {
      if (pending.size) events.beforeReadOnly(view);
    },
    reconfigure(effect: StateEffect<unknown>) {
      if (active) active = { ...active, state: active.state.update({ effects: effect }).state };
    },
    detach() {
      active = pendingSelection = null;
      events.detach();
    },
  };
}
