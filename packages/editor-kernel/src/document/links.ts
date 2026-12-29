import { Prec, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { decodeHTMLStrict } from "entities";

import { hasPreedit } from "../composition/history";
import { editorReadOnly } from "../presentation";
import { lookupReference } from "./references";
import { labelText } from "./labels";

/** Only explicit, local references are handed to the host. The WebView never
 * navigates to a URL found in a Markdown file. */
export interface DocumentResources {
  readImage?(path: string, needed: () => boolean): Promise<string | null>;
  imageRevision?(path: string): number;
  openDocument?(path: string): void;
}

export function resolveRelativePath(documentId: string, url: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(url.split(/[?#]/, 1)[0] ?? "");
  } catch {
    return null;
  }
  if (!path || path.startsWith("/") || /[:\\]/.test(path)) return null;
  const segments = documentId.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "..") {
      if (segments.pop() === undefined) return null;
    } else if (part && part !== ".") {
      if (part.startsWith(".")) return null;
      segments.push(part);
    }
  }
  return segments.join("/") || null;
}

export function linkInfo(view: EditorView, node: SyntaxNode) {
  const { state } = view;
  const [open, close, paren] = node.getChildren("LinkMark");
  if (!open || !close) return null;
  const label = labelText(state.doc, node, open.to, close.from);
  const target = node.getChild("URL");
  const ref = node.getChild("LinkLabel");
  const name = ref ? labelText(state.doc, ref) : "";
  const raw = target
    ? state.sliceDoc(target.from, target.to)
    : paren
      ? ""
      : lookupReference(view, name || label);
  if (raw === undefined) return null;
  const url = decodeHTMLStrict(raw.replace(/^<(.*)>$/, "$1").replace(/\\([\p{P}\p{S}])/gu, "$1"));
  return { from: open.to, to: close.from, label, url };
}

export function documentLinks(resources: DocumentResources): Extension {
  function follow(event: MouseEvent | KeyboardEvent, view: EditorView) {
    if (!(event.target instanceof Element) || hasPreedit(view)) return false;
    const path = event.target.closest<HTMLElement>(".cm-md-link")?.dataset.lorePath;
    if (!path || !resources.openDocument) return false;
    if (
      event instanceof MouseEvent &&
      !event.ctrlKey &&
      !event.metaKey &&
      !editorReadOnly(view.state)
    )
      return false;
    resources.openDocument(path);
    return true;
  }
  // A focused inline link sits inside contentDOM. Keep its keystrokes out of
  // the editor keymaps, which still target the previous text selection.
  return Prec.highest(
    EditorView.domEventHandlers({
      mousedown(event, view) {
        // The editor would otherwise move the caret, unfold a table row and
        // remove the link before its matching click reaches the handler.
        return (
          event.button === 0 &&
          (event.metaKey || event.ctrlKey) &&
          !hasPreedit(view) &&
          event.target instanceof Element &&
          !!event.target.closest(".cm-md-link[data-lore-path]")
        );
      },
      click: follow,
      keydown(event, view) {
        if (
          !(event.target instanceof Element) ||
          !event.target.closest(".cm-md-link[data-lore-path]")
        )
          return false;
        if (event.isComposing || hasPreedit(view)) return false;
        if (event.key === "Enter") return follow(event, view);
        if (event.key === "Escape") {
          view.focus();
          return true;
        }
        return event.key !== "Tab";
      },
    }),
  );
}
