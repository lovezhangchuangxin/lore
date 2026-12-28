import { undo, undoDepth } from "@codemirror/commands";
import { Compartment, StateField } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import type { EditorDecorationProvider } from "@loreapp/mod-api";

import { A, B, append, setup, viewOf } from "./fixtures/editor";

/** A provider stub returning whatever the test needs. */
function provider(run: unknown): EditorDecorationProvider {
  return run as EditorDecorationProvider;
}

describe("createEditorCore", () => {
  it("keeps each document's undo history across tab switches", () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    core.openDocument(B, "乙");
    expect(core.getText(A)).toBe("甲");

    append(core, "一");
    core.showDocument(B);
    append(core, "二");
    expect(core.getText(A)).toBe("甲一");
    expect(core.getText(B)).toBe("乙二");
    expect(changes).toEqual([
      [A, "甲一"],
      [B, "乙二"],
    ]);

    // Undo in A only reverts A's edit; B keeps its own text and history.
    core.showDocument(A);
    expect(undo(viewOf(parent))).toBe(true);
    expect(core.getText(A)).toBe("甲");
    expect(core.getText(B)).toBe("乙二");

    core.showDocument(B);
    expect(undo(viewOf(parent))).toBe(true);
    expect(core.getText(B)).toBe("乙");
    expect(core.getText(A)).toBe("甲");
  });

  it("keeps independent touch history in source but blocks it when reading or composing", () => {
    const { parent, core } = setup();
    core.openDocument(A, "甲");
    core.openDocument(B, "乙", "document");
    core.showDocument(A);
    core.mount(parent);
    append(core, "一");
    expect(core.canChangeHistory("undo")).toBe(true);
    core.showDocument(B);
    expect(core.canChangeHistory("undo")).toBe(false);
    append(core, "二");
    core.setPresentation("reading");
    expect(core.changeHistory("undo")).toBe(false);
    core.setPresentation("source");
    expect(core.changeHistory("undo")).toBe(true);
    expect(core.getText(B)).toBe("乙");
    const view = viewOf(parent);
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    expect(core.changeHistory("redo")).toBe(false);
    core.blurContent();
    expect(core.changeHistory("redo")).toBe(true);
    expect(core.getText(B)).toBe("乙二");
    core.showDocument(A);
    expect(core.changeHistory("undo")).toBe(true);
    expect(core.getText(A)).toBe("甲");
    expect(core.getText(B)).toBe("乙二");
    core.unmount();
    expect(core.changeHistory("redo")).toBe(false);
  });

  it("replaces content from disk without adding an undo step or reporting a change", () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    append(core, "一");
    expect(undoDepth(viewOf(parent).state)).toBe(1);

    core.setContent(A, "磁盘上的新内容");

    expect(core.getText(A)).toBe("磁盘上的新内容");
    // Replacing the whole text leaves nothing of the earlier step to undo.
    expect(undo(viewOf(parent))).toBe(false);
    expect(core.getText(A)).toBe("磁盘上的新内容");

    // The replacement itself is not an undo step: undoing a later edit lands on it.
    append(core, "！");
    expect(undo(viewOf(parent))).toBe(true);
    expect(core.getText(A)).toBe("磁盘上的新内容");
    // `setContent` is not an edit (the kernel already has this text); typing and undo are.
    expect(changes).toEqual([
      [A, "甲一"],
      [A, "磁盘上的新内容！"],
      [A, "磁盘上的新内容"],
    ]);
  });

  it("shows a document for the first time in a fresh view, then switches in place", () => {
    const { parent, core } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    core.openDocument(B, "乙");
    const first = viewOf(parent);

    // `setState` would keep the scroller's offset and let the browser reveal
    // the caret, so a document without a scroll snapshot gets a fresh view.
    core.showDocument(B);
    const fresh = viewOf(parent);
    expect(fresh).not.toBe(first);
    expect(fresh.state.doc.toString()).toBe("乙");

    // Documents shown before have a snapshot and switch without a new view.
    core.showDocument(A);
    expect(viewOf(parent)).toBe(fresh);
    expect(viewOf(parent).state.doc.toString()).toBe("甲");
  });

  it("starts a fresh input connection when only one document kind is editable", () => {
    const { parent, core } = setup();
    core.setExtensions([{ kind: "document", extension: EditorView.editable.of(false) }]);
    core.openDocument(A, "甲", "chapter");
    core.mount(parent);
    core.openDocument(B, "乙", "document");
    core.showDocument(B);
    const readOnly = viewOf(parent);
    expect(readOnly.state.facet(EditorView.editable)).toBe(false);
    core.showDocument(A);
    const editable = viewOf(parent);
    expect(editable).not.toBe(readOnly);
    expect(editable.state.facet(EditorView.editable)).toBe(true);
    core.showDocument(B);
    expect(viewOf(parent)).not.toBe(editable);
    core.unmount();
  });

  it("rejects an extension set that does not load as a whole and keeps the previous one", () => {
    const { parent, core } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    const marker = StateField.define({ create: () => "mod", update: (value) => value });
    core.setExtensions([{ extension: marker }]);

    // Each entry loads on its own; together they reuse one `Compartment`.
    const compartment = new Compartment();
    expect(() =>
      core.setExtensions([
        { extension: compartment.of(marker) },
        { extension: compartment.of(EditorView.lineWrapping) },
      ]),
    ).toThrow(/Duplicate use of compartment/);

    expect(viewOf(parent).state.field(marker)).toBe("mod");
  });

  it("applies and removes Mod extensions in every open document", () => {
    const { parent, core } = setup();
    const marker = StateField.define({ create: () => "mod", update: (value) => value });
    core.openDocument(A, "甲");
    core.mount(parent);
    core.openDocument(B, "乙");

    core.setExtensions([{ extension: marker }]);
    expect(viewOf(parent).state.field(marker)).toBe("mod");
    core.showDocument(B);
    expect(viewOf(parent).state.field(marker)).toBe("mod");

    core.setExtensions([]);
    expect(viewOf(parent).state.field(marker, false)).toBeUndefined();
    core.showDocument(A);
    expect(viewOf(parent).state.field(marker, false)).toBeUndefined();
  });

  it("merges decoration providers with the chapter syntax", () => {
    const { parent, core } = setup();
    core.openDocument(A, "**重要**");
    core.mount(parent);
    expect(parent.querySelector(".cm-test-mark")).toBeNull();

    // Marks may overlap the built-in syntax marks; hidden markers stay hidden.
    core.setDecorationProviders([() => [Decoration.mark({ class: "cm-test-mark" }).range(2, 4)]]);

    expect(parent.querySelector(".cm-test-mark")?.textContent).toBe("重要");
    expect(parent.querySelector(".cm-strong")).not.toBeNull();
    expect(core.getSelection()).toEqual({ documentId: A, from: 6, to: 6 });

    core.setDecorationProviders([]);
    expect(parent.querySelector(".cm-test-mark")).toBeNull();
    expect(parent.querySelector(".cm-strong")).not.toBeNull();
  });

  it("keeps documents opened before mounting and reports selection changes", () => {
    const { parent, core } = setup();
    const selections: string[] = [];
    core.openDocument(A, "甲乙丙");
    core.openDocument(B, "abc");
    core.showDocument(B);

    core.mount(parent);
    core.onSelectionChange((info) =>
      selections.push(info ? `${info.documentId}:${info.from}-${info.to}` : "none"),
    );
    core.dispatch({ selection: { anchor: 1 } });

    expect(viewOf(parent).state.doc.toString()).toBe("abc");
    expect(core.getSelection()).toEqual({ documentId: B, from: 1, to: 1 });
    expect(selections).toEqual([`${B}:1-1`]);
    expect(core.hasFocus()).toBe(false);

    core.closeDocument(B);
    expect(core.getText(B)).toBe("");
    core.unmount();
    expect(parent.querySelector(".cm-editor")).toBeNull();
    expect(core.getText(A)).toBe("甲乙丙");
  });

  it("replaces a stale entry when the same path is opened from another vault", () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "旧书库的这一章");
    core.mount(parent);
    core.openDocument(B, "乙");

    // The kernel announces `open` only for a document it has just read.
    core.openDocument(A, "新书库的这一章");
    expect(core.getText(A)).toBe("新书库的这一章");
    expect(viewOf(parent).state.doc.toString()).toBe("新书库的这一章");

    // Typing builds on the text the kernel opened, never on the stale one.
    append(core, "！");
    expect(changes).toEqual([[A, "新书库的这一章！"]]);
  });

  it("rejects extensions CodeMirror cannot load", () => {
    const { core } = setup();
    const marker = StateField.define({ create: () => "mod", update: (value) => value });
    expect(() => core.checkExtension(marker)).not.toThrow();
    expect(() => core.checkExtension([marker, EditorView.lineWrapping])).not.toThrow();
    // Not an extension at all, and one that is missing from the array.
    expect(() => core.checkExtension({ notAnExtension: true } as never)).toThrow(
      /Unrecognized extension/,
    );
    expect(() => core.checkExtension([marker, "theme"] as never)).toThrow(/Unrecognized extension/);
  });

  it("keeps the other decorations when a provider returns something unusable", () => {
    const { parent, core } = setup();
    core.openDocument(A, "**重要**");
    core.mount(parent);
    core.setDecorationProviders([
      // An `async` provider returns a promise, a common mistake.
      provider(() => Promise.resolve([])),
      // A decoration built against another copy of CodeMirror.
      provider(() => [{ from: 0, to: 1, value: { spec: { class: "cm-fake" } } }]),
      provider(() => [Decoration.mark({ class: "cm-test-mark" }).range(2, 4)]),
    ]);
    expect(parent.querySelector(".cm-test-mark")?.textContent).toBe("重要");
    expect(parent.querySelector(".cm-strong")).not.toBeNull();
    expect(parent.querySelector(".cm-fake")).toBeNull();

    // The plugin survived the bad sources: a later rebuild still decorates.
    append(core, "！");
    expect(parent.querySelector(".cm-test-mark")?.textContent).toBe("重要");
  });

  it("applies typography CSS variables without editing text or undo history", () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "第一段\n\n第二段");
    core.mount(parent);
    const view = viewOf(parent);

    core.applyTypography({
      "--lore-editor-font-size": "24px",
      "--lore-editor-paragraph-spacing": "1.6em",
    });

    expect(view.dom.style.getPropertyValue("--lore-editor-font-size")).toBe("24px");
    expect(view.dom.style.getPropertyValue("--lore-editor-paragraph-spacing")).toBe("1.6em");
    expect(core.getText(A)).toBe("第一段\n\n第二段");
    expect(undoDepth(view.state)).toBe(0);
    expect(changes).toEqual([]);
    expect(parent.querySelector(".cm-chapter-empty")).not.toBeNull();
  });

  it("defers typography changes until an IME composition settles", async () => {
    const { parent, core } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    const view = viewOf(parent);
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    view.dispatch({
      changes: { from: 1, insert: "zhong" },
      selection: { anchor: 6 },
      userEvent: "input.type.compose",
    });

    core.applyTypography({ "--lore-editor-font-size": "28px" });
    expect(view.dom.style.getPropertyValue("--lore-editor-font-size")).toBe("");

    view.contentDOM.dispatchEvent(new Event("compositionend", { bubbles: true }));
    await core.whenCompositionSettled();
    expect(view.dom.style.getPropertyValue("--lore-editor-font-size")).toBe("28px");
  });

  it("restores the stored typography variables on a recreated view", () => {
    const { parent, core } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    core.applyTypography({ "--lore-editor-font-size": "21px" });

    core.openDocument(B, "乙");
    core.showDocument(B);
    const next = viewOf(parent);
    expect(next.dom.style.getPropertyValue("--lore-editor-font-size")).toBe("21px");
  });

  it("reapplies typography after unmount and mount", () => {
    const { parent, core } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    core.applyTypography({ "--lore-editor-font-size": "21px" });

    core.unmount();
    expect(parent.querySelector(".cm-editor")).toBeNull();
    core.mount(parent);
    const next = viewOf(parent);
    expect(next.dom.style.getPropertyValue("--lore-editor-font-size")).toBe("21px");
  });

  it("marks empty and trailing lines differently in chapters only", () => {
    const { parent, core } = setup();
    core.openDocument(A, "a\n");
    core.mount(parent);
    const classes = () =>
      Array.from(parent.querySelectorAll(".cm-line")).map((line) => line.className);
    expect(parent.querySelectorAll(".cm-chapter-trailing")).toHaveLength(1);
    expect(parent.querySelectorAll(".cm-chapter-empty")).toHaveLength(0);

    core.openDocument(B, "a\n\n");
    core.showDocument(B);
    expect(parent.querySelectorAll(".cm-chapter-empty")).toHaveLength(1);
    expect(parent.querySelectorAll(".cm-chapter-trailing")).toHaveLength(1);
    expect(classes().some((name) => name.includes("cm-chapter-empty"))).toBe(true);

    core.openDocument("doc", "a\n\n", "document");
    core.showDocument("doc");
    expect(parent.querySelectorAll(".cm-chapter-empty")).toHaveLength(0);
    expect(parent.querySelectorAll(".cm-chapter-trailing")).toHaveLength(0);
  });
});
