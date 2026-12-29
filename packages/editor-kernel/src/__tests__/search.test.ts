import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { it, expect } from "vitest";
import { matches, occurrences, rangeAt, replacements } from "../search/matching";
import { displayPosition, projectText, sourceRange } from "../search/projection";
import { A, B, setup } from "./fixtures/editor";
import samples from "./fixtures/search.json";
it.each(samples)("与原生索引共享章节排版样例 %s", (source, expected) => {
  expect(projectText(source!, "chapter").text).toBe(expected);
});

it("章节只隐藏符合章节语法的标记，标题与命中按 UTF-16 映射", () => {
  const source = "# 𠮷🌒\n## 渡口\n3*4*5，**铜铃**，旧日\\*";
  const set = matches(source, "chapter", "，铜铃，", false, false);
  expect(set.projection.text).toBe("𠮷🌒\n渡口\n3*4*5，铜铃，旧日*");
  expect(set.projection.headings.map((h) => [h.line, h.title])).toEqual([
    [1, "𠮷🌒"],
    [2, "渡口"],
  ]);
  expect(set.positions).toEqual([13]);
  const range = rangeAt(set, 0);
  expect(source.slice(range.from, range.to)).toBe("，**铜铃**，");
  expect(displayPosition(set.projection, source.indexOf("铜"))).toBe(14);
  expect(replacements(set, "钟声", "all")).toEqual({ changes: [], skipped: 1 });
});
it("链接正文、引用、实体、代码与表格分别遵循排版规则", () => {
  const source =
    "# *题*\n\n[铜铃](目标.md) [后记][id] &amp; 𠮷\n\n[id]: /秘密\n\n~~~\n# 示例\n~~~\n\n|甲|乙|\n|---|---|\n|铜|铃|";
  const p = projectText(source, "document");
  expect(p.text).toContain("铜铃 后记 & 𠮷");
  expect(p.text).not.toMatch(/目标|秘密|\[id\]|~~~|---/);
  expect(p.text).toContain("# 示例");
  expect(p.headings.map((h) => h.title)).toEqual(["题"]);
  expect(occurrences(p.text, "铜铃", false)).toHaveLength(1);
  const i = p.text.indexOf("&");
  const range = sourceRange(p, i, i + 1);
  expect(source.slice(range.from, range.to)).toBe("&amp;");
  expect(displayPosition(p, range.from + 2)).toBe(i);
  expect(replacements(matches(source, "document", "&", true, false), "和", 0).skipped).toBe(1);
  expect(matches(source, "document", "目标", true, true).positions).toHaveLength(1);
});
it("忽略英文大小写不改变特殊字符坐标，计数按从左到右不重叠", () => {
  expect(occurrences("İ🌒𠮷aAA", "aa", false)).toEqual([5]);
  expect(occurrences("İ🌒𠮷aAA", "aa", true)).toEqual([]);
  expect(occurrences("人人人人人", "人人", false)).toEqual([0, 2]);
  expect(occurrences("铜铃", "", false)).toEqual([]);
});
it("安全项保留粗体和链接，跨边界的命中计入跳过，全部替换只需一步撤销", () => {
  const source = "**铜铃** [铜铃](铜铃.md) **铜**铃 铜铃";
  const { core, parent } = setup();
  core.openDocument(A, source, "document");
  core.mount(parent);
  expect(core.find.start("铜铃", false)?.count).toBe(4);
  expect(core.find.step(-1)).toMatchObject({ index: 3, wrapped: true });
  const batch = core.find.prepare("风铃", true)!;
  expect(batch).toMatchObject({ count: 3, skipped: 1 });
  expect(batch.apply()).toBe(true);
  expect(batch.apply()).toBe(false);
  expect(core.getText(A)).toBe("**风铃** [风铃](铜铃.md) **铜**铃 风铃");
  expect(core.changeHistory("undo")).toBe(true);
  expect(core.getText(A)).toBe(source);
  expect(core.changeHistory("undo")).toBe(false);
});
it("删除会破坏原有格式时仅处理安全项，新建标记也需手动核对", () => {
  const set = matches("**字** 和 字", "chapter", "字", false, false);
  expect(replacements(set, "", "all")).toEqual({
    changes: [{ from: 8, to: 9, insert: "" }],
    skipped: 1,
  });
  expect(replacements(set, "**改**", 1).skipped).toBe(1);
});
it("预览绑定当前版本、文档和模式，不替换过期或已另选的命中", () => {
  const { core, parent } = setup();
  core.openDocument(A, "**甲** 甲");
  core.mount(parent);
  core.find.start("甲", false);
  const first = core.find.prepare("乙", false)!;
  core.find.step(-1);
  expect(first.apply()).toBe(false);
  const plan = core.find.prepare("乙", true)!;
  core.dispatch({ changes: { from: 0, insert: "\n" } });
  expect(plan.apply()).toBe(false);
  expect(core.find.step(1)).toBeNull();
  core.find.start("甲", false);
  const old = core.find.prepare("乙", true)!;
  core.openDocument(B, "甲");
  core.showDocument(B);
  expect(old.apply()).toBe(false);
  core.showDocument(A);
  core.setPresentation("source");
  expect(old.apply()).toBe(false);
  expect(core.find.start("**", true)?.count).toBe(2);
  expect(core.find.prepare("", true)!.apply()).toBe(true);
  expect(core.getText(A)).toBe("\n甲 甲");
});
it.each([EditorState.readOnly.of(true), EditorView.editable.of(false)])(
  "只读 Mod 与阅读锁下可浏览但不可替换",
  (extension) => {
    const { core, parent } = setup();
    core.openDocument(A, "甲乙甲");
    core.mount(parent);
    core.find.start("甲", false);
    const draft = core.find.prepare("丙", true)!;
    core.setExtensions([{ extension }]);
    expect(draft.apply()).toBe(false);
    expect(core.find.prepare("", false)).toBeNull();
    core.setExtensions([]);
    core.setPresentation("reading");
    expect(core.find.start("甲", false, false, 0, 2)?.count).toBe(1);
    expect(core.find.prepare("", true)).toBeNull();
    expect(core.getText(A)).toBe("甲乙甲");
  },
);
it("单字重复出现只装饰当前视口，清空不改稿", () => {
  const { parent, core } = setup();
  const text = "铜".repeat(100) + "\n";
  core.openDocument(A, text.repeat(1000));
  core.mount(parent);
  expect(core.find.start("铜", false, false)?.count).toBe(100000);
  expect(parent.querySelectorAll(".cm-lore-match").length).toBeLessThan(10000);
  core.find.clear();
  expect(parent.querySelectorAll(".cm-lore-match")).toHaveLength(0);
  expect(core.canChangeHistory("undo")).toBe(false);
});

it("排版检索复用多行引用定义，单元格不拼词也不额外计段", () => {
  const source =
    "> [铜铃][前\n> 文]\n\n[前 文]: /隐藏\n\n| 点 | 灯 |\n| --- | --- |\n| **铜** | 铃 | 多余 |\n\n下一段";
  const p = projectText(source, "document");
  expect(p.text).toContain("铜铃");
  expect(p.text).not.toMatch(/隐藏|多余|前|文|\|/);
  expect(p.text).toContain("点\t灯\n\n铜\t铃");
  expect(occurrences(p.text, "铜铃", true)).toHaveLength(1);
  const offset = p.text.indexOf("下一段");
  const where = sourceRange(p, offset, offset + 3);
  expect(source.slice(where.from, where.to)).toBe("下一段");
  expect(p.text.slice(p.text.indexOf("点"), offset).split("\n").length).toBe(5);
});

it("多码点实体映射到完整原文，序号和缩进代码跟随排版", () => {
  const source = "1. **铜铃**\n\n结尾&NotEqualTilde;。\n\n    # 示例\n    下一行";
  const p = projectText(source, "document");
  expect(p.text).toBe("1.铜铃\n\n结尾≂̸。\n\n# 示例\n下一行");
  const i = p.text.indexOf("≂");
  for (const at of [i, i + 1]) {
    const range = sourceRange(p, at, at + 1);
    expect(source.slice(range.from, range.to)).toBe("&NotEqualTilde;");
  }
  expect(replacements(matches(source, "document", "≂", false, false), "=", 0).skipped).toBe(1);
});
