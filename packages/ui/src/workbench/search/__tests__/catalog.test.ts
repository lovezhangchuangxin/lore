import { describe, expect, it } from "vitest";
import { catalog, numeral, jumpMatches, type Destination } from "../catalog";

const chapter = (title: string, volume: string) => ({
  title,
  fileName: title + ".md",
  entryKey: title,
  relPath: "书/正文/" + (volume ? volume + "/" : "") + title + ".md",
});
const chapters = catalog({
  books: [
    {
      name: "书",
      relPath: "书",
      entryKey: "book",
      chapters: [chapter("序章", "")],
      volumes: ["卷外", "第一卷", "第二卷"].map((name, i) => ({
        name,
        entryKey: name,
        relPath: "书/正文/" + name,
        chapters: [
          chapter(i === 2 ? "第十二章 雨" : "第12章 灯", name),
          chapter("第112章 风", name),
        ],
      })),
      documents: [],
      directories: [],
    },
  ],
  documents: [],
  directories: [],
  notices: [],
});
const current = chapters.at(-1)!;
const options = { current, titles: new Map(), recent: [] };
describe("快速跳转", () => {
  it.each(["12", "十二", "１２", "第十二章"])("按完整章号 %s 匹配，当前卷优先", (q) => {
    const found = jumpMatches(chapters, q, options);
    expect(found.map((x) => x.title)).toEqual(["第十二章 雨", "第12章 灯", "第12章 灯"]);
  });
  it("指定卷号时不按卷的位置推断，按目录位置计入序章", () => {
    for (const q of ["2/12", "第二卷 第十二章", "２／十二"])
      expect(jumpMatches(chapters, q, options).map((x) => x.position)).toEqual([6]);
    expect(jumpMatches(chapters, "2", { ...options, ordinal: true })[0]?.title).toBe("第12章 灯");
    expect(jumpMatches(chapters, "12", { ...options, ordinal: true })).toEqual([]);
  });
  it("保留文件名、路径、数字副标题，精确标题超过当前书的片段", () => {
    const note: Destination = {
      kind: "document",
      title: "雨",
      path: "设定/大纲.md",
      entryKey: "n",
    };
    const all = [...chapters, note];
    for (const q of ["雨", "大纲.md", "设定/大纲"])
      expect(jumpMatches(all, q, options)[0]).toEqual(note);
    const titles = new Map([[current.path, "第112章 12点"]]);
    expect(jumpMatches(all, "12", { ...options, titles }).at(-1)?.title).toBe("第112章 12点");
  });
  it("空输入只有一份最近项，目录位置不受最近访问排序影响", () => {
    const opts = { ...options, recent: [current.path] };
    const found = jumpMatches(chapters, "", opts);
    expect(found[0]).toEqual(current);
    expect(found).toHaveLength(chapters.length);
    expect(jumpMatches(chapters, "", { ...opts, ordinal: true }).map((x) => x.position)).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ]);
  });
  it("两千章中排除章号部分的子串", () => {
    const entries = Array.from({ length: 2000 }, (_, i) => ({
      ...current,
      title: "第" + (i + 1) + "章",
      path: "正文/第" + (i + 1) + "章.md",
    }));
    expect(jumpMatches(entries, "12", options)).toEqual([entries[11]]);
  });
  it("支持中文数字与混排，拒绝超出精确整数的数字", () => {
    expect(
      ["十六", "一百零五", "二〇二六", "1万2千", "两亿三千万", "字", "99999999999999999"].map(
        numeral,
      ),
    ).toEqual([16, 105, 2026, 12000, 230000000, null, null]);
  });
});
