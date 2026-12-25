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

/** `view.scrollSnapshot()` result: a line-anchored scroll position. */
type ScrollSnapshot = ReturnType<EditorView["scrollSnapshot"]>;

interface SavedScroll {
  /** Line-anchored position for layout changes while the document was away. */
  readonly snapshot: ScrollSnapshot;
  /** Exact pixel offset at stash time, applied after the snapshot measures. */
  readonly top: number;
  /** Viewport size when the offset was captured; a different layout uses the snapshot. */
  readonly height: number;
  readonly width: number;
  /** Typography revision the pixel offset was captured under. */
  readonly layoutVersion: number;
}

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
  /**
   * Drop an in-progress IME composition and release input focus, e.g. when the
   * window loses key. The uncommitted preedit is discarded, never saved.
   */
  blurContent(): void;
  /**
   * Wait for pending post-composition reconciliation and report the active
   * document's current text to the kernel before saving on exit.
   */
  flushPendingChanges(): Promise<void>;
  /**
   * True while an IME composition or its pending text reconciliation is in
   * flight; an automatic reload must wait instead of replacing the preedit.
   */
  isComposing(): boolean;
  /**
   * Resolves once an in-progress composition has committed and its confirmed
   * text reached the kernel. Resolves immediately when nothing is composing.
   */
  whenCompositionSettled(): Promise<void>;
  /** Scroll the active selection into view, e.g. after the editor area was resized. */
  revealSelection(): void;
  /**
   * Apply chapter typography CSS variables and re-measure the view without
   * touching document text, undo history or selection. Deferred while an IME
   * composition is active, then applied once its text has settled.
   */
  applyTypography(vars: Readonly<Record<string, string>>): void;
}

interface DocEntry {
  state: EditorState;
  kind: EditorViewKind;
  /** Scroll position to restore when the document is shown again. */
  scroll: SavedScroll | null;
  /** Last text sent to the kernel, so reconciliation never reports duplicates. */
  reportedText: string;
}

interface ViewConfig {
  readonly extensions: readonly Extension[];
  readonly providers: readonly EditorDecorationProvider[];
}

interface CompositionSnapshot {
  readonly documentId: string | null;
  /** State before the input method wrote its first preedit change. */
  readonly state: EditorState;
}

interface DiscardedComposition {
  readonly state: EditorState;
  readonly scroll: SavedScroll;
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

function caretVisible(view: EditorView): boolean {
  const scroller = view.scrollDOM.getBoundingClientRect();
  if (scroller.height <= 0) {
    return true;
  }
  const coords = view.coordsAtPos(view.state.selection.main.head);
  return coords !== null && coords.top >= scroller.top && coords.bottom <= scroller.bottom;
}

/** Where the caret goes when a long chapter opens at the top for the first time. */
function firstBodyPosition(doc: EditorState["doc"]): number {
  if (doc.length === 0) {
    return 0;
  }
  let lineNumber = 1;
  if (doc.line(1).text.startsWith("# ")) {
    lineNumber = 2;
    while (lineNumber <= doc.lines && doc.line(lineNumber).text.trim() === "") {
      lineNumber += 1;
    }
  }
  return lineNumber <= doc.lines ? doc.line(lineNumber).from : 0;
}

export function createEditorCore(options: EditorCoreOptions): EditorCore {
  const modCompartment = new Compartment();
  const docs = new Map<string, DocEntry>();
  const selectionListeners = new Set<(info: EditorSelectionInfo | null) => void>();
  let extensionEntries: readonly EditorExtensionEntry[] = [];
  let modProviders: readonly EditorDecorationProvider[] = [];
  let view: EditorView | null = null;
  let activeId: string | null = null;
  let composition: CompositionSnapshot | null = null;
  let restoreFrame: number | null = null;
  let typographyVars: Record<string, string> = {};
  let appliedTypographyKeys: string[] = [];
  let appliedTypography: Record<string, string> | null = null;
  let pendingTypography = false;
  let layoutVersion = 0;
  const pendingCompositionSyncs = new Set<Promise<void>>();
  const compositionWaiters = new Set<() => void>();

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
    EditorView.domEventHandlers({
      compositionstart(_event, targetView) {
        // A duplicate start while a composition is already live keeps the
        // original snapshot; a stale snapshot left without compositionend is
        // replaced by the current clean state.
        if (targetView !== view || (composition !== null && targetView.composing)) {
          return false;
        }
        // CodeMirror has not applied the preedit yet, so this is the clean
        // document to restore if the composition has to be discarded.
        composition = { documentId: activeId, state: targetView.state };
        return false;
      },
      compositionend(_event, targetView) {
        if (targetView !== view) {
          return false;
        }
        const documentId = activeId;
        composition = null;
        // The confirmed text may reach CodeMirror on the next frame (Chrome
        // Android batches DOM mutations after compositionend); reconcile the
        // kernel once that flush has happened.
        let finish!: () => void;
        const pending = new Promise<void>((resolve) => {
          finish = resolve;
        });
        pendingCompositionSyncs.add(pending);
        window.requestAnimationFrame(() => {
          window.setTimeout(() => {
            try {
              syncActiveText(documentId, targetView);
            } finally {
              pendingCompositionSyncs.delete(pending);
              settleCompositionWaiters();
              finish();
              if (activeId === documentId && view === targetView) {
                flushTypography(targetView);
              }
            }
          }, 0);
        });
        return false;
      },
    }),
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
    // If a platform drops compositionend, do not let a stale snapshot suppress
    // saving every later edit; CodeMirror's own composing flag has already
    // recovered by the time this update arrives.
    if (composition !== null && !update.view.composing && !update.view.compositionStarted) {
      composition = null;
    }
    const preedit = composition !== null || update.view.composing;
    if (!preedit) {
      entry.state = update.state;
    }
    if (
      update.docChanged &&
      !preedit &&
      !update.transactions.some((tr) => tr.annotation(externalContent))
    ) {
      const text = update.state.doc.toString();
      entry.reportedText = text;
      options.onDocumentChange(activeId, text);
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
    settleCompositionWaiters();
    if (pendingTypography && !preedit) {
      flushTypography(update.view);
    }
  }

  function isComposingNow(): boolean {
    return (
      composition !== null ||
      pendingCompositionSyncs.size > 0 ||
      (view !== null && (view.composing || view.compositionStarted))
    );
  }

  function settleCompositionWaiters(): void {
    if (isComposingNow() || compositionWaiters.size === 0) {
      return;
    }
    const waiters = Array.from(compositionWaiters);
    compositionWaiters.clear();
    for (const resolve of waiters) {
      resolve();
    }
  }

  function whenCompositionSettled(): Promise<void> {
    if (!isComposingNow()) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      compositionWaiters.add(resolve);
    });
  }

  /** Report the active view's current text if it changed during a composition. */
  function syncActiveText(documentId: string | null, targetView: EditorView): void {
    if (
      view !== targetView ||
      activeId !== documentId ||
      documentId === null ||
      composition !== null ||
      targetView.composing
    ) {
      return;
    }
    const entry = docs.get(documentId);
    if (entry === undefined) {
      return;
    }
    const text = targetView.state.doc.toString();
    entry.state = targetView.state;
    if (entry.reportedText !== text) {
      entry.reportedText = text;
      options.onDocumentChange(documentId, text);
    }
  }

  async function flushPendingChanges(): Promise<void> {
    while (pendingCompositionSyncs.size > 0) {
      await Promise.all(Array.from(pendingCompositionSyncs));
    }
    if (view !== null && activeId !== null) {
      syncActiveText(activeId, view);
    }
    settleCompositionWaiters();
  }

  /** Re-check waiters after an operation that discards or replaces the view. */
  function afterViewChange(): void {
    settleCompositionWaiters();
  }

  function editorHasFocus(): boolean {
    return view !== null && (view.hasFocus || view.dom.contains(document.activeElement));
  }

  function saveScroll(target: EditorView): SavedScroll {
    return {
      snapshot: target.scrollSnapshot(),
      top: target.scrollDOM.scrollTop,
      height: target.scrollDOM.clientHeight,
      width: target.scrollDOM.clientWidth,
      layoutVersion,
    };
  }

  function sameTypographyVars(next: Readonly<Record<string, string>>): boolean {
    const currentKeys = Object.keys(typographyVars);
    const nextKeys = Object.keys(next);
    return (
      currentKeys.length === nextKeys.length &&
      nextKeys.every((key) => typographyVars[key] === next[key])
    );
  }

  function writeTypography(target: EditorView): void {
    const changed = appliedTypography === null || !sameTypographyVars(appliedTypography);
    for (const key of appliedTypographyKeys) {
      if (!(key in typographyVars)) {
        target.dom.style.removeProperty(key);
      }
    }
    for (const [key, value] of Object.entries(typographyVars)) {
      target.dom.style.setProperty(key, value);
    }
    appliedTypographyKeys = Object.keys(typographyVars);
    if (changed) {
      // Bump where the new layout actually lands, not when it is requested:
      // a change deferred during composition must not tag the old layout.
      layoutVersion += 1;
      appliedTypography = { ...typographyVars };
    }
  }

  /**
   * Apply stored variables to the live view. The snapshotted line keeps its
   * place on screen and CodeMirror re-measures every line block (paragraph
   * padding and grid rhythm are CSS, so only geometry changed).
   */
  function flushTypography(target: EditorView, anchorScroll = true): void {
    if (!pendingTypography || isComposingNow()) {
      return;
    }
    const entry = activeId === null ? undefined : docs.get(activeId);
    // A hidden view (mobile reading mode uses v-show) has no layout; snapshotting
    // it would anchor the chapter to line 1 when it comes back.
    const visible = target.scrollDOM.clientHeight > 0 && target.scrollDOM.clientWidth > 0;
    const preserve = anchorScroll && entry?.kind === "chapter" && visible;
    const snapshot = preserve ? target.scrollSnapshot() : null;
    pendingTypography = false;
    writeTypography(target);
    if (snapshot !== null) {
      target.dispatch({ effects: snapshot });
    }
    target.requestMeasure();
  }

  function cancelPendingRestore(): void {
    if (restoreFrame !== null) {
      window.cancelAnimationFrame(restoreFrame);
      restoreFrame = null;
    }
  }

  function sameViewport(target: EditorView, saved: SavedScroll): boolean {
    return (
      target.scrollDOM.clientHeight === saved.height &&
      target.scrollDOM.clientWidth === saved.width &&
      saved.layoutVersion === layoutVersion
    );
  }

  function restoreScroll(target: EditorView, saved: SavedScroll): void {
    cancelPendingRestore();
    const documentId = activeId;
    target.dispatch({ effects: saved.snapshot });
    // Off-screen decorations (like the larger title line) are only measured
    // when visible, so the line-anchored snapshot can be a few pixels off after
    // a restore. Re-apply the exact offset once that measure has run, but only
    // when the viewport has not changed (rotation / keyboard) since saving.
    if (!sameViewport(target, saved)) {
      return;
    }
    restoreFrame = window.requestAnimationFrame(() => {
      restoreFrame = null;
      if (view === target && activeId === documentId && sameViewport(target, saved)) {
        target.scrollDOM.scrollTop = saved.top;
      }
    });
  }

  /** Remember the on-screen state of `id` before another document is shown or the view goes away. */
  function stash(id: string | null): void {
    const entry = id === null ? undefined : docs.get(id);
    if (entry === undefined || view === null) {
      return;
    }
    entry.state = view.state;
    entry.scroll = saveScroll(view);
  }

  /**
   * Discard an in-progress composition and restore the state before its preedit.
   * Returns the clean state and scroll snapshot when the DOM must be rebuilt.
   */
  function discardComposition(): DiscardedComposition | null {
    if (view === null) {
      composition = null;
      return null;
    }
    if (composition === null && !view.composing && !view.compositionStarted) {
      return null;
    }
    const snapshot = composition;
    const entry = activeId === null ? undefined : docs.get(activeId);
    // The entry keeps the last committed state: handleUpdate does not store
    // preedit, so it is also the clean fallback when no snapshot was captured.
    const base =
      snapshot !== null && snapshot.documentId === activeId
        ? snapshot.state
        : (entry?.state ?? view.state);
    const scroll = saveScroll(view);
    composition = null;
    if (entry !== undefined) {
      // Preedit was never reported to the kernel; restoring the entry is all
      // that is needed and the document stays clean.
      entry.state = base;
      entry.scroll = scroll;
    }
    return { state: base, scroll };
  }

  /** Keep a freshly opened long document at the top with a visible caret. */
  function revealInitialCaret(target: EditorView): void {
    if (caretVisible(target)) {
      return;
    }
    target.dispatch({ selection: { anchor: firstBodyPosition(target.state.doc) } });
    target.scrollDOM.scrollTop = 0;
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
    writeTypography(view);
    pendingTypography = false;
    if (entry?.scroll) {
      // Back after an unmount: the scroll position stashed then is still valid.
      restoreScroll(view, entry.scroll);
    } else {
      revealInitialCaret(view);
    }
  }

  function unmount(): void {
    if (view === null) {
      return;
    }
    cancelPendingRestore();
    const discarded = discardComposition();
    if (discarded === null) {
      stash(activeId);
    }
    composition = null;
    view.contentDOM.blur();
    view.destroy();
    view = null;
    afterViewChange();
  }

  /** Replace the view with a fresh one showing `state`, wherever `setState` is not safe. */
  function recreateView(state: EditorState): void {
    cancelPendingRestore();
    const parent = view?.dom.parentElement ?? null;
    const oldView = view;
    composition = null;
    if (oldView !== null) {
      // Release the input method before the DOM disappears so an abandoned
      // composition cannot be delivered to the replacement view.
      oldView.contentDOM.blur();
      oldView.destroy();
    }
    view = parent === null ? null : new EditorView({ state, parent });
    if (view !== null) {
      writeTypography(view);
      pendingTypography = false;
      flushTypography(view);
    }
    afterViewChange();
  }

  function openDocument(id: string, text: string, kind: EditorViewKind = "chapter"): void {
    // `open` means the kernel has just read this document, so an entry already
    // present under this path is stale (left over from another vault) and must
    // never be shown or edited again.
    const wasEmpty = activeId === null;
    const wasShowing = activeId === id;
    const activeComposition = wasShowing && view !== null && composition !== null;
    // The old entry is being replaced, so its preedit must not be restored or
    // reported to the kernel: the file just read is the new truth.
    if (wasShowing) {
      composition = null;
    }
    docs.set(id, { state: createState(text, kind), kind, scroll: null, reportedText: text });
    if (view !== null && (wasEmpty || wasShowing)) {
      activeId = id;
      const state = docs.get(id)?.state ?? view.state;
      // Same guard as `showDocument`: `setState` has none for a composition.
      if (wasEmpty || activeComposition || view.composing || view.compositionStarted) {
        recreateView(state);
        if (view !== null) {
          revealInitialCaret(view);
        }
      } else {
        view.setState(state);
      }
    }
    afterViewChange();
  }

  function showDocument(id: string): void {
    const entry = docs.get(id);
    if (entry === undefined) {
      return;
    }
    const previous = activeId;
    if (view === null || previous === id) {
      activeId = id;
      return;
    }
    // On Android the IME may hold preedit text in the WebView input connection
    // without DOM composition events, so a focused view is never reused across
    // documents; the fresh view gets a fresh input connection.
    const focused = editorHasFocus();
    const discarded = discardComposition();
    if (discarded === null) {
      stash(previous);
    }
    activeId = id;
    // The snapshot records where the document left off; restore it afterwards.
    const scroll = entry.scroll;
    if (
      discarded !== null ||
      focused ||
      view.composing ||
      view.compositionStarted ||
      scroll === null
    ) {
      // `setState` has no guard for an in-progress IME composition. It also
      // keeps the scroller's offset and lets the browser reveal the caret, so
      // a document shown for the first time would land anywhere but its start.
      // Recreate the view instead: a fresh view opens at the top.
      recreateView(entry.state);
      if (view !== null) {
        if (scroll !== null) {
          restoreScroll(view, scroll);
        } else {
          revealInitialCaret(view);
        }
      }
      afterViewChange();
      return;
    }
    view.setState(entry.state);
    // Apply deferred typography before the saved line-anchored snapshot, not
    // after: taking a live snapshot here would capture the old scroll position
    // before the restore has been measured and override the saved anchor.
    if (pendingTypography && view !== null && !isComposingNow()) {
      flushTypography(view, false);
    }
    restoreScroll(view, scroll);
    afterViewChange();
  }

  function closeDocument(id: string): void {
    if (activeId === id && view !== null) {
      const discarded = discardComposition();
      if (discarded !== null) {
        recreateView(discarded.state);
        if (view !== null) {
          restoreScroll(view, discarded.scroll);
        }
      }
    }
    docs.delete(id);
    if (activeId === id) {
      activeId = null;
    }
    afterViewChange();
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

  function applyTypography(vars: Readonly<Record<string, string>>): void {
    if (sameTypographyVars(vars)) {
      return;
    }
    typographyVars = { ...vars };
    pendingTypography = true;
    if (view !== null) {
      flushTypography(view);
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
      return editorHasFocus();
    },
    blurContent() {
      if (view === null) {
        return;
      }
      const discarded = discardComposition();
      if (discarded !== null) {
        recreateView(discarded.state);
        if (view !== null) {
          restoreScroll(view, discarded.scroll);
        }
      }
      view?.contentDOM.blur();
      afterViewChange();
    },
    revealSelection() {
      // Dispatching a scroll transaction while the IME is composing can
      // restart the input connection and drop the preedit (e.g. on rotation).
      if (
        view === null ||
        composition !== null ||
        view.composing ||
        view.compositionStarted ||
        caretVisible(view)
      ) {
        return;
      }
      view.dispatch({
        effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "nearest" }),
      });
    },
    flushPendingChanges,
    isComposing: isComposingNow,
    whenCompositionSettled,
    applyTypography,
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
