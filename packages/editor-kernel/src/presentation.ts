import { Facet, Prec, EditorState, type Extension } from "@codemirror/state";
import { defaultKeymap, historyKeymap, selectAll } from "@codemirror/commands";
import { EditorView, ViewPlugin, drawSelection, keymap } from "@codemirror/view";

import { keyboardCover } from "./viewport";

export type EditorPresentation = "formatted" | "source" | "reading";

export const editorPresentation = Facet.define<EditorPresentation, EditorPresentation>({
  combine: (modes) => modes[0] ?? "formatted",
});

/** Mods can lock keyboard input or mark the state read-only. Respect both
 * without making either CodeMirror facet depend on the other. */
export function editorReadOnly(state: EditorState): boolean {
  return state.readOnly || !state.facet(EditorView.editable);
}

const editingKeys = [...defaultKeymap, ...historyKeymap];
const lockedKeys = [{ key: "Mod-a", run: selectAll }];

// A tap can move the browser's invisible caret in a non-editable WebView.
// Keep the typing position until there is an actual selection to copy or clear.
const readingSelection = EditorState.transactionFilter.of((tr) =>
  tr.isUserEvent("select.pointer") && tr.selection?.main.empty && tr.startState.selection.main.empty
    ? []
    : tr,
);

// CM can defer Android Enter/Backspace until the next frame. Cancel them
// before the browser navigates back or the user unlocks the editor. Let
// focused links handle Enter and keep embedded controls independent.
const protectLockedContent = ViewPlugin.define((view) => {
  function guard(event: KeyboardEvent) {
    if (
      event.target === view.contentDOM &&
      (event.key === "Backspace" || event.key === "Enter") &&
      editorReadOnly(view.state)
    )
      event.preventDefault();
  }
  view.contentDOM.addEventListener("keydown", guard, true);
  return { destroy: () => view.contentDOM.removeEventListener("keydown", guard, true) };
});

// Measure once per frame, including late line wraps as images and fonts load.
// Keep progress local to the scroller, without reactive updates while reading.
const readingProgress = ViewPlugin.define((view) => {
  const measure = {
    key: view.scrollDOM,
    read({ scrollDOM }: EditorView) {
      const distance = scrollDOM.scrollHeight - scrollDOM.clientHeight;
      return distance > 0 ? Math.max(0, Math.min(1, scrollDOM.scrollTop / distance)) : 0;
    },
    write(value: number) {
      view.dom.style.setProperty("--lore-read-progress", String(value));
    },
  };
  const schedule = () => view.requestMeasure(measure);
  view.scrollDOM.addEventListener("scroll", schedule, { passive: true });
  schedule();
  return {
    update(update) {
      if (update.geometryChanged || update.docChanged) schedule();
    },
    destroy() {
      view.scrollDOM.removeEventListener("scroll", schedule);
      view.dom.style.removeProperty("--lore-read-progress");
    },
  };
});

export function presentationExtension(mode: EditorPresentation): Extension {
  return [
    editorPresentation.of(mode),
    protectLockedContent,
    EditorView.editorAttributes.of({ "data-lore-presentation": mode }),
    EditorView.contentAttributes.of({
      "aria-label":
        mode === "reading" ? "阅读模式" : mode === "source" ? "Markdown 源码" : "正文编辑区",
      ...(mode === "reading" ? { tabindex: "0" } : {}),
    }),
    mode === "reading"
      ? Prec.highest([
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          readingSelection,
          keymap.of(lockedKeys),
        ])
      : [
          drawSelection(),
          EditorView.coveredMargins.of(keyboardCover),
          keymap.compute([EditorState.readOnly, EditorView.editable], (state) =>
            editorReadOnly(state) ? lockedKeys : editingKeys,
          ),
        ],
    mode === "source" ? Prec.high(sourceTheme) : readingProgress,
  ];
}

export const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--lore-fg, #191c1e)",
    backgroundColor: "transparent",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    overflow: "auto",
    overscrollBehavior: "var(--lore-overscroll, none)",
    WebkitTextSizeAdjust: "100%",
  },
  ".cm-content": {
    width: "100%",
    margin: "0 auto",
    boxSizing: "border-box",
    caretColor: "var(--lore-caret, currentColor)",
  },
  ".cm-line": { padding: "0" },
  "&:not([data-lore-presentation=source])::after": {
    content: '""',
    position: "absolute",
    inset: "0 0 auto",
    height: "2px",
    backgroundColor: "var(--lore-primary, #37618e)",
    opacity: "0.7",
    transform: "scaleX(var(--lore-read-progress, 0))",
    transformOrigin: "left",
    pointerEvents: "none",
    zIndex: "2",
  },
  "&[data-lore-presentation=reading] .cm-content": { cursor: "text" },
  "&[data-lore-presentation=reading] .cm-content:focus-visible": { outline: "none" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
    {
      backgroundColor: "var(--lore-selection, rgba(55, 97, 142, 0.28))",
    },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--lore-caret, currentColor)" },
  // Replaced images create line breaks even between quotes and a CJK word.
  // Keep the browser's caret buffers in the DOM at their static positions.
  ".cm-folded-inline .cm-widgetBuffer": { position: "absolute" },
  ".cm-syntax-marker": {
    color: "var(--lore-muted, #72777f)",
    fontWeight: "400",
    fontStyle: "normal",
  },
});

const sourceTheme = EditorView.theme({
  "&": { fontSize: "14px" },
  ".cm-scroller": {
    fontFamily: 'ui-monospace, "SF Mono", Consolas, monospace',
    lineHeight: "1.65",
    letterSpacing: "0",
  },
  ".cm-content": {
    maxWidth: "900px",
    padding: "clamp(22px, 4cqi, 40px) clamp(18px, 6cqi, 54px) 100px",
  },
});
