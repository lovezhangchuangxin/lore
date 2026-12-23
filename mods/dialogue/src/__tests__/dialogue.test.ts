import { describe, expect, it } from "vitest";

import { findDialogueRanges } from "../dialogue";

function marked(line: string): string[] {
  return findDialogueRanges(line).map((span) => line.slice(span.from, span.to));
}

describe("findDialogueRanges", () => {
  it("marks dialogue in Chinese curly quotes, corner brackets and double corner brackets", () => {
    expect(marked("“你来了。”他说。")).toEqual(["“你来了。”"]);
    expect(marked("「好。」她答道。")).toEqual(["「好。」"]);
    expect(marked("『走吧。』")).toEqual(["『走吧。』"]);
  });

  it("marks every pair on a line and keeps their offsets", () => {
    const line = "“你来了。”他说，“坐下吧。”";
    expect(marked(line)).toEqual(["“你来了。”", "“坐下吧。”"]);
    expect(findDialogueRanges(line)).toEqual([
      { from: 0, to: 6 },
      { from: 9, to: 15 },
    ]);
  });

  it("leaves unquoted text alone", () => {
    expect(marked("没有引号的一行。")).toEqual([]);
    expect(marked("")).toEqual([]);
    // Half-width quotes are not dialogue marks.
    expect(marked('他说"你好"')).toEqual([]);
  });

  it("ignores quotes that are not closed on the same line", () => {
    // Dialogue continuing in the next paragraph: neither part is marked.
    expect(marked("“这段对话跨段")).toEqual([]);
    expect(marked("到这里才结束。”")).toEqual([]);
    expect(marked("“开了没合，「换了括号」")).toEqual(["「换了括号」"]);
  });

  it("lets the outer pair win over a nested one", () => {
    expect(marked("“他说「好」。”")).toEqual(["“他说「好」。”"]);
  });

  it("counts offsets in UTF-16 units, like CodeMirror", () => {
    const line = "🙂“好。”";
    expect(findDialogueRanges(line)).toEqual([{ from: 2, to: 6 }]);
  });
});
