import { Service, type Context } from "cordis";

import type { DocumentsApi } from "@loreapp/mod-api";
import {
  EditorError,
  type EditorApi,
  type EditorBackend,
  type EditorDecorationContext,
  type EditorEvents,
  type EditorExtensionEntry,
  type EditorReader,
  type EditorReaderHandle,
  type EditorReaderOptions,
  type EditorViewKind,
  type EventsEmitter,
  type RegisterDecorationOptions,
  type RegisterExtensionOptions,
} from "@loreapp/mod-api";

import type { Kernel } from "./kernel";

type ExtensionInput = Parameters<EditorApi["registerExtension"]>[0];
type DecorationInput = Parameters<EditorApi["registerDecoration"]>[0];
type DecorationRanges = ReturnType<DecorationInput>;

const NO_DECORATIONS: DecorationRanges = Object.freeze([]);

export type EditorOwnerResolver = (ctx: Context) => string | null;

/** Which `ctx.editor` registration failed. */
export type EditorErrorEvent = "editor.decoration" | "editor.extension";

export interface EditorServiceError {
  readonly owner: string | null;
  readonly documentId: string | null;
  readonly event: EditorErrorEvent;
  readonly error: unknown;
}

export type EditorErrorReporter = (info: EditorServiceError) => void;

interface ExtensionRecord {
  readonly extension: ExtensionInput;
  readonly kind: EditorViewKind | undefined;
  readonly owner: string | null;
  /** `checkExtension` runs on the backend once per record; failures drop it. */
  checked: boolean;
}

interface ProviderRecord {
  readonly provider: DecorationInput;
  readonly kind: EditorViewKind | undefined;
  readonly order: number;
  readonly seq: number;
  readonly owner: string | null;
  /** Message of the last reported failure; the same failure is reported once. */
  lastError: string | null;
}

const VIEW_KINDS: readonly EditorViewKind[] = ["chapter", "document"];

function viewKindOf(kind: EditorViewKind | undefined): EditorViewKind | undefined {
  if (kind === undefined) {
    return kind;
  }
  if (!VIEW_KINDS.includes(kind)) {
    throw new EditorError("invalid-view-kind", `unknown editor view kind "${String(kind)}"`);
  }
  return kind;
}

function orderOf(order: number | undefined): number {
  if (order === undefined) {
    return 0;
  }
  if (!Number.isFinite(order)) {
    throw new EditorError("invalid-order", "order must be a finite number");
  }
  return order;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Structural check for what a provider returned. The editor core decides with
 * `instanceof` what CodeMirror really accepts; the kernel must not import
 * CodeMirror, so this only catches returns that are not ranges at all.
 */
function isRangeLike(value: unknown): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const range = value as { from?: unknown; to?: unknown; value?: unknown };
  return (
    typeof range.from === "number" &&
    typeof range.to === "number" &&
    typeof range.value === "object" &&
    range.value !== null
  );
}

function isDecorationRanges(value: unknown): value is DecorationRanges {
  return Array.isArray(value) && value.every(isRangeLike);
}

/**
 * Cordis service exposing `ctx.editor`. It owns no editor itself: Mod
 * registrations are kept here, bound to the caller's fiber, and forwarded to
 * an `EditorBackend` (provided by `@loreapp/editor-kernel`) once attached.
 * Document events from `ctx.documents` drive the backend (ADR-0012).
 */
export class EditorService extends Service implements EditorApi {
  readonly events: EventsEmitter<EditorEvents>;

  private readonly documents: DocumentsApi;
  private readonly resolveOwner: EditorOwnerResolver;
  private readonly reportError: EditorErrorReporter;
  private readonly extensions = new Map<number, ExtensionRecord>();
  private readonly providers = new Map<number, ProviderRecord>();
  private seq = 0;
  private backend: EditorBackend | null = null;
  private selectionDisposer: (() => void) | null = null;
  private readonly readers = new Set<EditorReaderHandle>();

  constructor(
    ctx: Context,
    kernel: Kernel,
    resolveOwner: EditorOwnerResolver,
    reportError: EditorErrorReporter,
  ) {
    super(ctx, "editor");
    this.events = kernel.createEvents<EditorEvents>(ctx, { label: "editor" });
    this.documents = kernel.documents;
    this.resolveOwner = resolveOwner;
    this.reportError = reportError;

    // Mirrors follow the active tab and its confirmed text, with the same
    // throttling the kernel gives every observer (preedit never reaches them).
    const showReaders = (id: string | null) => {
      const activeId = this.documents.getActiveId();
      if (id !== null && id !== activeId) return;
      for (const handle of this.readers) handle.show(activeId);
    };
    const documents = kernel.documents;
    documents.events.on("open", (id) => {
      this.backend?.openDocument(id, documents.getText(id), documents.getKind(id) ?? undefined);
    });
    documents.events.on("activate", (id) => {
      if (id !== null) {
        this.backend?.showDocument(id);
      }
      this.events.emit("activate", id);
      showReaders(id);
    });
    documents.events.on("close", (id) => {
      this.backend?.closeDocument(id);
      showReaders(null);
    });
    documents.events.on("change", (id) => showReaders(id));
    documents.events.on("reload", (id) => {
      this.backend?.setContent(id, documents.getText(id));
      showReaders(id);
    });
  }

  registerExtension(extension: ExtensionInput, options: RegisterExtensionOptions = {}): () => void {
    if (typeof extension !== "object" || extension === null) {
      throw new EditorError(
        "invalid-extension",
        "ctx.editor.registerExtension expects a CodeMirror extension",
      );
    }
    const kind = viewKindOf(options.kind);
    const owner = this.resolveOwner(this.ctx);
    return this.ctx.effect(() => {
      const key = ++this.seq;
      this.extensions.set(key, { extension, kind, owner, checked: false });
      // Never throws: an extension the editor cannot load is dropped and
      // reported for its Mod, so the disposer below is always registered.
      this.syncExtensions();
      return () => {
        if (this.extensions.delete(key)) {
          this.syncExtensions();
        }
      };
    }, "editor.registerExtension()");
  }

  registerDecoration(
    provider: DecorationInput,
    options: RegisterDecorationOptions = {},
  ): () => void {
    if (typeof provider !== "function") {
      throw new EditorError(
        "invalid-decoration-provider",
        "ctx.editor.registerDecoration expects a function",
      );
    }
    const owner = this.resolveOwner(this.ctx);
    const kind = viewKindOf(options.kind);
    const order = orderOf(options.order);
    return this.ctx.effect(() => {
      const key = ++this.seq;
      this.providers.set(key, {
        provider,
        kind,
        order,
        seq: key,
        owner,
        lastError: null,
      });
      this.syncProviders();
      return () => {
        if (this.providers.delete(key)) {
          this.syncProviders();
        }
      };
    }, "editor.registerDecoration()");
  }

  invalidateDecorations(): void {
    this.backend?.invalidateDecorations();
  }

  createReader(parent: HTMLElement, options?: EditorReaderOptions): EditorReader {
    if (!(parent instanceof HTMLElement)) {
      throw new EditorError(
        "invalid-reader-parent",
        "ctx.editor.createReader expects an HTMLElement to render into",
      );
    }
    const handle = this.backend?.mountReader(parent, options) ?? null;
    if (handle !== null) {
      this.readers.add(handle);
      handle.show(this.documents.getActiveId());
    }
    const destroy = this.ctx.effect(
      () => () => this.releaseReader(handle),
      "editor.createReader()",
    );
    // The mirror leaves with the Mod that asked for it, even if its panel forgot.
    return {
      setScale(scale) {
        handle?.setScale(scale);
      },
      destroy,
    };
  }

  private releaseReader(handle: EditorReaderHandle | null): void {
    if (handle === null) return;
    this.readers.delete(handle);
    handle.destroy();
  }

  getActiveDocumentId(): string | null {
    return this.documents.getActiveId();
  }

  getSelection(): ReturnType<EditorApi["getSelection"]> {
    return this.backend?.getSelection() ?? null;
  }

  dispatch(spec: Parameters<EditorApi["dispatch"]>[0]): void {
    this.backend?.dispatch(spec);
  }

  scrollTo(position: number, options?: Parameters<EditorApi["scrollTo"]>[1]): void {
    this.backend?.scrollTo(position, options);
  }

  focus(): void {
    this.backend?.focus();
  }

  /** Hand the editor implementation to the service; buffered registrations are applied at once. */
  attach(backend: EditorBackend): void {
    this.detach();
    this.backend = backend;
    this.selectionDisposer = backend.onSelectionChange((info) =>
      this.events.emit("selection", info),
    );
    // A new backend may accept or reject a different set of extensions.
    for (const record of this.extensions.values()) {
      record.checked = false;
    }
    this.syncExtensions();
    backend.setDecorationProviders(this.wrappedProviders());
    const documents = this.documents;
    for (const tab of documents.snapshot().tabs) {
      backend.openDocument(tab.id, documents.getText(tab.id), tab.kind);
    }
    const activeId = documents.getActiveId();
    if (activeId !== null) {
      backend.showDocument(activeId);
    }
  }

  /** Forget the editor implementation (the shell unmounts the view itself). */
  detach(): void {
    this.selectionDisposer?.();
    this.selectionDisposer = null;
    // The mirrors belonged to that backend.
    for (const handle of this.readers) handle.destroy();
    this.readers.clear();
    this.backend = null;
  }

  /** Tear down with the kernel. */
  clear(): void {
    this.detach();
    this.extensions.clear();
    this.providers.clear();
    this.events.dispose();
  }

  /**
   * Forward the registered extensions. One the editor cannot load is dropped
   * and reported for its Mod instead of breaking the Mod, the other
   * registrations or the documents opened later.
   */
  private syncExtensions(): void {
    const backend = this.backend;
    if (backend !== null) {
      for (const [key, record] of this.extensions) {
        if (record.checked) {
          continue;
        }
        record.checked = true;
        try {
          backend.checkExtension(record.extension);
        } catch (error) {
          this.extensions.delete(key);
          this.reportError({
            owner: record.owner,
            documentId: null,
            event: "editor.extension",
            error,
          });
        }
      }
      // Registrations that each load fine can still be invalid together, for
      // example two that both contain the same `Compartment`. The newest one
      // made the set invalid, so it is the one to drop.
      for (const kind of VIEW_KINDS) {
        for (let rounds = this.extensions.size + 1; rounds > 0; rounds -= 1) {
          const applicable = Array.from(this.extensions).filter(
            ([, record]) => record.kind === undefined || record.kind === kind,
          );
          try {
            backend.checkExtension(applicable.map(([, record]) => record.extension));
            break;
          } catch (error) {
            const newest = applicable.at(-1);
            if (newest !== undefined) {
              this.extensions.delete(newest[0]);
            }
            this.reportError({
              owner: newest?.[1].owner ?? null,
              documentId: null,
              event: "editor.extension",
              error,
            });
            if (newest === undefined) {
              break;
            }
          }
        }
      }
    }
    try {
      backend?.setExtensions(this.extensionEntries());
    } catch (error) {
      // Last resort, so that a failing set never outlives its Mod: drop
      // everything and bring the backend back to a set known to load.
      this.extensions.clear();
      try {
        backend?.setExtensions([]);
      } catch {
        // Nothing left to try; the report below still names the original failure.
      }
      this.reportError({ owner: null, documentId: null, event: "editor.extension", error });
    }
  }

  private syncProviders(): void {
    this.backend?.setDecorationProviders(this.wrappedProviders());
  }

  private extensionEntries(): EditorExtensionEntry[] {
    return Array.from(this.extensions.values(), (record) => {
      const entry: EditorExtensionEntry = { extension: record.extension };
      return record.kind === undefined ? entry : { ...entry, kind: record.kind };
    });
  }

  /** Providers in `order` (then registration) order, each isolated and attributed to its Mod. */
  private wrappedProviders(): DecorationInput[] {
    const backend = this.backend;
    const records = Array.from(this.providers.values()).toSorted(
      (a, b) => a.order - b.order || a.seq - b.seq,
    );
    return records.map((record) => (context: EditorDecorationContext) => {
      if (record.kind !== undefined && record.kind !== context.kind) {
        return NO_DECORATIONS;
      }
      try {
        const ranges: unknown = record.provider(context);
        // A malformed return value would throw inside the editor's decoration
        // plugin, which CodeMirror then disables along with every other source.
        if (ranges !== undefined && ranges !== null && !isDecorationRanges(ranges)) {
          throw new Error(
            "ctx.editor.registerDecoration provider must return an array of CodeMirror ranges",
          );
        }
        const docLength = context.view.state.doc.length;
        for (const range of ranges ?? []) {
          // The editor silently skips what it cannot draw; say so for the Mod.
          if (backend !== null && !backend.isDecoration(range.value)) {
            throw new Error(
              "ctx.editor.registerDecoration provider returned a value that is not a CodeMirror Decoration of the host",
            );
          }
          if (range.from < 0 || range.from > range.to || range.to > docLength) {
            throw new Error(
              `ctx.editor.registerDecoration provider returned a range outside the document: ${range.from}-${range.to}`,
            );
          }
        }
        record.lastError = null;
        return (ranges as DecorationRanges | undefined) ?? NO_DECORATIONS;
      } catch (error) {
        // One broken provider must not take the editor's decorations down.
        this.reportProviderError(record, context.documentId, error);
        return NO_DECORATIONS;
      }
    });
  }

  /**
   * Decorations rebuild many times a second: the same failure on the same
   * document is reported once, until the provider succeeds again.
   */
  private reportProviderError(record: ProviderRecord, documentId: string, error: unknown): void {
    const key = `${documentId}\u0000${errorText(error)}`;
    if (key === record.lastError) {
      return;
    }
    record.lastError = key;
    this.reportError({ owner: record.owner, documentId, event: "editor.decoration", error });
  }
}
