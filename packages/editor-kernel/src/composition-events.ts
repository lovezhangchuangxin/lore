import { EditorView } from "@codemirror/view";

import { requestDecorationRebuild } from "./decorations";

interface CompositionHandlers {
  start(view: EditorView): void;
  end(view: EditorView, fromEditContext: boolean): void;
}

/** Android WebView can deliver composition events directly to EditContext.
 * Those events never bubble to the editor DOM. CodeMirror creates its input
 * context after initializing view plugins, and may attach or remove it
 * later when an extension changes EditorView.editable. */
export function createCompositionEvents(handlers: CompositionHandlers) {
  let binding: { context: EventTarget; disconnect(): void } | undefined;

  function end(view: EditorView, fromEditContext: boolean) {
    handlers.end(view, fromEditContext);
    // A commit may not change the document again. Rebuild decorations that
    // were only mapped while the IME was displaying preedit text.
    window.setTimeout(() => {
      if (view.dom.isConnected) requestDecorationRebuild(view);
    }, 0);
  }

  const domHandlers = EditorView.domEventHandlers({
    compositionstart(_event, view) {
      handlers.start(view);
    },
    compositionend(_event, view) {
      end(view, false);
    },
  });

  function sync(view: EditorView) {
    const { editContext } = view.contentDOM as HTMLElement & { editContext?: EventTarget | null };
    if (binding?.context === (editContext ?? undefined)) return;
    detach();
    if (!editContext) return;
    const start = () => handlers.start(view);
    const finish = () => end(view, true);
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
    binding?.disconnect();
    binding = undefined;
  }

  return { domHandlers, sync, detach };
}
