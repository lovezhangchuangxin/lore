import { EditorView } from "@codemirror/view";
import { onTestFinished, vi } from "vitest";

import { createEditorCore, type EditorCore, type EditorCoreOptions } from "../../core";

export const A = "示例书/正文/第1章.md";
export const B = "示例书/正文/第2章.md";

export function setup(resources?: EditorCoreOptions["resources"]) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const onDocumentChange = vi.fn<EditorCoreOptions["onDocumentChange"]>();
  const onDiscardPreedit = vi.fn();
  const core = createEditorCore({ onDocumentChange, onDiscardPreedit, resources });
  onTestFinished(() => {
    core.unmount();
    parent.remove();
  });
  return { parent, core, changes: onDocumentChange.mock.calls, onDocumentChange, onDiscardPreedit };
}

export function viewOf(parent: HTMLElement): EditorView {
  const dom = parent.querySelector(".cm-editor");
  if (!(dom instanceof HTMLElement)) {
    throw new Error("editor view is not mounted");
  }
  const view = EditorView.findFromDOM(dom);
  if (view === null) {
    throw new Error("CodeMirror view not found for .cm-editor");
  }
  return view;
}

export function append(core: EditorCore, insert: string): void {
  core.dispatch({
    changes: { from: core.getText(core.getSelection()?.documentId ?? "").length, insert },
  });
}
