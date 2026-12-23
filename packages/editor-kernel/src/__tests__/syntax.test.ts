import { describe, expect, it } from "vitest";

import { parseChapterDocument, parseChapterLine } from "../syntax";

function kinds(text: string): string[] {
  return parseChapterLine(text, 0, true).marks.map(
    (mark) => `${mark.kind}:${text.slice(mark.from, mark.to)}`,
  );
}

describe("chapter syntax", () => {
  it("styles the first-line chapter title and hides the marker", () => {
    const parsed = parseChapterLine("# 第1章 初入", 0, true);
    expect(parsed.heading).toBe("title");
    expect(parsed.markers).toEqual([{ from: 0, to: 2 }]);
    expect(parsed.marks).toEqual([]);
  });

  it("treats a non-first-line `# ` as plain text", () => {
    expect(parseChapterLine("# 不是标题", 0, false).heading).toBeNull();
    expect(parseChapterLine("## 小节", 0, true).heading).toBe("h2");
    expect(parseChapterLine("### 小节", 0, true).heading).toBe("h3");
    expect(parseChapterLine("## 小节", 0, true).marks).toEqual([]);
  });

  it("parses bold, italic and bold-italic", () => {
    expect(kinds("**重要**")).toEqual(["strong:重要"]);
    expect(kinds("*强调*")).toEqual(["em:强调"]);
    expect(kinds("***重要***")).toEqual(["strong-em:重要"]);
  });

  it("requires boundary characters around markers", () => {
    expect(kinds("3*4*5")).toEqual([]);
    expect(kinds("这是**粗体**文字")).toEqual([]);
    expect(kinds("这是 **粗体** 文字")).toEqual(["strong:粗体"]);
    expect(kinds("**重要**，后面")).toEqual(["strong:重要"]);
    expect(kinds("（*强调*）。")).toEqual(["em:强调"]);
  });

  it("leaves unclosed or mismatched markers as text", () => {
    expect(kinds("**没有闭合")).toEqual([]);
    expect(kinds("*斜体**")).toEqual([]);
    expect(kinds("`**代码**`")).toEqual(["strong:代码"]);
  });

  it("handles escaped asterisks", () => {
    const parsed = parseChapterLine("\\*不是斜体\\*", 0, true);
    expect(parsed.marks).toEqual([]);
    expect(parsed.markers).toEqual([
      { from: 0, to: 1 },
      { from: 6, to: 7 },
    ]);
  });

  it("computes offsets across a document", () => {
    const tokens = parseChapterDocument("# 标题\n\n**重要**\n*强调*");
    expect(tokens[0]?.heading).toBe("title");
    expect(tokens[2]?.marks).toEqual([{ from: 8, to: 10, kind: "strong" }]);
    expect(tokens[3]?.marks).toEqual([{ from: 14, to: 16, kind: "em" }]);
  });
});
