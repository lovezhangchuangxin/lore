import type { Extension, Range, TransactionSpec } from "@codemirror/state";
import type { Decoration, EditorView } from "@codemirror/view";

import type { DocumentId } from "./documents";
import type { EventsEmitter } from "./events";

/** Which editor configuration a registration applies to. */
export type EditorViewKind = "chapter" | "document";

/** What a decoration provider can read about the editor it is decorating. */
export interface EditorDecorationContext {
  readonly documentId: DocumentId;
  readonly kind: EditorViewKind;
  /** For reading state, visible ranges and measurements. Never touch the DOM. */
  readonly view: EditorView;
}

/** Returns decorations for the visible part of a document. Called often: keep it cheap. */
export type EditorDecorationProvider = (
  context: EditorDecorationContext,
) => readonly Range<Decoration>[];

export interface EditorExtensionEntry {
  readonly extension: Extension;
  /** Restrict the extension to one view kind; applies to all kinds when omitted. */
  readonly kind?: EditorViewKind;
}

export interface EditorSelectionInfo {
  readonly documentId: DocumentId;
  readonly from: number;
  readonly to: number;
}

export interface EditorEvents {
  /** The active document changed; `null` when no document is active. */
  activate(id: DocumentId | null): void;
  /** The selection moved or the active document's text changed. */
  selection(info: EditorSelectionInfo | null): void;
}

export interface RegisterExtensionOptions {
  readonly kind?: EditorViewKind;
}

export interface RegisterDecorationOptions {
  readonly kind?: EditorViewKind;
  /** Providers run in ascending order; later providers' ranges come last. */
  readonly order?: number;
}

export interface EditorScrollOptions {
  readonly y?: "nearest" | "start" | "end" | "center";
}

/**
 * A read-only mirror of the active document, laid out at the width of its
 * container: what a phone shows for the same text. It follows the active tab,
 * the editor's scrolling, the confirmed text, the typography and the Mod
 * extensions, never takes input and never changes the document.
 */
export interface EditorReader {
  /**
   * Lay the mirror out at this fraction of the typography's usual size: its
   * pixel lengths shrink with it, and the text rewraps at the container's
   * width with the same proportions. 1 is the usual size.
   */
  setScale(scale: number): void;
  destroy(): void;
}

export interface EditorReaderOptions {
  /** The scale to start with; 1 when omitted. */
  readonly scale?: number;
}

/** What the editor shows at the top of its viewport. */
export interface EditorScrollAnchor {
  /** Start of the first block at the top of the viewport. */
  readonly pos: number;
  /** How far the viewport top is into that block, 0 to 1. */
  readonly into: number;
  /** Pixels of the padding above the document still in view (the editor is at its very top). */
  readonly pad: number;
}

/** Host side of a reader. The kernel service decides which document it shows. */
export interface EditorReaderHandle extends EditorReader {
  /** Show an open document, or nothing when `id` is `null` or not open. */
  show(id: DocumentId | null): void;
  /** Scroll so the mirror's top shows the block the editor's top shows, as far into it. */
  follow(anchor: EditorScrollAnchor): void;
}

export type EditorErrorCode =
  | "invalid-extension"
  | "invalid-decoration-provider"
  | "invalid-view-kind"
  | "invalid-order"
  | "invalid-reader-parent";

export class EditorError extends Error {
  readonly code: EditorErrorCode;

  constructor(code: EditorErrorCode, message: string) {
    super(message);
    this.name = "EditorError";
    this.code = code;
  }
}

/**
 * Editor access for Mods, exposed as `ctx.editor`. Extensions and decoration
 * providers are tied to the calling Mod's fiber and vanish with it.
 */
export interface EditorApi {
  readonly events: EventsEmitter<EditorEvents>;
  /** Register a CodeMirror extension for the given view kinds. */
  registerExtension(extension: Extension, options?: RegisterExtensionOptions): () => void;
  /** Register a decoration source; errors are isolated and reported for this Mod. */
  registerDecoration(
    provider: EditorDecorationProvider,
    options?: RegisterDecorationOptions,
  ): () => void;
  /** Rebuild decorations, for example after state a provider reads has changed. */
  invalidateDecorations(): void;
  /**
   * Render a read-only mirror of the active document inside `parent`. It
   * follows the editor's scrolling and is destroyed with the calling Mod;
   * call `destroy` sooner when the element goes away.
   */
  createReader(parent: HTMLElement, options?: EditorReaderOptions): EditorReader;
  getActiveDocumentId(): DocumentId | null;
  getSelection(): EditorSelectionInfo | null;
  /** Apply a transaction to the active document; it enters the undo history. */
  dispatch(spec: TransactionSpec): void;
  scrollTo(position: number, options?: EditorScrollOptions): void;
  focus(): void;
}

/**
 * Editor implementation the kernel drives. `@loreapp/editor-kernel` provides
 * it; the shell creates it, mounts it and hands it to the `editor` service.
 */
export interface EditorBackend {
  openDocument(id: DocumentId, text: string, kind?: EditorViewKind): void;
  /** Make an open document the one on screen. */
  showDocument(id: DocumentId): void;
  closeDocument(id: DocumentId): void;
  /** Replace the text without adding an undo entry (file reloaded from disk). */
  setContent(id: DocumentId, text: string): void;
  /** Throw when the editor cannot load `extension`, e.g. one built against another CodeMirror copy. */
  checkExtension(extension: Extension): void;
  /** Whether `value` is a decoration the editor can draw, i.e. from its own CodeMirror copy. */
  isDecoration(value: unknown): boolean;
  setExtensions(entries: readonly EditorExtensionEntry[]): void;
  setDecorationProviders(providers: readonly EditorDecorationProvider[]): void;
  invalidateDecorations(): void;
  /** Create a read-only mirror view in `parent`; it shares configuration, decorations and typography with the editor. */
  mountReader(parent: HTMLElement, options?: EditorReaderOptions): EditorReaderHandle;
  /** Subscribe to selection changes; returns a disposer that removes the listener. */
  onSelectionChange(listener: (info: EditorSelectionInfo | null) => void): () => void;
  getSelection(): EditorSelectionInfo | null;
  dispatch(spec: TransactionSpec): void;
  scrollTo(position: number, options?: EditorScrollOptions): void;
  focus(): void;
}

declare module "cordis" {
  interface Context {
    editor: EditorApi;
  }
}
