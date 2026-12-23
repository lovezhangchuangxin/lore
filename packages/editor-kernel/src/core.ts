import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  Annotation,
  Compartment,
  EditorState,
  Transaction,
  type Extension,
  type TransactionSpec,
} from "@codemirror/state";
import { Decoration, EditorView, drawSelection, keymap, type ViewUpdate } from "@codemirror/view";
import type {
  EditorBackend,
  EditorDecorationProvider,
  EditorExtensionEntry,
  EditorScrollOptions,
  EditorSelectionInfo,
  EditorViewKind,
} from "@loreapp/mod-api";

import { chapterExtensions, chapterSyntaxProvider } from "./chapter";
import { createDecorationAggregator, requestDecorationRebuild } from "./decorations";
import type { DecorationSource } from "./decorations";

const externalContent = Annotation.define<boolean>();

/** `view.scrollSnapshot()` result: a scroll position to restore for the same document. */
type ScrollSnapshot = ReturnType<EditorView["scrollSnapshot"]>;

export interface EditorCoreOptions {
  /** A transaction changed a document's text (not for `setContent`). */
  onDocumentChange(id: string, text: string): void;
}

/**
 * The single CodeMirror view plus one `EditorState` per open document
 * (ADR-0012). Implements `EditorBackend` for the kernel's editor service.
 */
export interface EditorCore extends EditorBackend {
  /** Create the view inside `parent`; documents opened earlier appear right away. */
  mount(parent: HTMLElement): void;
  /** Destroy the view. Document states are kept for the next mount. */
  unmount(): void;
  /** Current text of an open document, or `""`. */
  getText(id: string): string;
  hasFocus(): boolean;
  /** End an in-progress IME composition, e.g. when the window loses key. */
  blurContent(): void;
}

interface DocEntry {
  state: EditorState;
  kind: EditorViewKind;
  /** Scroll position to restore when the document is shown again. */
  scroll: ScrollSnapshot | null;
}

interface ViewConfig {
  readonly extensions: readonly Extension[];
  readonly providers: readonly EditorDecorationProvider[];
}

/** Per-kind editor configuration; the document view plugs in here. */
const VIEW_CONFIG: Record<EditorViewKind, ViewConfig> = {
  chapter: { extensions: [chapterExtensions], providers: [chapterSyntaxProvider] },
  document: { extensions: [], providers: [] },
};

const VIEW_KINDS = Object.keys(VIEW_CONFIG) as EditorViewKind[];

function checkExtension(extension: Extension): void {
  // Resolving an extension set rejects values CodeMirror does not know,
  // including anything built against a second copy of `@codemirror/state`.
  EditorState.create({ extensions: [extension] });
}

export function createEditorCore(options: EditorCoreOptions): EditorCore {
  const modCompartment = new Compartment();
  const docs = new Map<string, DocEntry>();
  const selectionListeners = new Set<(info: EditorSelectionInfo | null) => void>();
  let extensionEntries: readonly EditorExtensionEntry[] = [];
  let modProviders: readonly EditorDecorationProvider[] = [];
  let view: EditorView | null = null;
  let activeId: string | null = null;

  const source: DecorationSource = {
    providers: () => {
      const entry = activeId === null ? undefined : docs.get(activeId);
      return [...(entry ? VIEW_CONFIG[entry.kind].providers : []), ...modProviders];
    },
    documentId: () => activeId,
    kind: () => (activeId === null ? undefined : docs.get(activeId)?.kind) ?? "chapter",
  };

  const baseExtensions: Extension[] = [
    history({ minDepth: 200 }),
    drawSelection(),
    EditorView.lineWrapping,
    keymap.of([...defaultKeymap, ...historyKeymap]),
    createDecorationAggregator(source),
    EditorView.updateListener.of(handleUpdate),
  ];

  function modExtensionsFor(kind: EditorViewKind): Extension {
    return extensionEntries
      .filter((entry) => entry.kind === undefined || entry.kind === kind)
      .map((entry) => entry.extension);
  }

  function createState(text: string, kind: EditorViewKind): EditorState {
    const create = (mod: Extension): EditorState =>
      EditorState.create({
        doc: text,
        // Start at the end of the chapter, where the author continues writing;
        // this also keeps the first-line title marker hidden.
        selection: { anchor: text.length },
        extensions: [...baseExtensions, ...VIEW_CONFIG[kind].extensions, mod],
      });
    try {
      return create(modCompartment.of(modExtensionsFor(kind)));
    } catch (error) {
      // Last resort: a Mod extension that slipped past the checks must not
      // keep the document from opening at all.
      console.error("[lore:editor] opening without Mod extensions", error);
      return create(modCompartment.of([]));
    }
  }

  function selection(): EditorSelectionInfo | null {
    if (view === null || activeId === null) {
      return null;
    }
    const main = view.state.selection.main;
    return { documentId: activeId, from: main.from, to: main.to };
  }

  function handleUpdate(update: ViewUpdate): void {
    const entry = activeId === null ? undefined : docs.get(activeId);
    if (activeId === null || entry === undefined) {
      return;
    }
    entry.state = update.state;
    if (update.docChanged && !update.transactions.some((tr) => tr.annotation(externalContent))) {
      options.onDocumentChange(activeId, update.state.doc.toString());
    }
    if (update.selectionSet || update.docChanged) {
      const info = selection();
      for (const listener of Array.from(selectionListeners)) {
        try {
          listener(info);
        } catch (error) {
          console.error("[lore:editor] selection listener failed", error);
        }
      }
    }
  }

  /** Remember the on-screen state of `id` before another document is shown or the view goes away. */
  function stash(id: string | null): void {
    const entry = id === null ? undefined : docs.get(id);
    if (entry === undefined || view === null) {
      return;
    }
    entry.state = view.state;
    entry.scroll = view.scrollSnapshot();
  }

  function mount(parent: HTMLElement): void {
    if (view !== null) {
      return;
    }
    if (activeId === null && docs.size === 1) {
      // A single open document is the one to show even if it was never activated.
      activeId = docs.keys().next().value ?? null;
    }
    const entry = activeId === null ? undefined : docs.get(activeId);
    view = new EditorView({ state: entry?.state ?? createState("", "chapter"), parent });
    if (entry?.scroll) {
      // Back after an unmount: the scroll position stashed then is still valid.
      view.dispatch({ effects: entry.scroll });
    }
  }

  function unmount(): void {
    if (view === null) {
      return;
    }
    stash(activeId);
    view.destroy();
    view = null;
  }

  /** Replace the view with a fresh one showing `state`, wherever `setState` is not safe. */
  function recreateView(state: EditorState): void {
    const parent = view?.dom.parentElement ?? null;
    view?.destroy();
    view = parent === null ? null : new EditorView({ state, parent });
  }

  function openDocument(id: string, text: string, kind: EditorViewKind = "chapter"): void {
    // `open` means the kernel has just read this document, so an entry already
    // present under this path is stale (left over from another vault) and must
    // never be shown or edited again.
    const wasEmpty = activeId === null;
    const wasShowing = activeId === id;
    docs.set(id, { state: createState(text, kind), kind, scroll: null });
    if (view !== null && (wasEmpty || wasShowing)) {
      activeId = id;
      const state = docs.get(id)?.state ?? view.state;
      // Same guard as `showDocument`: `setState` has none for a composition.
      if (view.composing) {
        recreateView(state);
      } else {
        view.setState(state);
      }
    }
  }

  function showDocument(id: string): void {
    const entry = docs.get(id);
    if (entry === undefined) {
      return;
    }
    const previous = activeId;
    activeId = id;
    if (view === null || previous === id) {
      return;
    }
    stash(previous);
    // The snapshot records where the document left off; restore it afterwards.
    const scroll = entry.scroll;
    if (view.composing || scroll === null) {
      // `setState` has no guard for an in-progress IME composition. It also
      // keeps the scroller's offset and lets the browser reveal the caret, so
      // a document shown for the first time would land anywhere but its start.
      // Recreate the view instead: the tab-switch path verified on devices so
      // far, and a fresh view opens at the top.
      recreateView(entry.state);
      if (view !== null && scroll !== null) {
        view.dispatch({ effects: scroll });
      }
      return;
    }
    view.setState(entry.state);
    view.dispatch({ effects: scroll });
  }

  function closeDocument(id: string): void {
    docs.delete(id);
    if (activeId === id) {
      activeId = null;
    }
  }

  function setContent(id: string, text: string): void {
    const entry = docs.get(id);
    if (entry === undefined || entry.state.doc.toString() === text) {
      return;
    }
    const changes = { from: 0, to: entry.state.doc.length, insert: text };
    const annotations = [externalContent.of(true), Transaction.addToHistory.of(false)];
    if (view !== null && activeId === id) {
      view.dispatch({ changes, annotations });
    } else {
      entry.state = entry.state.update({ changes, annotations }).state;
    }
  }

  function setExtensions(entries: readonly EditorExtensionEntry[]): void {
    // Each kind's set must load as a whole, e.g. a `Compartment` may appear
    // only once; otherwise the previous set stays in place.
    for (const kind of VIEW_KINDS) {
      checkExtension(
        entries
          .filter((entry) => entry.kind === undefined || entry.kind === kind)
          .map((entry) => entry.extension),
      );
    }
    extensionEntries = [...entries];
    for (const [id, entry] of docs) {
      const effect = modCompartment.reconfigure(modExtensionsFor(entry.kind));
      if (view !== null && id === activeId) {
        view.dispatch({ effects: effect });
      } else {
        entry.state = entry.state.update({ effects: effect }).state;
      }
    }
  }

  function setDecorationProviders(providers: readonly EditorDecorationProvider[]): void {
    modProviders = [...providers];
    invalidateDecorations();
  }

  function invalidateDecorations(): void {
    if (view !== null && activeId !== null) {
      requestDecorationRebuild(view);
    }
  }

  function onSelectionChange(listener: (info: EditorSelectionInfo | null) => void): () => void {
    selectionListeners.add(listener);
    return () => {
      selectionListeners.delete(listener);
    };
  }

  function dispatch(spec: TransactionSpec): void {
    if (view !== null && activeId !== null) {
      view.dispatch(spec);
    }
  }

  function scrollTo(position: number, scrollOptions?: EditorScrollOptions): void {
    if (view !== null && activeId !== null) {
      view.dispatch({ effects: EditorView.scrollIntoView(position, scrollOptions) });
    }
  }

  return {
    mount,
    unmount,
    getText(id) {
      return docs.get(id)?.state.doc.toString() ?? "";
    },
    hasFocus() {
      return view !== null && (view.hasFocus || view.dom.contains(document.activeElement));
    },
    blurContent() {
      view?.contentDOM.blur();
    },
    openDocument,
    showDocument,
    closeDocument,
    setContent,
    checkExtension,
    // The editor silently skips what it cannot draw; the kernel asks so it can tell the Mod.
    isDecoration: (value: unknown) => value instanceof Decoration,
    setExtensions,
    setDecorationProviders,
    invalidateDecorations,
    onSelectionChange,
    getSelection: selection,
    dispatch,
    scrollTo,
    focus() {
      view?.focus();
    },
  };
}
