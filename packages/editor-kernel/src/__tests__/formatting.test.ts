import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorViewKind } from "@loreapp/mod-api";
import { describe, expect, it } from "vitest";

import { documentExtensions } from "../document/markdown";
import { emphasisTransaction } from "../formatting";

function select(kind: EditorViewKind, text: string, selected: string) {
  const from = text.indexOf(selected);
  return EditorState.create({
    doc: text,
    selection: EditorSelection.single(from + selected.length, from),
    extensions: kind === "document" ? [documentExtensions] : [],
  });
}

describe.each(["chapter", "document"] as const)("%s emphasis", (kind) => {
  it("preserves backward selections and can combine, toggle and remove formatting", () => {
    let state = select(kind, "门外，  雨声  未停。", " 雨声 ");
    for (const [command, expected] of [
      ["bold", "**雨声**"],
      ["italic", "***雨声***"],
      ["bold", "*雨声*"],
      ["italic", "雨声"],
    ] as const) {
      const tr = emphasisTransaction(state, kind, command);
      expect(tr).not.toBeNull();
      state = tr!.state;
      expect(state.doc.toString()).toBe("门外，  " + expected + "  未停。");
      const { anchor, head } = state.selection.main;
      expect(state.sliceDoc(head, anchor)).toBe("雨声");
    }
  });
  it("recognizes the whole span and preserves neighboring punctuation", () => {
    const state = select(kind, "一盏，**灯**。", "**灯**");
    expect(emphasisTransaction(state, kind, "bold")?.newDoc.toString()).toBe("一盏，灯。");
  });
  it("leaves line boundaries, empty selections and read-only content alone", () => {
    for (const target of ["甲\n乙", "", " "]) {
      expect(emphasisTransaction(select(kind, "甲\n乙 ", target), kind, "bold")).toBeNull();
    }
    const locked = EditorState.create({
      doc: "甲",
      selection: { anchor: 0, head: 1 },
      extensions: [EditorState.readOnly.of(true)],
    });
    expect(emphasisTransaction(locked, kind, "bold")).toBeNull();
  });
});

it("respects chapter boundaries without adding spaces", () => {
  expect(
    emphasisTransaction(select("chapter", "孤舟夜雨", "舟夜"), "chapter", "italic"),
  ).toBeNull();
  expect(
    emphasisTransaction(
      select("document", "孤舟夜雨", "舟夜"),
      "document",
      "italic",
    )?.newDoc.toString(),
  ).toBe("孤*舟夜*雨");
});

it("keeps underscores on existing document formatting and rejects code contents", () => {
  expect(
    emphasisTransaction(
      select("document", "__名字__", "名字"),
      "document",
      "italic",
    )?.newDoc.toString(),
  ).toBe("___名字___");
  for (const text of ["~~~\n**原文**\n~~~", "\u0060原文\u0060", "[原稿](原文.md)", "<p>原文</p>"]) {
    expect(emphasisTransaction(select("document", text, "原文"), "document", "bold")).toBeNull();
  }
});

describe.each(["chapter", "document"] as const)("%s structure", (kind) => {
  it("keeps headings intact and permits formatting the title text", () => {
    for (const heading of ["# 标题", "## 标题", "### 标题"]) {
      expect(emphasisTransaction(select(kind, heading, heading), kind, "bold")).toBeNull();
      expect(
        emphasisTransaction(select(kind, heading, "标题"), kind, "bold")?.newDoc.toString(),
      ).toBe(heading.replace("标题", "**标题**"));
    }
  });
});

it("protects Markdown structure, URLs, and reference keys", () => {
  for (const [text, selected] of [
    ["- [ ] 选项"],
    ["- [ ] 选项", "[ ] 选项"],
    ["> 引用"],
    ["1. 会议"],
    ["---"],
    ["标题\n===", "==="],
    ["甲|乙\n---|---", "甲|乙"],
    ["https://example.org", "example"],
    ["[介绍](文档.md)", "介绍](文档"],
    ["[介绍][]\n\n[介绍]: 甲.md", "介绍"],
    ["[介绍]\n\n[介绍]: 甲.md", "介绍"],
    ["**粗体** 文本", "粗体** 文本"],
    ["*a* *b*", "a* *b"],
  ] as const) {
    expect(
      emphasisTransaction(select("document", text, selected ?? text), "document", "bold"),
      text,
    ).toBeNull();
  }
  for (const text of [
    "- [ ] 选项",
    "> 选项",
    "1. 选项",
    "[选项](页面.md)",
    "[选项][名称]",
    "甲|选项\n---|---",
  ]) {
    expect(
      emphasisTransaction(select("document", text, "选项"), "document", "bold")?.newDoc.toString(),
    ).toBe(text.replace("选项", "**选项**"));
  }
});

it("does not expose block syntax by removing emphasis", () => {
  for (const kind of ["chapter", "document"] as const) {
    expect(emphasisTransaction(select(kind, "**# 标题**", "# 标题"), kind, "bold")).toBeNull();
  }
  for (const content of ["~~~", "- [ ] 选项", "---", "> 引文"]) {
    const source = "**" + content + "**\n正文\n正文";
    expect(emphasisTransaction(select("document", source, content), "document", "bold")).toBeNull();
  }
});
