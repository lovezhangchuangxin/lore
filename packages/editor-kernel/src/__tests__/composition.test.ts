import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";

import { A, B, append, setup, viewOf } from "./fixtures/editor";

describe("editor composition", () => {
  it("clears only an unfinished native candidate before a tab switch", () => {
    const { parent, core, onDiscardPreedit } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    core.openDocument(B, "乙", "document");
    const first = viewOf(parent);
    first.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    append(core, "ni");
    core.showDocument(B);
    expect(onDiscardPreedit).toHaveBeenCalledTimes(1);
    expect(core.getText(A)).toBe("甲");
    const second = viewOf(parent);
    second.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    append(core, "新");
    second.contentDOM.dispatchEvent(
      new CompositionEvent("compositionend", { data: "新", bubbles: true }),
    );
    core.showDocument(A);
    core.showDocument(B);
    expect(onDiscardPreedit).toHaveBeenCalledTimes(1);
    expect(core.getText(B)).toBe("乙新");
  });

  it("recreates the view when switching tabs during an IME composition", () => {
    const { parent, core } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    core.openDocument(B, "乙");
    const composing = viewOf(parent);
    Object.defineProperty(composing, "composing", { value: true, configurable: true });

    core.showDocument(B);

    expect(composing.dom.isConnected).toBe(false);
    const recreated = viewOf(parent);
    expect(recreated).not.toBe(composing);
    expect(recreated.state.doc.toString()).toBe("乙");
    expect(core.getText(A)).toBe("甲");
  });

  it("discards uncommitted preedit when the window loses key", () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    const view = viewOf(parent);
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    view.dispatch({
      changes: { from: 1, insert: "zhong" },
      selection: { anchor: 6 },
      userEvent: "input.type.compose",
    });
    expect(core.getText(A)).toBe("甲");
    expect(changes).toEqual([]);

    core.blurContent();

    expect(view.dom.isConnected).toBe(false);
    const recreated = viewOf(parent);
    expect(recreated.state.doc.toString()).toBe("甲");
    expect(core.getText(A)).toBe("甲");
    // Pinyin from the abandoned composition never reached the kernel.
    expect(changes).toEqual([]);
  });

  it("keeps physical candidate keys in preedit even if beforeinput omits the composing flag", async () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    const view = viewOf(parent);
    const content = view.contentDOM;
    content.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    append(core, "xia");
    for (const key of [" ", "1", "a"]) {
      content.dispatchEvent(
        new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true }),
      );
      content.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertText",
          data: key,
          isComposing: false,
          bubbles: true,
        }),
      );
      content.dispatchEvent(
        new InputEvent("input", {
          inputType: "insertText",
          data: key,
          isComposing: false,
          bubbles: true,
        }),
      );
      content.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
      await core.flushPendingChanges();
      expect(core.isComposing()).toBe(true);
      expect(changes).toEqual([]);
    }
    core.blurContent();
    expect(core.getText(A)).toBe("甲");
    core.unmount();
  });

  it.each(["document", "chapter"] as const)(
    "keeps WebKit's insertText confirmation in the same undo step in a %s",
    async (kind) => {
      const { parent, core, changes } = setup();
      core.openDocument(A, "船", kind);
      core.mount(parent);
      const view = viewOf(parent);
      const content = view.contentDOM;
      content.dispatchEvent(new Event("compositionstart", { bubbles: true }));
      view.dispatch({
        changes: { from: 1, insert: "ni hao" },
        selection: { anchor: 1, head: 7 },
        userEvent: "input.type.compose.start",
      });
      expect(core.getText(A)).toBe("船");
      const commit = { inputType: "insertText", isComposing: false, data: "你好", bubbles: true };
      content.dispatchEvent(new InputEvent("beforeinput", commit));
      view.dispatch({
        changes: { from: 1, to: 7, insert: "你好" },
        selection: { anchor: 3 },
        userEvent: "input.type",
      });
      content.dispatchEvent(new InputEvent("input", commit));
      await core.whenCompositionSettled();
      expect(changes).toEqual([[A, "船你好"]]);
      expect(core.changeHistory("undo")).toBe(true);
      expect(core.getText(A)).toBe("船");
      expect(core.getSelection()).toMatchObject({ from: 1, to: 1 });
      expect(core.changeHistory("redo")).toBe(true);
      expect(core.getText(A)).toBe("船你好");
      expect(core.getSelection()).toMatchObject({ from: 3, to: 3 });
      core.unmount();
    },
  );

  it("does not leave an empty undo step when WebKit deletes Pinyin before inserting a candidate", async () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "船");
    core.mount(parent);
    const view = viewOf(parent);
    view.dispatch({
      changes: { from: 1, insert: "新" },
      selection: { anchor: 2 },
      userEvent: "input.type",
    });
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    view.dispatch({ changes: { from: 2, insert: "chun" }, userEvent: "input.type.compose.start" });
    view.dispatch({ changes: { from: 2, to: 6 }, userEvent: "input.type.compose" });
    view.dispatch({
      changes: { from: 2, insert: "春" },
      selection: { anchor: 3 },
      userEvent: "input.type.compose",
    });
    view.contentDOM.dispatchEvent(new Event("compositionend", { bubbles: true }));
    await core.whenCompositionSettled();
    expect(changes).toEqual([
      [A, "船新"],
      [A, "船新春"],
    ]);
    expect(core.changeHistory("undo")).toBe(true);
    expect(core.getText(A)).toBe("船新");
    expect(core.changeHistory("undo")).toBe(true);
    expect(core.getText(A)).toBe("船");
    expect(core.canChangeHistory("undo")).toBe(false);
    expect(core.changeHistory("redo")).toBe(true);
    expect(core.getText(A)).toBe("船新");
    expect(core.changeHistory("redo")).toBe(true);
    expect(core.getText(A)).toBe("船新春");
    core.unmount();
  });

  it("preserves Mod changes while discarding an unfinished composition", async () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    const view = viewOf(parent);
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    append(core, "zhong");
    core.setExtensions([{ extension: EditorView.contentAttributes.of({ "data-writing": "on" }) }]);
    core.blurContent();
    await core.whenCompositionSettled();
    expect(viewOf(parent).contentDOM.getAttribute("data-writing")).toBe("on");
    expect(core.getText(A)).toBe("甲");
    expect(changes).toEqual([]);
    core.unmount();
  });

  it("restores the selection when a cancelled composition flushes its deletion late", async () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "山雨欲来");
    core.mount(parent);
    const view = viewOf(parent);
    view.dispatch({ selection: { anchor: 3, head: 1 } });
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    view.dispatch({ changes: { from: 1, to: 3, insert: "xia" }, userEvent: "input.type.compose" });
    // Happy DOM aliases CompositionEvent to Event, dropping its data field.
    view.contentDOM.dispatchEvent(
      Object.assign(new Event("compositionend", { bubbles: true }), { data: "" }),
    );
    await Promise.resolve();
    view.dispatch({ changes: { from: 1, to: 4 }, userEvent: "input.type.compose" });
    await core.whenCompositionSettled();
    expect(core.getText(A)).toBe("山雨欲来");
    expect(view.state.selection.main.anchor).toBe(3);
    expect(view.state.selection.main.head).toBe(1);
    expect(core.canChangeHistory("undo")).toBe(false);
    expect(changes).toEqual([]);
    core.unmount();
  });

  it("discards preedit when switching tabs mid-composition", () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    core.openDocument(B, "乙");
    const view = viewOf(parent);
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    view.dispatch({
      changes: { from: 1, insert: "zhong" },
      selection: { anchor: 6 },
      userEvent: "input.type.compose",
    });
    expect(core.getText(A)).toBe("甲");

    core.showDocument(B);

    expect(core.getText(A)).toBe("甲");
    expect(core.getText(B)).toBe("乙");
    expect(viewOf(parent).state.doc.toString()).toBe("乙");
    expect(changes).toEqual([]);

    // Returning to A must not resurrect the abandoned pinyin.
    core.showDocument(A);
    expect(core.getText(A)).toBe("甲");
    expect(viewOf(parent).state.doc.toString()).toBe("甲");
  });

  it("flushes committed composition text before exit without saving preedit", async () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    const view = viewOf(parent);
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    view.dispatch({
      changes: { from: 1, insert: "乙" },
      selection: { anchor: 2 },
      userEvent: "input.type.compose",
    });

    // Still composing: flushing for exit must not save the preedit.
    await core.flushPendingChanges();
    expect(changes).toEqual([]);

    // Once committed, the delayed reconciliation is awaited before saving.
    view.contentDOM.dispatchEvent(new Event("compositionend", { bubbles: true }));
    await core.flushPendingChanges();
    expect(changes).toEqual([[A, "甲乙"]]);
    expect(core.getText(A)).toBe("甲乙");
  });

  it("publishes the last EditContext commit without waiting for another keystroke", async () => {
    const { parent, core, changes } = setup();
    const context = new EventTarget();
    // Happy DOM has no Android EditContext. Simulate its independent event
    // target and CodeMirror's composing flag around the final text update.
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "editContext");
    Object.defineProperty(HTMLElement.prototype, "editContext", {
      configurable: true,
      value: context,
    });
    try {
      core.openDocument(A, "甲");
      core.mount(parent);
      const view = viewOf(parent);
      let composing = true;
      Object.defineProperty(view, "composing", { get: () => composing });
      const decorate = vi.fn(() => []);
      core.setDecorationProviders([decorate]);
      context.dispatchEvent(new Event("compositionstart"));
      append(core, "yi");
      core.applyTypography({ "--test-size": "20px" });
      expect(changes).toEqual([]);
      expect(view.dom.style.getPropertyValue("--test-size")).toBe("");
      const settled = core.whenCompositionSettled();
      view.dispatch({ changes: { from: 1, to: 3, insert: "乙" } });
      expect(changes).toEqual([]);
      decorate.mockClear();
      composing = false;
      context.dispatchEvent(new Event("compositionend"));
      expect(changes).toEqual([[A, "甲乙"]]);
      await settled;
      expect(core.isComposing()).toBe(false);
      await vi.waitFor(() => expect(decorate).toHaveBeenCalled());
      expect(view.dom.style.getPropertyValue("--test-size")).toBe("20px");
      await core.flushPendingChanges();
      expect(changes).toHaveLength(1);
      core.unmount();
      context.dispatchEvent(new Event("compositionstart"));
      expect(core.isComposing()).toBe(false);
    } finally {
      core.unmount();
      if (original) Object.defineProperty(HTMLElement.prototype, "editContext", original);
      else Reflect.deleteProperty(HTMLElement.prototype, "editContext");
    }
  });

  it("tracks the EditContext attached to a reused view and releases obsolete listeners", async () => {
    const { parent, core, changes } = setup();
    const readOnly = { extension: EditorView.editable.of(false) };
    core.setExtensions([readOnly]);
    core.openDocument(A, "甲");
    core.mount(parent);
    const view = viewOf(parent);
    // Model CodeMirror attaching the context only when the view becomes editable.
    const first = new EventTarget();
    let context = first;
    Object.defineProperty(view.contentDOM, "editContext", {
      get: () => (view.state.facet(EditorView.editable) ? context : null),
    });
    try {
      core.setExtensions([]);
      first.dispatchEvent(new Event("compositionstart"));
      expect(core.isComposing()).toBe(true);
      first.dispatchEvent(new Event("compositionend"));
      await core.whenCompositionSettled();

      core.setExtensions([readOnly]);
      first.dispatchEvent(new Event("compositionstart"));
      expect(core.isComposing()).toBe(false);
      context = new EventTarget();
      const listen = vi.spyOn(context, "addEventListener");
      core.setExtensions([]);
      core.setExtensions([]);
      expect(viewOf(parent)).toBe(view);
      let composing = true;
      Object.defineProperty(view, "composing", { get: () => composing });
      context.dispatchEvent(new Event("compositionstart"));
      append(core, "乙");
      expect(changes).toEqual([]);
      composing = false;
      context.dispatchEvent(new Event("compositionend"));
      expect(changes).toEqual([[A, "甲乙"]]);
      await core.whenCompositionSettled();
      expect(listen).toHaveBeenCalledTimes(2);
    } finally {
      core.unmount();
    }
  });

  it("discards only unconfirmed input when a Mod makes the editor read-only", async () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    append(core, "乙");
    const view = viewOf(parent);
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    append(core, "zhong");
    const settled = core.whenCompositionSettled();

    core.setExtensions([{ extension: EditorView.editable.of(false) }]);
    const readOnly = viewOf(parent);
    expect(readOnly.state.facet(EditorView.editable)).toBe(false);
    expect(readOnly.state.doc.toString()).toBe("甲乙");
    expect(core.isComposing()).toBe(false);
    await settled;
    await core.flushPendingChanges();
    expect(changes).toEqual([[A, "甲乙"]]);

    core.setExtensions([]);
    expect(undo(viewOf(parent))).toBe(true);
    expect(core.getText(A)).toBe("甲");
    core.unmount();
  });

  it("reports an active composition and settles waiters after its text reaches the kernel", async () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    expect(core.isComposing()).toBe(false);
    await expect(core.whenCompositionSettled()).resolves.toBeUndefined();

    const view = viewOf(parent);
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    view.dispatch({
      changes: { from: 1, insert: "zhong" },
      selection: { anchor: 6 },
      userEvent: "input.type.compose",
    });
    expect(core.isComposing()).toBe(true);
    let settled = false;
    const waiting = core.whenCompositionSettled().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    view.contentDOM.dispatchEvent(new Event("compositionend", { bubbles: true }));
    await waiting;
    expect(settled).toBe(true);
    expect(core.isComposing()).toBe(false);
    expect(changes).toEqual([[A, "甲zhong"]]);
  });

  it("settles composition waiters when switching tabs discards the preedit", async () => {
    const { parent, core, changes } = setup();
    core.openDocument(A, "甲");
    core.mount(parent);
    core.openDocument(B, "乙");
    const view = viewOf(parent);
    view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    view.dispatch({
      changes: { from: 1, insert: "zhong" },
      selection: { anchor: 6 },
      userEvent: "input.type.compose",
    });
    expect(core.isComposing()).toBe(true);
    let settled = false;
    const waiting = core.whenCompositionSettled().then(() => {
      settled = true;
    });
    core.showDocument(B);
    await waiting;
    expect(settled).toBe(true);
    expect(core.isComposing()).toBe(false);
    expect(core.getText(A)).toBe("甲");
    expect(core.getText(B)).toBe("乙");
    expect(changes).toEqual([]);
  });
});
