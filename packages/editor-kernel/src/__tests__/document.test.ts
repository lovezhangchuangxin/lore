import { forceParsing } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { undo, undoDepth } from "@codemirror/commands";
import { Decoration, EditorView, runScopeHandlers } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { setup, viewOf } from "./fixtures/editor";
import { resolveRelativePath } from "../document/links";

const id = "设定/随笔.md";
function mount(text: string) {
  const readImage = vi.fn(async (_path: string) => null);
  const openDocument = vi.fn();
  const { core, parent, onDocumentChange } = setup({ readImage, openDocument });
  core.openDocument(id, text, "document");
  core.mount(parent);
  const view = viewOf(parent);
  const lines = () => Array.from(parent.querySelectorAll(".cm-line"), (line) => line.textContent);
  const select = (anchor: number, head = anchor) => core.dispatch({ selection: { anchor, head } });
  const find = (selector: string) => parent.querySelector<HTMLElement>(selector);
  // CodeMirror may yield after 20 ms even on a short sample under load.
  // These assertions inspect parsed Markdown, independent of the idle worker.
  expect(forceParsing(view, view.state.doc.length, 1000)).toBe(true);
  return { parent, core, view, onDocumentChange, readImage, openDocument, find, lines, select };
}

describe("ordinary document Markdown", () => {
  it.each([
    ["**渡口**", ".cm-md-strong"],
    ["[渡口](渡口.md)", ".cm-md-link"],
    ["![渡口](图.png)", ".cm-md-image"],
    ["| A | B |\n| --- | --- |\n| 甲 | 乙 |", ".cm-md-table-cell"],
  ])("keeps the last %s rendered until the user moves the caret", (text, selector) => {
    const { core, parent, find, select } = mount(text);
    const count = parent.querySelectorAll(selector).length;
    expect(count).toBe(selector === ".cm-md-table-cell" ? 4 : 1);
    for (const mode of ["reading", "formatted"] as const) {
      core.setPresentation(mode);
      expect(find(".cm-syntax-marker")).toBeNull();
      expect(parent.querySelectorAll(selector)).toHaveLength(count);
    }
    select(text.length - 1);
    expect(find(".cm-syntax-marker, .cm-md-table-source")).not.toBeNull();
    select(0, text.length);
    expect(find(".cm-syntax-marker, .cm-md-table-source")).toBeNull();
    expect(parent.querySelectorAll(selector)).toHaveLength(count);
    expect(core.getText(id)).toBe(text);
  });

  it("renders both heading forms, inline formats, escaping, entities and literal HTML", () => {
    const text = [
      "# 随笔 ##",
      "",
      "两行",
      "标题",
      "---",
      "",
      "###### 笔记",
      "",
      "**粗** _斜_ ~~删除~~ ***两者*** \u0060**代码**\u0060",
      "\\*字面\\* &amp; &#x706f;  ",
      "硬换行\\",
      "又一行",
      "",
      "<img src=bad onerror=alert(1)>",
      "",
      "---",
      "",
    ]
      .join("\n")
      .replaceAll("\\u0060", String.fromCharCode(96));
    const { find, lines, core, onDocumentChange, parent } = mount(text);
    expect(find(".cm-md-h1")?.textContent?.trim()).toBe("随笔");
    expect(parent.querySelectorAll(".cm-md-h2")).toHaveLength(2);
    expect(find(".cm-md-h6")?.textContent).toBe("笔记");
    expect(find(".cm-md-strong")?.textContent).toBe("粗");
    expect(find(".cm-md-em")?.textContent).toBe("斜");
    expect(find(".cm-md-strike")?.textContent).toBe("删除");
    expect(find(".cm-md-em .cm-md-strong")?.textContent).toBe("两者");
    expect(find(".cm-md-inline-code")?.textContent).toBe("**代码**");
    expect(lines()).toContain("*字面* & 灯");
    expect(lines()).toContain("硬换行");
    expect(lines()).toContain("<img src=bad onerror=alert(1)>");
    expect(find("img[src]")).toBeNull();
    expect(find(".cm-md-rule")).not.toBeNull();
    expect(find(".cm-chapter-body")).toBeNull();
    expect(core.getText(id)).toBe(text);
    expect(onDocumentChange).not.toHaveBeenCalled();
  });
  it("reconciles nested quotes, tasks and code as the caret moves", () => {
    const text =
      "> 甲\n> > 乙\n\n- [ ] 清单\n  - [X] 检查\n- 条目\n\n1. 一\n2. 二\n\n~~~ts\n**注释**\n\n~~~\n\n    缩进代码\n";
    const { parent, find, select, core, lines, view, onDocumentChange } = mount(text);
    expect(parent.querySelectorAll(".cm-md-quote")).toHaveLength(2);
    expect(parent.querySelectorAll(".cm-md-list")).toHaveLength(5);
    expect(parent.querySelectorAll(".cm-md-task-box")).toHaveLength(2);
    expect(parent.querySelectorAll(".cm-md-task-checked")).toHaveLength(1);
    expect(find(".cm-md-code-info")?.textContent).toBe("ts");
    expect(lines()).toContain("**注释**");
    expect(lines()).toContain("缩进代码");
    expect(find(".cm-md-strong")).toBeNull();
    select(text.indexOf("[ ]") + 1);
    expect(lines().some((line) => line?.includes("[ ]"))).toBe(true);
    select(text.length);
    find(".cm-md-task-box")?.click();
    expect(core.getText(id)).toBe(text.replace("[ ]", "[x]"));
    expect(onDocumentChange).toHaveBeenCalledTimes(1);
    expect(undo(view)).toBe(true);
    expect(core.getText(id)).toBe(text);
  });
  it("keeps table alignment and empty cells, with source access to the edited row", () => {
    const text = "角色 | 行程 | 状态\n:--|:--:|--:\n**渡者**||已到\n甲|桥\\|岸|未到\n乙\n\n";
    const { find, parent, lines, select, core } = mount(text);
    const cells = () =>
      Array.from(parent.querySelectorAll(".cm-md-table-cell"), (cell) => cell.textContent);
    expect(cells()).toEqual([
      "角色",
      "行程",
      "状态",
      "渡者",
      "",
      "已到",
      "甲",
      "桥|岸",
      "未到",
      "乙",
      "",
      "",
    ]);
    expect(find(".cm-md-cell-center")?.textContent).toBe("行程");
    expect(find(".cm-md-cell-right")?.textContent).toBe("状态");
    select(text.indexOf("渡者"));
    expect(lines()).toContain("**渡者**||已到");
    core.setPresentation("reading");
    expect(cells()).toHaveLength(12);
    core.setPresentation("source");
    expect(lines().join("\n")).toBe(text);
  });
  it("resolves only defined references and never requests remote media", () => {
    const text = [
      "[普通括号] [正文][书目] [内部](../正文.md) <https://example.org> https://example.com",
      "",
      "[书目]: https://example.org",
      "",
      "![无网络](https://example.org/图.png) ![本地](图.png) ![越界](../../图.png)",
      "",
    ].join("\n");
    const { core, find, lines, readImage, parent } = mount(text);
    expect(lines()[0]).toBe("[普通括号] 正文 内部 https://example.org https://example.com");
    expect(parent.querySelectorAll(".cm-md-link")).toHaveLength(4);
    expect(find("[data-lore-path]")?.dataset.lorePath).toBe("正文.md");
    expect(lines()[2]).toBe("");
    expect(lines()[4]).toContain("无网络");
    expect(readImage).toHaveBeenCalledExactlyOnceWith("设定/图.png", expect.any(Function));
    expect(find("img[src]")).toBeNull();
    core.setContent(id, text.replace("[书目]: https://example.org", ""));
    expect(lines()[0]).toContain("[正文][书目]");
  });
  it.each([
    ["[引用][甲 乙]", "> [甲\n> 乙]: 目标.md"],
    ["> [引用][甲\n> 乙]", "[甲 乙]: 目标.md"],
    ["> [甲\n> 乙]", "[甲 乙]: 目标.md"],
    ["> [甲\n> 乙][]", "[甲 乙]: 目标.md"],
    ["[引用][甲 > 乙]", "> [甲\n> 乙]: 错误.md\n\n[甲 > 乙]: 目标.md"],
  ])("omits only parsed blockquote prefixes in %s with %s", (link, definition) => {
    const { find, core } = mount(link + "\n\n" + definition + "\n\n[甲 > 乙]: 错误.md\n");
    core.setPresentation("reading");
    expect(find(".cm-md-link")?.dataset.lorePath).toBe("设定/目标.md");
  });
  it("keeps first definitions in source order while text chunks move and change context", () => {
    const intro = "[引文][甲  乙] [第二条][丙] [尾注]\n\n";
    const body = "正文。\n\n".repeat(480);
    const first = "> [甲 乙]: 首选.md\n\n";
    const next = "- [丙]:\n  <乙.md>\n\n[甲\n乙]: 候补.md\n\n";
    const source = intro + "~~~\n[尾注]: 代码.md\n~~~\n\n" + body + first + body + next;
    const { core, view, parent } = mount(source);
    const links = () => {
      expect(forceParsing(view, view.state.doc.length, 1000)).toBe(true);
      return Array.from(
        parent.querySelectorAll<HTMLElement>("[data-lore-path]"),
        (el) => el.dataset.lorePath,
      );
    };
    expect(links()).toEqual(["设定/首选.md", "设定/乙.md"]);
    core.dispatch({ changes: { from: intro.length, insert: "新段。\n\n" } });
    expect(links()).toEqual(["设定/首选.md", "设定/乙.md"]);
    const pos = core.getText(id).indexOf(first);
    core.dispatch({ changes: { from: pos, to: pos + first.length } });
    expect(links()).toEqual(["设定/候补.md", "设定/乙.md"]);
    core.dispatch({ changes: { from: pos, insert: "~~~\n" } });
    expect(links()).toEqual([]);
  });
  it("does not introduce invalid multi-line replacements", () => {
    const source = "[跨行\n链接](https://example.org) **第一行\n第二行**\n\n> **段首\n> 段末**\n";
    const { core, lines, find } = mount(source);
    expect(find(".cm-md-link")).not.toBeNull();
    expect(lines().join("\n")).toContain("跨行\n链接 第一行\n第二行");
    core.setPresentation("source");
    expect(lines().join("\n")).toBe(source);
  });
  it("preserves selection, history, Mod marks and the latest external version across modes", () => {
    const text = "# 题记\n\n**春天**\n";
    const { core, find, view, lines, onDocumentChange, select } = mount(text);
    core.setDecorationProviders([() => [Decoration.mark({ class: "cm-test-mark" }).range(7, 9)]]);
    core.dispatch({ changes: { from: text.length, insert: "作者" } });
    select(7, 9);
    const before = core.getSelection();
    core.setPresentation("reading");
    expect(view.state.readOnly).toBe(true);
    expect(view.contentDOM.contentEditable).toBe("false");
    expect(find(".cm-syntax-marker")).toBeNull();
    expect(find(".cm-test-mark")).not.toBeNull();
    core.dispatch({ changes: { from: 0, insert: "不应写入" } });
    expect(core.getText(id)).toBe(text + "作者");
    core.setPresentation("source");
    expect(lines().join("\n")).toBe(text + "作者");
    expect(find(".cm-test-mark")).toBeNull();
    expect(core.getSelection()).toEqual(before);
    expect(undoDepth(view.state)).toBe(1);
    expect(undo(view)).toBe(true);
    expect(core.getText(id)).toBe(text);
    core.setPresentation("formatted");
    expect(find(".cm-md-strong")).not.toBeNull();
    core.setPresentation("reading");
    core.setContent(id, "# 外部版本\n");
    expect(find(".cm-md-h1")?.textContent).toBe("外部版本");
    expect(onDocumentChange).toHaveBeenCalledTimes(2);
    core.openDocument("章节.md", "# 章节\n- [ ] **一**\n", "chapter");
    core.showDocument("章节.md");
    expect(find(".cm-md-task-box")).toBeNull();
    expect(find(".cm-chapter-title")?.textContent).toBe("章节");
    expect(find(".cm-content")?.contentEditable).toBe("false");
    core.setPresentation("formatted");
    core.showDocument(id);
    expect(find(".cm-content")?.contentEditable).toBe("true");
  });
  it.each([EditorView.editable.of(false), EditorState.readOnly.of(true)])(
    "locks tasks, formatting and undo while a Mod makes the view read-only",
    (extension) => {
      const source = "- [ ] 事项\n";
      const { core, view, find, select, onDocumentChange } = mount(source);
      core.dispatch({ changes: { from: source.length, insert: "尾" } });
      core.setExtensions([{ extension }]);
      expect(find(".cm-md-task-box")?.getAttribute("role")).toBe("img");
      find(".cm-md-task-box")?.click();
      select(6, 8);
      expect(core.toggleEmphasis("bold")).toBe(false);
      expect(core.canChangeHistory("undo")).toBe(false);
      expect(core.changeHistory("undo")).toBe(false);
      view.contentDOM.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "historyUndo",
          bubbles: true,
          cancelable: true,
        }),
      );
      for (const key of ["Enter", "Backspace", "z"]) {
        runScopeHandlers(
          view,
          new KeyboardEvent("keydown", { key, ctrlKey: key === "z" }),
          "editor",
        );
      }
      expect(undoDepth(view.state)).toBe(1);
      expect(core.getText(id)).toBe(source + "尾");
      expect(onDocumentChange).toHaveBeenCalledTimes(1);
      core.setExtensions([]);
      expect(find(".cm-md-task-box")?.getAttribute("role")).toBe("checkbox");
      expect(undo(view)).toBe(true);
      expect(core.getText(id)).toBe(source);
      core.setExtensions([{ extension }]);
      view.contentDOM.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "historyRedo",
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(core.getText(id)).toBe(source);
      core.setContent(id, source + "外部");
      expect(core.getText(id)).toBe(source + "外部");
    },
  );
  it("resolves relative files only within a vault", () => {
    expect(resolveRelativePath(id, "../地%20图.png?version=1")).toBe("地 图.png");
    expect(resolveRelativePath(id, "./图.png")).toBe("设定/图.png");
    for (const src of [
      "data:text/html,body",
      "https://example.org/a.png",
      "//外部/a.png",
      "../../x.png",
      "../.lore/a.png",
      "..%2f..%2fa.png",
      "C:/images/pic.png",
      "%ZZ",
    ]) {
      expect(resolveRelativePath(id, src)).toBeNull();
    }
  });
});

it("reveals closing markers before backward deletion at the end of a span", () => {
  const spans = ["**粗体**", "*斜体*", "[链接](目录.md)", "![图片](图.png)", "`变量`", "~~删除~~"];
  const text = spans.join("\n\n") + "\n";
  const { lines, select, core } = mount(text);
  for (const [index, span] of spans.entries()) {
    select(text.indexOf(span) + span.length);
    expect(lines()[index * 2]).toContain(span.slice(-1));
  }
  core.setPresentation("reading");
  expect(lines()[spans.length * 2 - 2]).toBe("删除");
});
