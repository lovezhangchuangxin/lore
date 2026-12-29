import { history, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import {
  Annotation,
  EditorState,
  Prec,
  Transaction,
  type Extension,
  type TransactionSpec,
} from "@codemirror/state";
import { Decoration, EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import type {
  EditorBackend,
  EditorDecorationProvider,
  EditorExtensionEntry,
  EditorReaderHandle,
  EditorReaderOptions,
  EditorScrollAnchor,
  EditorScrollOptions,
  EditorSelectionInfo,
  EditorViewKind,
} from "@loreapp/mod-api";

import { emphasisTransaction, type Emphasis } from "./formatting";
import { createEditorConfiguration, checkExtension } from "./configuration";
import { finishTableComposition } from "./document/table";
import type { DocumentResources } from "./document/links";
import { createCompositionSession } from "./composition/session";
import { hasPreedit } from "./composition/history";
import { createEditorLayout } from "./layout";
import { createDecorationAggregator, requestDecorationRebuild } from "./decorations";
import type { DecorationSource } from "./decorations";
import {
  editorPresentation,
  editorReadOnly,
  editorTheme,
  type EditorPresentation,
} from "./presentation";
import {
  bookmark,
  bookmarks,
  restoreBookmark,
  revealRange,
  externalContent as invalidateBookmarks,
  type EditorBookmark,
} from "./navigation";
import { createFind, type EditorFind } from "./search/find";
import { automaticCaret, placeCaret, visibleEditingPosition, type SavedScroll } from "./viewport";
import { createReader, followAnchor, scrollAnchorOf, type Reader } from "./reader";

const externalContent = Annotation.define<boolean>();

export interface EditorCoreOptions {
  readonly resources?: DocumentResources;
  readonly onDiscardPreedit?: () => void;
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
  isReadOnly(): boolean;
  /** Release focus and discard the unconfirmed preedit. */
  blurContent(): void;
  /** Publish confirmed text before exit without waiting for the next candidate. */
  flushPendingChanges(): Promise<void>;
  /** Automatic reload must wait through preedit and final DOM reconciliation. */
  isComposing(): boolean;
  /** Resolve after commit or cancellation, including late DOM changes. */
  whenCompositionSettled(): Promise<void>;
  revealSelection(): void;
  readonly find: EditorFind;
  captureLocation(): EditorBookmark | null;
  restoreLocation(point: EditorBookmark): boolean;
  revealRange(from: number, to?: number): boolean;
  /** Reflow chapter text once the input method has settled. */
  applyTypography(vars: Readonly<Record<string, string>>): void;
  /** Switch the mounted editor between formatted editing, Markdown and reading. */
  setPresentation(mode: EditorPresentation): void;
  /** Change valid inline Markdown without leaving the formatted editor. */
  toggleEmphasis(format: Emphasis): boolean;
  /** The same per-document history as the keyboard shortcuts. */
  canChangeHistory(action: "undo" | "redo"): boolean;
  changeHistory(action: "undo" | "redo"): boolean;
}

interface DocEntry {
  state: EditorState;
  kind: EditorViewKind;
  /** Scroll position to restore when the document is shown again. */
  scroll: SavedScroll | null;
  /** Last text sent to the kernel, so reconciliation never reports duplicates. */
  reportedText: string;
}

interface DiscardedComposition {
  readonly state: EditorState;
  readonly scroll: SavedScroll;
}

// Unlike a transaction, setState does not update the EditContext attachment.
function canSetState(view: EditorView, next: EditorState): boolean {
  return (
    !view.composing &&
    !view.compositionStarted &&
    view.state.facet(EditorView.editable) === next.facet(EditorView.editable)
  );
}

export function createEditorCore(options: EditorCoreOptions): EditorCore {
  const config = createEditorConfiguration(options.resources);
  const docs = new Map<string, DocEntry>();
  const selectionListeners = new Set<(info: EditorSelectionInfo | null) => void>();
  let modProviders: readonly EditorDecorationProvider[] = [];
  let view: EditorView | null = null;
  let activeId: string | null = null;
  let presentation: EditorPresentation = "formatted";
  // Read-only mirrors a Mod asked for; the kernel service tells them what to show.
  const readers = new Set<Reader>();
  let syncFrame = 0;

  /** Mirrors show the block the editor shows at its top, as far into it. */
  function syncReaders(): void {
    syncFrame = 0;
    if (readers.size === 0 || view === null || activeId === null) return;
    const anchor = scrollAnchorOf(view);
    for (const reader of readers) reader.follow(anchor);
  }

  // The user scrolled a mirror: the writing view goes to the same place. Its
  // own scroll then lines the mirrors up, which moves none of them.
  let editorFollow = 0;
  function followEditor(anchor: EditorScrollAnchor): void {
    if (view === null || activeId === null) return;
    const token = ++editorFollow;
    followAnchor(view, anchor, false, () => token === editorFollow);
  }

  // Deferred to the frame's layout: a tab switch restores the editor's scroll first.
  function scheduleReaderSync(): void {
    if (readers.size === 0 || syncFrame !== 0) return;
    syncFrame = window.requestAnimationFrame(syncReaders);
  }

  const find = createFind({
    view: () => view,
    id: () => activeId,
    kind: () => currentEntry()?.kind ?? "chapter",
    composing: () => composition.isComposing(),
    cancelScroll: () => layout.cancel(),
  });
  const source: DecorationSource = {
    search: find.decorate,
    providers: () => {
      const entry = currentEntry();
      return entry ? [config.syntax[entry.kind], ...modProviders] : modProviders;
    },
    documentId: () => activeId,
    kind: () => currentEntry()?.kind ?? "chapter",
  };

  const layout = createEditorLayout();
  const composition = createCompositionSession({
    view: () => view,
    documentId: source.documentId,
    onDiscardPreedit: options.onDiscardPreedit,
    cancelPreedit() {
      const focused = editorHasFocus();
      resetPreedit();
      if (focused) view?.focus();
    },
    publish(target) {
      const entry = currentEntry();
      if (!entry || activeId === null) return;
      const cell = finishTableComposition(target.state);
      if (cell) target.dispatch(cell);
      entry.state = target.state;
      reportText(activeId, entry);
    },
    settled: flushTypography,
  });

  function currentEntry() {
    return activeId === null ? undefined : docs.get(activeId);
  }

  function flushTypography(target: EditorView) {
    if (!composition.isComposing()) layout.flush(target, currentEntry()?.kind === "chapter");
  }

  function reportText(id: string, entry: DocEntry) {
    const text = entry.state.doc.toString();
    if (entry.reportedText === text) return;
    options.onDocumentChange(id, text);
    entry.reportedText = text;
  }

  const baseExtensions: Extension[] = [
    Prec.highest(
      EditorView.domEventHandlers({
        // Native history commands bypass transaction filters. Use the same
        // guards as the toolbar for both read-only Mods and composition.
        beforeinput(event) {
          if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return false;
          changeHistory(event.inputType === "historyUndo" ? "undo" : "redo");
          return true;
        },
        keydown(event) {
          return (
            composition.active && (event.metaKey || event.ctrlKey) && /^[zyu]$/i.test(event.key)
          );
        },
      }),
    ),
    history({ minDepth: 200 }),
    composition.extensions,
    keymap.of([
      { key: "Mod-b", run: () => toggleEmphasis("bold") },
      { key: "Mod-i", run: () => toggleEmphasis("italic") },
    ]),
    EditorState.changeFilter.of(
      (tr) => !editorReadOnly(tr.startState) || !!tr.annotation(externalContent),
    ),
    EditorView.lineWrapping,
    automaticCaret,
    bookmarks,
    layout.observers,
    editorTheme,
    createDecorationAggregator(source),
    EditorView.updateListener.of(handleUpdate),
  ];

  function selection(): EditorSelectionInfo | null {
    if (view === null || activeId === null) {
      return null;
    }
    const main = view.state.selection.main;
    return { documentId: activeId, from: main.from, to: main.to };
  }

  function handleUpdate(update: ViewUpdate): void {
    if (update.view !== view) return;
    layout.updated(update);
    // CM updates contentDOM.editContext before notifying listeners.
    composition.sync(update.view);
    const entry = currentEntry();
    if (!entry || activeId === null) return;
    if (!composition.active && !update.view.composing) {
      entry.state = update.state;
      if (update.docChanged && !update.transactions.some((tr) => tr.annotation(externalContent)))
        reportText(activeId, entry);
    }
    if (
      update.selectionSet ||
      update.docChanged ||
      editorReadOnly(update.startState) !== editorReadOnly(update.state)
    ) {
      const info = selection();
      for (const listener of Array.from(selectionListeners)) {
        try {
          listener(info);
        } catch (error) {
          console.error("[lore:editor] selection listener failed", error);
        }
      }
    }
    composition.settle();
    flushTypography(update.view);
  }

  function editorHasFocus(): boolean {
    return !!view && (view.hasFocus || view.dom.contains(document.activeElement));
  }

  /** Stash only confirmed content. During preedit the last clean state is
   * either the native start snapshot or the last update sent to the kernel. */
  function discardComposition(): DiscardedComposition | null {
    if (!view || !hasPreedit(view)) return null;
    const entry = currentEntry();
    const state = composition.discard() ?? entry?.state ?? view.state;
    const scroll = layout.capture(view);
    if (entry) {
      entry.state = state;
      entry.scroll = scroll;
    }
    return { state, scroll };
  }

  function stash(target: EditorView): boolean {
    if (discardComposition()) return true;
    const entry = currentEntry();
    if (entry) {
      entry.state = target.state;
      entry.scroll = layout.capture(target, entry.scroll);
    }
    return false;
  }

  function createView(parent: HTMLElement, state: EditorState): EditorView {
    const target = new EditorView({
      state,
      parent,
      dispatchTransactions(transactions, editor) {
        // Apply late DOM corrections and virtual table delimiters before
        // listeners see the row. All changes share one view update.
        const last = transactions.at(-1);
        if (!last?.docChanged) return editor.update(transactions);
        const corrections = composition.corrections(last, editor);
        if (corrections.length) return editor.update([...transactions, ...corrections]);
        const cell = !hasPreedit(editor) && finishTableComposition(last.state);
        editor.update(cell ? [...transactions, cell] : transactions);
      },
    });
    composition.sync(target);
    layout.write(target);
    // Scrolling the editor scrolls its mirrors; only reading its position, never writing.
    target.scrollDOM.addEventListener("scroll", scheduleReaderSync, { passive: true });
    return target;
  }

  function destroyView(): void {
    if (!view) return;
    const target = view;
    // Blur may synchronously end an abandoned composition.
    view = null;
    layout.cancel();
    composition.detach();
    target.scrollDOM.removeEventListener("scroll", scheduleReaderSync);
    if (syncFrame !== 0) {
      window.cancelAnimationFrame(syncFrame);
      syncFrame = 0;
    }
    target.contentDOM.blur();
    target.destroy();
  }

  function mount(parent: HTMLElement): void {
    if (view) return;
    if (activeId === null && docs.size === 1) activeId = docs.keys().next().value ?? null;
    const entry = currentEntry();
    const layoutChanged = entry ? syncPresentation(entry) : false;
    view = createView(
      parent,
      entry?.state ?? config.createState("", "chapter", presentation, baseExtensions),
    );
    layout.restore(view, entry?.scroll ?? null, !layoutChanged);
  }

  function unmount(): void {
    if (!view) return;
    stash(view);
    destroyView();
    composition.settle();
  }

  /** A fresh view also creates a fresh input connection on Android. */
  function recreateView(state: EditorState, scroll: SavedScroll | null, exact = true) {
    const parent = view?.dom.parentElement;
    destroyView();
    if (parent) {
      view = createView(parent, state);
      layout.restore(view, scroll, exact);
    }
    composition.settle();
  }

  function openDocument(id: string, text: string, kind: EditorViewKind = "chapter"): void {
    // Reopening a path in another vault replaces even an active preedit.
    const replace = activeId === id && composition.active;
    if (replace) composition.discard();
    const state = config.createState(text, kind, presentation, baseExtensions);
    docs.set(id, { state, kind, scroll: null, reportedText: text });
    if (view && (activeId === null || activeId === id)) {
      const reuse = activeId === id && !replace && canSetState(view, state);
      activeId = id;
      if (reuse) {
        layout.cancel();
        view.setState(state);
      } else recreateView(state, null);
    }
    composition.settle();
  }

  function showDocument(id: string): void {
    const entry = docs.get(id);
    if (!entry || activeId === id) return;
    // Source is local to the current file. Apply the new tab's final layout
    // before Vue updates the mode buttons on the next tick.
    if (activeId !== null && presentation === "source") presentation = "formatted";
    if (!view) {
      activeId = id;
      return;
    }
    const focused = editorHasFocus();
    const discarded = stash(view);
    activeId = id;
    const layoutChanged = syncPresentation(entry);
    // setState keeps the old scroll offset. A first visit needs a fresh
    // scroller, and a focused WebView may still hold unreported IME input.
    if (discarded || focused || !entry.scroll || !canSetState(view, entry.state)) {
      recreateView(entry.state, entry.scroll, !layoutChanged);
      scheduleReaderSync();
      return;
    }
    view.setState(entry.state);
    if (!composition.isComposing()) layout.flush(view, false);
    layout.restore(view, entry.scroll, !layoutChanged);
    composition.settle();
    scheduleReaderSync();
  }

  function resetPreedit() {
    const discarded = discardComposition();
    if (discarded) recreateView(discarded.state, discarded.scroll);
  }

  function closeDocument(id: string): void {
    if (activeId === id) {
      resetPreedit();
      activeId = null;
    }
    docs.delete(id);
    composition.settle();
  }

  function setContent(id: string, text: string): void {
    const entry = docs.get(id);
    if (entry === undefined) {
      return;
    }
    entry.reportedText = text;
    if (entry.state.doc.toString() === text) {
      return;
    }
    entry.scroll = null;
    const changes = { from: 0, to: entry.state.doc.length, insert: text };
    const annotations = [externalContent.of(true), Transaction.addToHistory.of(false)];
    if (view !== null && activeId === id) {
      view.dispatch({ changes, annotations, effects: invalidateBookmarks.of(null) });
    } else {
      entry.state = entry.state.update({
        changes,
        annotations,
        effects: invalidateBookmarks.of(null),
      }).state;
    }
    scheduleReaderSync();
  }

  function setExtensions(entries: readonly EditorExtensionEntry[]): void {
    config.setExtensions(entries);
    for (const reader of readers) reader.reconfigure();
    for (const [id, entry] of docs) {
      const effect = config.modEffect(entry.kind);
      if (view === null || id !== activeId) {
        entry.state = entry.state.update({ effects: effect }).state;
        continue;
      }
      const transaction = view.state.update({ effects: effect });
      // Detaching EditContext can synchronously commit unfinished pinyin
      // inside CodeMirror's update. Apply the Mod to the clean state instead.
      const becomingReadOnly = !editorReadOnly(view.state) && editorReadOnly(transaction.state);
      const discarded = becomingReadOnly ? discardComposition() : null;
      if (discarded === null) {
        composition.reconfigure(effect);
        if (becomingReadOnly) composition.beforeReadOnly(view);
        // Releasing EditContext focus can emit a final formatting transaction.
        view.dispatch(transaction.startState === view.state ? transaction : { effects: effect });
      } else {
        entry.state = discarded.state.update({ effects: effect }).state;
        recreateView(entry.state, discarded.scroll);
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
    for (const reader of readers) reader.invalidate();
  }

  function mountReader(
    parent: HTMLElement,
    readerOptions?: EditorReaderOptions,
  ): EditorReaderHandle {
    const reader = createReader(parent, {
      config,
      providers: (kind) => [config.syntax[kind], ...modProviders],
      document(id) {
        const entry = docs.get(id);
        return entry ? { text: entry.state.doc.toString(), kind: entry.kind } : null;
      },
      scrolled: followEditor,
    });
    readers.add(reader);
    reader.setTypography(layout.requested());
    if (readerOptions?.scale !== undefined) reader.setScale(readerOptions.scale);
    return {
      // A re-render starts at the top; the editor's position puts it right.
      show(id) {
        reader.show(id);
        scheduleReaderSync();
      },
      follow: reader.follow,
      setScale: reader.setScale,
      destroy() {
        if (readers.delete(reader)) reader.destroy();
      },
    };
  }

  function syncPresentation(entry: DocEntry): boolean {
    if (entry.state.facet(editorPresentation) === presentation) return false;
    // Capture the visible paragraph while leaving the reader. Applying it in
    // the same transaction as the mode keeps even the first key on target.
    const anchor = presentation === "reading" ? undefined : entry.scroll?.editingPosition;
    entry.state = entry.state.update({
      ...placeCaret(anchor),
      effects: config.presentationEffect(presentation),
    }).state;
    return true;
  }

  function setPresentation(mode: EditorPresentation): void {
    if (presentation === mode) return;
    presentation = mode;
    if (!view) return;
    const unlocking = mode === "formatted" && view.state.facet(editorPresentation) === "reading";
    layout.cancel();
    const target = view;
    const discarded = discardComposition();
    const effect = config.presentationEffect(mode);
    if (discarded) {
      const state = discarded.state.update({ effects: effect }).state;
      const entry = currentEntry();
      if (entry) entry.state = state;
      recreateView(state, discarded.scroll, false);
      return;
    }
    if (mode === "reading") composition.beforeReadOnly(target);
    const anchor = mode === "reading" ? undefined : visibleEditingPosition(target);
    const snapshot = target.scrollSnapshot();
    target.dispatch({
      effects: [effect, snapshot],
      ...placeCaret(anchor),
    });
    // A visible caret can move off screen when the source view reflows.
    if (mode === "reading") return;
    if (unlocking) layout.prepareKeyboard(target);
    const caret = target.state.selection;
    const id = activeId;
    window.requestAnimationFrame(() => {
      if (
        view === target &&
        activeId === id &&
        presentation === mode &&
        target.state.selection === caret
      )
        layout.revealSelection(target);
    });
  }

  function canChangeHistory(action: "undo" | "redo"): boolean {
    if (!view || activeId === null || editorReadOnly(view.state) || composition.isComposing())
      return false;
    return (action === "undo" ? undoDepth : redoDepth)(view.state) > 0;
  }

  function changeHistory(action: "undo" | "redo"): boolean {
    return !!view && canChangeHistory(action) && (action === "undo" ? undo : redo)(view);
  }

  function toggleEmphasis(format: Emphasis): boolean {
    if (
      view === null ||
      activeId === null ||
      composition.isComposing() ||
      presentation !== "formatted"
    )
      return false;
    const transaction = emphasisTransaction(view.state, source.kind(), format);
    if (!transaction) return false;
    view.dispatch(transaction);
    return true;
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
    find,
    getText(id) {
      return docs.get(id)?.state.doc.toString() ?? "";
    },
    isReadOnly: () => !view || editorReadOnly(view.state),
    hasFocus: editorHasFocus,
    blurContent() {
      resetPreedit();
      view?.contentDOM.blur();
      composition.settle();
    },
    revealSelection: () => layout.revealSelection(view),
    captureLocation() {
      if (!view || !activeId || composition.isComposing()) return null;
      return bookmark(view, layout.capture(view, currentEntry()?.scroll));
    },
    restoreLocation(point) {
      const target = view;
      if (!target || !activeId || composition.isComposing()) return false;
      layout.cancel();
      return restoreBookmark(target, point, (scroll) => layout.restore(target, scroll));
    },
    revealRange(from, to = from) {
      if (
        !view ||
        !activeId ||
        composition.isComposing() ||
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) ||
        from < 0 ||
        from > to ||
        to > view.state.doc.length
      )
        return false;
      layout.cancel();
      revealRange(view, from, to);
      return true;
    },
    flushPendingChanges: composition.flush,
    isComposing: composition.isComposing,
    whenCompositionSettled: composition.whenSettled,
    applyTypography(vars) {
      layout.request(vars);
      // A mirror has no composition to wait for.
      for (const reader of readers) reader.setTypography(vars);
      if (view) flushTypography(view);
    },
    setPresentation,
    toggleEmphasis,
    canChangeHistory,
    changeHistory,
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
    mountReader,
    onSelectionChange,
    getSelection: selection,
    dispatch,
    scrollTo,
    focus() {
      view?.focus();
    },
  };
}
