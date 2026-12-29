import type { Component } from "cordis";
import { describe, expect, it } from "vitest";

import {
  EditorError,
  type EditorBackend,
  type EditorDecorationContext,
  type EditorDecorationProvider,
  type EditorExtensionEntry,
  type EditorReader,
  type EditorReaderHandle,
  type EditorReaderOptions,
  type EditorScrollAnchor,
  type EditorSelectionInfo,
} from "@loreapp/mod-api";

import { Kernel, type DocumentStore, type KernelErrorReport, type StoredDocument } from "../index";

type DecorationRange = ReturnType<EditorDecorationProvider>[number];
type Decoration = DecorationRange["value"];

const CHAPTER_A = "示例书/正文/第1章.md";
const CHAPTER_B = "示例书/正文/第2章.md";

/** A mirror as the fake backend renders it: it records what the service asks of it. */
interface FakeReader extends EditorReaderHandle {
  readonly shows: Array<string | null>;
  readonly follows: EditorScrollAnchor[];
  /** The scale it started with, then every one set later. */
  readonly scales: number[];
  destroyed: number;
}

/** Records what the service asks the editor to do. */
class FakeBackend implements EditorBackend {
  readonly calls: string[] = [];
  extensions: readonly EditorExtensionEntry[] = [];
  providers: readonly EditorDecorationProvider[] = [];
  shown: string | null = null;
  invalidated = 0;
  readonly readers: FakeReader[] = [];
  /** Extensions `checkExtension` rejects. */
  readonly rejected = new Set<unknown>();
  /** Extensions sharing a token act like they contain the same `Compartment`. */
  readonly tokens = new WeakMap<object, symbol>();
  /** Decorations the fake reports as not its own. */
  readonly foreign = new Set<unknown>();
  /** Make the next `setExtensions` fail, as the editor would on an internal error. */
  failNextSet = false;
  selectionListeners: Array<(info: EditorSelectionInfo | null) => void> = [];
  selection: EditorSelectionInfo = { documentId: CHAPTER_A, from: 2, to: 5 };

  openDocument(id: string, text: string): void {
    this.calls.push(`open:${id}:${text}`);
  }
  showDocument(id: string): void {
    this.calls.push(`show:${id}`);
    this.shown = id;
  }
  closeDocument(id: string): void {
    this.calls.push(`close:${id}`);
  }
  setContent(id: string, text: string): void {
    this.calls.push(`content:${id}:${text}`);
  }
  checkExtension(extension: EditorExtensionEntry["extension"]): void {
    const list = (Array.isArray(extension) ? extension : [extension]) as unknown[];
    // Like CodeMirror for a value it does not know, e.g. one built against
    // another copy of `@codemirror/state`.
    if (list.some((item) => this.rejected.has(item))) {
      throw new Error("Unrecognized extension value in extension set");
    }
    // Like CodeMirror when a `Compartment` appears twice in one extension set.
    const seen = new Set<symbol>();
    for (const item of list) {
      const token = typeof item === "object" && item !== null ? this.tokens.get(item) : undefined;
      if (token === undefined) {
        continue;
      }
      if (seen.has(token)) {
        throw new Error("Duplicate use of compartment in extensions");
      }
      seen.add(token);
    }
  }
  isDecoration(value: unknown): boolean {
    // The tests use decoration stand-ins; the real backend checks `instanceof`.
    return (
      !this.foreign.has(value) && typeof value === "object" && value !== null && "spec" in value
    );
  }
  setExtensions(entries: readonly EditorExtensionEntry[]): void {
    if (this.failNextSet) {
      this.failNextSet = false;
      throw new Error("editor backend failure");
    }
    this.extensions = entries;
  }
  setDecorationProviders(providers: readonly EditorDecorationProvider[]): void {
    this.providers = providers;
  }
  invalidateDecorations(): void {
    this.invalidated += 1;
  }
  mountReader(parent: HTMLElement, options?: EditorReaderOptions): EditorReaderHandle {
    this.calls.push(`reader:${parent.tagName}`);
    const reader: FakeReader = {
      shows: [],
      follows: [],
      scales: options?.scale === undefined ? [] : [options.scale],
      destroyed: 0,
      show(id) {
        reader.shows.push(id);
      },
      follow(anchor) {
        reader.follows.push(anchor);
      },
      setScale(scale) {
        reader.scales.push(scale);
      },
      destroy() {
        reader.destroyed += 1;
      },
    };
    this.readers.push(reader);
    return reader;
  }
  onSelectionChange(listener: (info: EditorSelectionInfo | null) => void): () => void {
    this.selectionListeners.push(listener);
    return () => {
      const index = this.selectionListeners.indexOf(listener);
      if (index !== -1) {
        this.selectionListeners.splice(index, 1);
      }
    };
  }
  getSelection(): EditorSelectionInfo | null {
    return this.selection;
  }
  dispatch(): void {
    this.calls.push("dispatch");
  }
  scrollTo(position: number): void {
    this.calls.push(`scroll:${position}`);
  }
  focus(): void {
    this.calls.push("focus");
  }

  /** Run every provider the way the editor core does and collect the mark classes. */
  decorate(target: EditorDecorationContext): string[] {
    const classes: string[] = [];
    for (const provider of this.providers) {
      for (const range of provider(target)) {
        classes.push((range.value as Decoration).spec.class ?? "?");
      }
    }
    return classes;
  }
}

const theme: EditorExtensionEntry["extension"] = [];

function mark(cls: string): DecorationRange {
  const decoration = { spec: { class: cls } } as unknown as Decoration;
  return { from: 0, to: 1, value: decoration };
}

function decorationMod(name: string, ...classes: string[]): Component {
  return {
    name,
    inject: ["editor"],
    apply(ctx) {
      for (const cls of classes) {
        ctx.editor.registerDecoration(() => [mark(cls)]);
      }
    },
  };
}

function createStore(): DocumentStore {
  const files: Record<string, StoredDocument> = {
    [CHAPTER_A]: stored("甲"),
    [CHAPTER_B]: stored("乙"),
  };
  return {
    async open(relPath) {
      const file = files[relPath];
      if (!file) {
        throw new Error("not found");
      }
      return file;
    },
    async save(input) {
      return { mtimeMs: 2, hash: input.content };
    },
  };
}

function stored(content: string): StoredDocument {
  return {
    content,
    kind: "chapter" as const,
    mtimeMs: 1,
    hash: content,
    encoding: "UTF-8",
    newline: "lf",
    bom: false,
    lossy: false,
  };
}

function setup() {
  const reports: KernelErrorReport[] = [];
  const kernel = new Kernel({ onError: (report) => reports.push(report) });
  kernel.documents.attachVault("/vault", createStore());
  return { kernel, editor: kernel.editor, documents: kernel.documents, reports };
}

function context(kind: "chapter" | "document" = "chapter"): EditorDecorationContext {
  // Providers' ranges are checked against the document length.
  const view = { state: { doc: { length: 10_000 } } } as unknown as EditorDecorationContext["view"];
  return { documentId: CHAPTER_A, kind, view };
}

describe("EditorService", () => {
  it("buffers registrations made before the backend is attached", async () => {
    const { kernel, editor } = setup();
    await kernel.loadMod({
      name: "mod-a",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerExtension(theme);
        ctx.editor.registerDecoration(() => [mark("mod-a")], { order: 20, kind: "chapter" });
      },
    });
    await kernel.loadMod({
      name: "mod-b",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerDecoration(() => [mark("mod-b")], { order: 10 });
        ctx.editor.registerDecoration(() => [mark("doc-only")], { kind: "document" });
      },
    });
    const backend = new FakeBackend();
    // No backend yet: these are harmless no-ops.
    editor.invalidateDecorations();
    editor.focus();

    editor.attach(backend);

    expect(backend.extensions).toHaveLength(1);
    // Providers run in `order`; a `kind` filter keeps them out of other views,
    // while providers without one apply everywhere.
    expect(backend.decorate(context())).toEqual(["mod-b", "mod-a"]);
    expect(backend.decorate(context("document"))).toEqual(["doc-only", "mod-b"]);
    expect(backend.calls).toEqual([]);

    // Unloading removes exactly that Mod's registrations (mod-b owned "mod-b" and "doc-only").
    await kernel.unloadMod("mod-b");
    expect(backend.decorate(context())).toEqual(["mod-a"]);
    expect(backend.decorate(context("document"))).toEqual([]);
    await kernel.unloadMod("mod-a");
    expect(backend.extensions).toHaveLength(0);
    expect(backend.providers).toHaveLength(0);
    await kernel.dispose();
  });

  it("isolates a throwing decoration provider and reports it for its Mod", async () => {
    const { kernel, editor, reports } = setup();
    await kernel.loadMod({
      name: "broken-mod",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerDecoration(() => {
          throw new Error("decoration boom");
        });
      },
    });
    await kernel.loadMod(decorationMod("fine-mod", "fine"));
    const backend = new FakeBackend();
    editor.attach(backend);

    expect(backend.decorate(context())).toEqual(["fine"]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      modId: "broken-mod",
      stage: "runtime",
      event: "editor.decoration",
    });
    expect((reports[0]?.error as Error | undefined)?.message).toBe("decoration boom");
    await kernel.dispose();
  });

  it("rejects invalid registrations", async () => {
    const { kernel } = setup();
    const invalid: Array<() => void> = [];
    await kernel.loadMod({
      name: "invalid-mod",
      inject: ["editor"],
      apply(ctx) {
        invalid.push(() => ctx.editor.registerExtension("theme" as unknown as typeof theme));
        invalid.push(() => ctx.editor.registerDecoration("nope" as unknown as () => []));
      },
    });
    expect(invalid).toHaveLength(2);
    for (const call of invalid) {
      expect(call).toThrow(EditorError);
    }
    await kernel.dispose();
  });

  it("drives the backend from document events", async () => {
    const { kernel, editor, documents } = setup();
    const activations: Array<string | null> = [];
    const selections: string[] = [];
    editor.events.on("activate", (id) => activations.push(id));
    editor.events.on("selection", (info) =>
      selections.push(info ? `${info.documentId}:${info.from}` : "none"),
    );
    const backend = new FakeBackend();
    editor.attach(backend);

    await documents.open(CHAPTER_A, { title: "第1章" });
    await documents.open(CHAPTER_B, { title: "第2章" });
    expect(backend.calls).toEqual([
      `open:${CHAPTER_A}:甲`,
      `show:${CHAPTER_A}`,
      `open:${CHAPTER_B}:乙`,
      `show:${CHAPTER_B}`,
    ]);
    expect(editor.getActiveDocumentId()).toBe(CHAPTER_B);
    expect(editor.getSelection()).toEqual({ documentId: CHAPTER_A, from: 2, to: 5 });

    backend.selectionListeners[0]?.({ documentId: CHAPTER_B, from: 0, to: 0 });
    backend.selectionListeners[0]?.(null);
    expect(selections).toEqual([`${CHAPTER_B}:0`, "none"]);

    editor.dispatch({});
    editor.scrollTo(12, { y: "center" });
    expect(backend.calls.slice(-2)).toEqual(["dispatch", "scroll:12"]);

    await documents.reload(CHAPTER_B);
    expect(backend.calls.at(-1)).toBe(`content:${CHAPTER_B}:乙`);

    await documents.close(CHAPTER_B);
    expect(backend.calls.slice(-2)).toEqual([`close:${CHAPTER_B}`, `show:${CHAPTER_A}`]);
    expect(activations).toEqual([CHAPTER_A, CHAPTER_B, CHAPTER_A]);
    expect(backend.shown).toBe(CHAPTER_A);
    await kernel.dispose();
    expect(backend.extensions).toHaveLength(0);
  });

  it("suspends and restores Mod registrations in vanilla mode", async () => {
    const { kernel, editor } = setup();
    await kernel.loadMod(decorationMod("official-mod", "official"), { official: true });
    await kernel.loadMod(decorationMod("community-mod", "community"));
    const backend = new FakeBackend();
    editor.attach(backend);
    expect(backend.decorate(context())).toEqual(["official", "community"]);

    await kernel.setVanilla(true);
    expect(backend.decorate(context())).toEqual(["official"]);

    await kernel.setVanilla(false);
    expect(backend.decorate(context())).toEqual(["official", "community"]);
    await kernel.dispose();
  });

  it("brings a newly attached backend up to date", async () => {
    const { kernel, editor, documents } = setup();
    await kernel.loadMod({
      name: "mod-a",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerExtension(theme);
        ctx.editor.registerDecoration(() => [mark("mod-a")]);
      },
    });
    await documents.open(CHAPTER_A);
    const first = new FakeBackend();
    editor.attach(first);
    const second = new FakeBackend();
    editor.attach(second);

    // Open documents first, then registrations.
    expect(second.calls).toEqual([`open:${CHAPTER_A}:甲`, `show:${CHAPTER_A}`]);
    expect(second.extensions).toHaveLength(1);
    expect(second.decorate(context())).toEqual(["mod-a"]);

    editor.detach();
    editor.invalidateDecorations();
    expect(second.invalidated).toBe(0);
    await kernel.dispose();
  });

  it("detaches the old backend's selection listener and re-checks extensions on attach", async () => {
    const { kernel, editor, reports } = setup();
    await kernel.loadMod({
      name: "mod-a",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerExtension(theme);
      },
    });
    const selection: Array<EditorSelectionInfo | null> = [];
    editor.events.on("selection", (info) => selection.push(info));
    const first = new FakeBackend();
    editor.attach(first);
    expect(first.extensions).toHaveLength(1);
    expect(first.selectionListeners).toHaveLength(1);
    first.selectionListeners[0]?.(first.selection);

    // A new backend may reject an extension the old one accepted.
    const second = new FakeBackend();
    second.rejected.add(theme);
    editor.attach(second);
    expect(first.selectionListeners).toHaveLength(0);
    expect(second.extensions).toHaveLength(0);
    expect(reports.at(-1)).toMatchObject({ modId: "mod-a", event: "editor.extension" });
    // The detached backend can no longer feed the editor service's events.
    first.selectionListeners[0]?.(first.selection);
    expect(selection).toEqual([first.selection]);
    editor.detach();
    expect(second.selectionListeners).toHaveLength(0);
    await kernel.dispose();
  });

  it("forgets the previous vault's tabs before another vault opens the same path", async () => {
    const { kernel, editor, documents } = setup();
    const backend = new FakeBackend();
    editor.attach(backend);
    await documents.open(CHAPTER_A);
    const before = backend.calls.length;

    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/other-vault", {
      async open() {
        return stored("另一书库的同名章节");
      },
      async save(input) {
        return { mtimeMs: 2, hash: input.content };
      },
    });
    await documents.open(CHAPTER_A);

    // The editor hears that the old tab is gone and gets the new vault's text.
    expect(backend.calls.slice(before)).toEqual([
      `close:${CHAPTER_A}`,
      `open:${CHAPTER_A}:另一书库的同名章节`,
      `show:${CHAPTER_A}`,
    ]);
    await kernel.dispose();
  });

  it("drops an extension the editor cannot load and keeps the rest of the Mod", async () => {
    const { kernel, editor, documents, reports } = setup();
    const backend = new FakeBackend();
    const unloadable = { notAnExtension: true } as unknown as typeof theme;
    backend.rejected.add(unloadable);
    editor.attach(backend);
    await kernel.loadMod({
      name: "broken-extension-mod",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerExtension(unloadable);
        ctx.editor.registerExtension(theme);
        ctx.editor.registerDecoration(() => [mark("still-works")]);
      },
    });

    // Reported for its Mod; the Mod's other registrations stay usable.
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ modId: "broken-extension-mod", event: "editor.extension" });
    expect(backend.extensions).toEqual([{ extension: theme }]);
    expect(backend.decorate(context())).toEqual(["still-works"]);
    await documents.open(CHAPTER_A);
    expect(backend.calls.at(-1)).toBe(`show:${CHAPTER_A}`);

    // Nothing outlives the Mod.
    await kernel.unloadMod("broken-extension-mod");
    expect(backend.extensions).toHaveLength(0);
    expect(backend.providers).toHaveLength(0);
    await kernel.dispose();
  });

  it("checks extensions registered before a backend is attached", async () => {
    const { kernel, editor, reports } = setup();
    const unloadable = { notAnExtension: true } as unknown as typeof theme;
    await kernel.loadMod({
      name: "early-mod",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerExtension(unloadable);
      },
    });
    const backend = new FakeBackend();
    backend.rejected.add(unloadable);

    editor.attach(backend);

    expect(backend.extensions).toHaveLength(0);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ modId: "early-mod", event: "editor.extension" });
    await kernel.dispose();
  });

  it("reports a provider with an unusable return value once and skips it", async () => {
    const { kernel, editor, reports } = setup();
    await kernel.loadMod({
      name: "async-mod",
      inject: ["editor"],
      apply(ctx) {
        // An `async` provider returns a promise, which the editor cannot iterate.
        ctx.editor.registerDecoration((async () => [
          mark("never"),
        ]) as unknown as EditorDecorationProvider);
      },
    });
    await kernel.loadMod(decorationMod("fine-mod", "fine"));
    const backend = new FakeBackend();
    editor.attach(backend);

    // Decorations rebuild on every keystroke: the same failure is reported once.
    expect(backend.decorate(context())).toEqual(["fine"]);
    expect(backend.decorate(context())).toEqual(["fine"]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ modId: "async-mod", event: "editor.decoration" });
    expect((reports[0]?.error as Error | undefined)?.message).toMatch(/array of CodeMirror ranges/);
    await kernel.dispose();
  });

  it("rejects an unknown view kind and an order that is not a finite number", async () => {
    const { kernel } = setup();
    const codes: string[] = [];
    await kernel.loadMod({
      name: "options-mod",
      inject: ["editor"],
      apply(ctx) {
        try {
          ctx.editor.registerExtension(theme, { kind: "Chapter" as never });
        } catch (error) {
          codes.push((error as EditorError).code);
        }
        try {
          ctx.editor.registerDecoration(() => [], { order: Number.NaN });
        } catch (error) {
          codes.push((error as EditorError).code);
        }
      },
    });
    expect(codes).toEqual(["invalid-view-kind", "invalid-order"]);
    await kernel.dispose();
  });

  it("drops the newest registration when two are invalid together", async () => {
    const { kernel, editor, documents, reports } = setup();
    const backend = new FakeBackend();
    editor.attach(backend);
    // Each loads on its own; together they reuse one `Compartment`.
    const first = { extension: [] };
    const second = { extension: [] };
    const compartment = Symbol("compartment");
    backend.tokens.set(first, compartment);
    backend.tokens.set(second, compartment);
    await kernel.loadMod({
      name: "shared-compartment-mod",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerExtension(first);
        ctx.editor.registerExtension(second);
      },
    });

    expect(backend.extensions).toEqual([{ extension: first }]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      modId: "shared-compartment-mod",
      event: "editor.extension",
    });
    // Documents still reach the editor.
    await documents.open(CHAPTER_A);
    expect(backend.calls.at(-1)).toBe(`show:${CHAPTER_A}`);
    await kernel.dispose();
  });

  it("brings the backend back to a clean extension set when applying one fails", async () => {
    const { kernel, editor, documents, reports } = setup();
    const backend = new FakeBackend();
    editor.attach(backend);
    await kernel.loadMod({
      name: "first-mod",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerExtension(theme);
      },
    });
    backend.failNextSet = true;
    await kernel.loadMod({
      name: "second-mod",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerExtension(theme);
      },
    });

    // The backend is not left with a half-applied set, and the Mod still loads.
    expect(backend.extensions).toEqual([]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ modId: null, event: "editor.extension" });
    await documents.open(CHAPTER_A);
    expect(backend.calls.at(-1)).toBe(`show:${CHAPTER_A}`);
    await kernel.dispose();
  });

  it("reports decorations the editor cannot draw for their Mod", async () => {
    const { kernel, editor, reports } = setup();
    const backend = new FakeBackend();
    // A decoration built against another copy of CodeMirror.
    const foreign = { spec: { class: "foreign" } };
    backend.foreign.add(foreign);
    await kernel.loadMod({
      name: "foreign-decoration-mod",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerDecoration(
          () => [{ from: 0, to: 1, value: foreign }] as unknown as DecorationRange[],
        );
      },
    });
    await kernel.loadMod({
      name: "out-of-range-mod",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerDecoration(() =>
          [mark("beyond")].map((range) => ({ ...range, to: 99_000 })),
        );
      },
    });
    editor.attach(backend);

    // Both are skipped; neither is silent.
    expect(backend.decorate(context())).toEqual([]);
    expect(reports.map((report) => [report.modId, report.event])).toEqual([
      ["foreign-decoration-mod", "editor.decoration"],
      ["out-of-range-mod", "editor.decoration"],
    ]);
    expect((reports[0]?.error as Error | undefined)?.message).toMatch(
      /not a CodeMirror Decoration/,
    );
    expect((reports[1]?.error as Error | undefined)?.message).toMatch(/outside the document/);
    await kernel.dispose();
  });

  it("reports a provider failure again after the provider succeeded in between", async () => {
    const { kernel, editor, reports } = setup();
    let failing = true;
    await kernel.loadMod({
      name: "flaky-mod",
      inject: ["editor"],
      apply(ctx) {
        ctx.editor.registerDecoration(() => {
          if (failing) {
            throw new Error("flaky");
          }
          return [];
        });
      },
    });
    const backend = new FakeBackend();
    editor.attach(backend);

    // The same failure on the same document is reported once ...
    backend.decorate(context());
    backend.decorate(context());
    expect(reports).toHaveLength(1);
    // ... until the provider recovers and fails again.
    failing = false;
    backend.decorate(context());
    expect(reports).toHaveLength(1);
    failing = true;
    backend.decorate(context());
    expect(reports).toHaveLength(2);
    await kernel.dispose();
  });
});

function readerMod(
  capture: (reader: EditorReader) => void,
  options?: EditorReaderOptions,
): Component {
  return {
    name: "reader-mod",
    inject: ["editor"],
    apply(ctx) {
      capture(ctx.editor.createReader(document.createElement("div"), options));
    },
  };
}

describe("EditorService.createReader", () => {
  it("shows the active tab and keeps following it", async () => {
    const { kernel, editor, documents } = setup();
    const backend = new FakeBackend();
    editor.attach(backend);
    let reader!: EditorReader;
    await kernel.loadMod(readerMod((value) => (reader = value)));
    expect(reader.destroy).toBeTypeOf("function");
    const mirror = backend.readers[0]!;
    // Nothing is open yet.
    expect(mirror.shows).toEqual([null]);

    await documents.open(CHAPTER_A);
    expect(mirror.shows.at(-1)).toBe(CHAPTER_A);
    await documents.open(CHAPTER_B);
    expect(mirror.shows.at(-1)).toBe(CHAPTER_B);

    await documents.activate(CHAPTER_A);
    expect(mirror.shows.at(-1)).toBe(CHAPTER_A);

    // Closing a background tab still points the mirror at the active one.
    await documents.close(CHAPTER_B);
    expect(mirror.shows.at(-1)).toBe(CHAPTER_A);
    await kernel.dispose();
  });

  it("hands the mirror's scale to the editor, at creation and later", async () => {
    const { kernel, editor } = setup();
    const backend = new FakeBackend();
    editor.attach(backend);
    let reader!: EditorReader;
    await kernel.loadMod(readerMod((value) => (reader = value), { scale: 0.5 }));
    expect(backend.readers[0]!.scales).toEqual([0.5]);
    reader.setScale(0.75);
    expect(backend.readers[0]!.scales).toEqual([0.5, 0.75]);
    await kernel.dispose();
  });

  it("receives edits with the kernel's own text sync", async () => {
    const { kernel, editor, documents } = setup();
    const backend = new FakeBackend();
    editor.attach(backend);
    await kernel.loadMod(readerMod(() => {}));
    const mirror = backend.readers[0]!;
    await documents.open(CHAPTER_A);
    const before = mirror.shows.length;

    documents.updateContent(CHAPTER_A, "甲乙丙");
    // Edit-driven syncs are throttled to 150 ms; the mirror does not add any of its own.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(mirror.shows.length).toBeGreaterThan(before);
    expect(mirror.shows.at(-1)).toBe(CHAPTER_A);
    await kernel.dispose();
  });

  it("destroys the mirror with the Mod that asked for it, or with its backend", async () => {
    const { kernel, editor } = setup();
    const backend = new FakeBackend();
    editor.attach(backend);
    await kernel.loadMod(readerMod(() => {}));
    const first = backend.readers[0]!;
    await kernel.unloadMod("reader-mod");
    expect(first.destroyed).toBe(1);

    await kernel.loadMod(readerMod(() => {}));
    const second = backend.readers[1]!;
    editor.detach();
    expect(second.destroyed).toBe(1);
    // The Mod's own disposer, run later, is harmless.
    await kernel.dispose();
  });

  it("rejects anything but an element and is harmless without a backend", async () => {
    const { kernel, editor } = setup();
    let caught: unknown;
    try {
      editor.createReader("div" as unknown as HTMLElement);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EditorError);
    expect((caught as EditorError).code).toBe("invalid-reader-parent");

    // No backend attached: the handle exists and does nothing.
    editor.createReader(document.createElement("div")).destroy();
    await kernel.dispose();
  });
});
