import { EditorView } from "@codemirror/view";

import { requestDecorationRebuild } from "../decorations";
import { createEditContextInput } from "./edit-context";

// With no EditContext, Android may queue the last mutation (including a
// synthetic Backspace) until the next frame. Drain only that pending DOM
// work while the clean snapshot and table insertion point are still live.
// CM 6.44 has no public synchronous flush. Keep this access local, optional
// and covered by the Android DOM integration tests when updating CM.
function flushLastMutation(view: EditorView) {
  const { observer } = view as unknown as {
    observer?: { delayedFlush?: number; forceFlush?(): void };
  };
  if (!observer?.forceFlush || (observer.delayedFlush ?? -1) < 0) return false;
  observer.forceFlush();
  return true;
}

export type SelectionEnd =
  | { kind: "cancel"; deletedPreedit: boolean }
  | { kind: "commit"; text: string };

interface CompositionHandlers {
  start(view: EditorView): void;
  end(view: EditorView, finalTextReady: boolean, selection?: SelectionEnd): void;
  cancel(view: EditorView): void;
}

/** Android WebView can deliver composition events directly to EditContext.
 * Those events never bubble to the editor DOM. CodeMirror creates its input
 * context after initializing view plugins, and may attach or remove it
 * later when an extension changes EditorView.editable. */
export function createCompositionEvents(handlers: CompositionHandlers) {
  let binding: { context: EventTarget; disconnect(): void } | undefined;

  // CM skips its key handlers during preedit. Capture physical candidate
  // keys first, as the following insertText can report isComposing=false.
  let domInput: AbortController | undefined;
  let candidateKey = false;
  let deletedPreedit = false;
  let insertedCandidate: string | null = null;
  let escapeDown = false;
  function keyDown(event: KeyboardEvent) {
    candidateKey = event.isComposing;
    // A normal Escape belongs to the unfinished edit, not the outer panel.
    escapeDown = event.key === "Escape" && !event.isComposing;
    if (escapeDown && event.keyCode !== 229) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  function keyUp(event: KeyboardEvent, view: EditorView) {
    // WKWebView may repeatedly start preedit without sending compositionend.
    // Let the IME process even a 229 keydown. Only drop a stranded session
    // if Escape was released outside composition and the same session survived.
    const cancel =
      escapeDown && event.key === "Escape" && !event.isComposing && event.keyCode !== 229;
    candidateKey = escapeDown = false;
    if (cancel) handlers.cancel(view);
  }
  function stopKeys() {
    domInput?.abort();
    domInput = undefined;
    candidateKey = false;
    deletedPreedit = false;
    insertedCandidate = null;
    escapeDown = false;
  }

  function end(view: EditorView, finalTextReady: boolean, event: Event) {
    const data = "data" in event ? event.data : null;
    let selection: SelectionEnd | undefined;
    if (data === "") selection = { kind: "cancel", deletedPreedit };
    else if (insertedCandidate && data === insertedCandidate)
      selection = { kind: "commit", text: insertedCandidate };
    stopKeys();
    handlers.end(view, finalTextReady, selection);
    // A commit may not change the document again. Rebuild decorations that
    // were only mapped while the IME was displaying preedit text.
    window.setTimeout(() => {
      if (view.dom.isConnected) requestDecorationRebuild(view);
    }, 0);
  }

  const domHandlers = [
    createEditContextInput(() => !!binding),
    // Observe before the built-in handler removes a cross-line selection.
    EditorView.domEventObservers({
      compositionstart(_event, view) {
        escapeDown = false;
        if (!binding && !domInput) {
          domInput = new AbortController();
          const options = { capture: true, signal: domInput.signal };
          view.contentDOM.addEventListener("keydown", keyDown, options);
          view.contentDOM.addEventListener("keyup", (event) => keyUp(event, view), options);
        }
        handlers.start(view);
      },
    }),
    EditorView.domEventHandlers({
      input(event, view) {
        // macOS WebKit can commit Pinyin (or a dead key) as plain insertText
        // without compositionend. Wait for the mutation that replaces preedit:
        // ending at beforeinput leaves the Pinyin as a separate undo step.
        const active = domInput;
        if (active) {
          // Only WebKit's delete/insert pair can leave a placeholder after a commit.
          insertedCandidate =
            deletedPreedit && event.inputType === "insertFromComposition" ? event.data : null;
          deletedPreedit = event.inputType === "deleteCompositionText";
        }
        if (active && !candidateKey && event.inputType === "insertText" && !event.isComposing) {
          queueMicrotask(() => {
            if (domInput !== active) return;
            flushLastMutation(view);
            end(view, true, event);
          });
        }
      },
      compositionend(event, view) {
        // Desktop DOM often already delivered the candidate. Trust only a
        // non-empty commit that matches the text immediately before the caret.
        // Cancellation and a final DOM mutation may still arrive out of order.
        const flushed = !binding && flushLastMutation(view);
        const { data } = event;
        const { head } = view.state.selection.main;
        const committed =
          !!data && head >= data.length && view.state.sliceDoc(head - data.length, head) === data;
        end(view, flushed || committed, event);
      },
    }),
  ];

  function sync(view: EditorView) {
    const { editContext } = view.contentDOM as HTMLElement & { editContext?: EventTarget | null };
    if (binding?.context === (editContext ?? undefined)) return;
    detach();
    if (!editContext) return;
    const start = () => handlers.start(view);
    const finish = (event: Event) => end(view, true, event);
    editContext.addEventListener("compositionstart", start);
    editContext.addEventListener("compositionend", finish);
    binding = {
      context: editContext,
      disconnect() {
        editContext.removeEventListener("compositionstart", start);
        editContext.removeEventListener("compositionend", finish);
      },
    };
  }

  function detach() {
    stopKeys();
    binding?.disconnect();
    binding = undefined;
  }

  // Android can emit textformatupdate synchronously when detaching a focused
  // EditContext. Release native focus before CM starts the read-only update.
  function beforeReadOnly(view: EditorView) {
    if (binding && view.hasFocus) view.contentDOM.blur();
  }

  return { domHandlers, sync, detach, beforeReadOnly };
}
