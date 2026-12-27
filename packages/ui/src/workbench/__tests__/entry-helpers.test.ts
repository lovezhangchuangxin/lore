import { describe, expect, it } from "vitest";

import type { BookSummary, DocumentSummary, VaultTree } from "@loreapp/host";

import {
  actionsFor,
  bookTarget,
  chapterTarget,
  deleteConfirmOptions,
  directoryTarget,
  documentTarget,
  renamePromptOptions,
  volumeTarget,
} from "../actions";
import { newlineLabel, saveStateLabel, sourceStem } from "../format";
import { parseReadBlocks } from "../read-blocks";
import { bookChapterCount, findBookForPath, pathBasename } from "../tree";

const chapter = {
  entryKey: "a".repeat(64),
  title: "第1章 初入",
  relPath: "书/正文/第1章.md",
  fileName: "第1章.md",
};
const documentSummary: DocumentSummary = {
  entryKey: "b".repeat(64),
  title: "设定",
  relPath: "书/设定.md",
  fileName: "设定.md",
};
const book: BookSummary = {
  entryKey: "c".repeat(64),
  name: "书",
  relPath: "书",
  chapters: [chapter],
  volumes: [
    {
      entryKey: "d".repeat(64),
      name: "卷一",
      relPath: "书/正文/卷一",
      chapters: [
        {
          entryKey: "e".repeat(64),
          title: "第2章",
          relPath: "书/正文/卷一/第2章.md",
          fileName: "第2章.md",
        },
      ],
    },
  ],
  directories: [],
  documents: [documentSummary],
};
const tree: VaultTree = { books: [book], directories: [], documents: [], notices: [] };

describe("entry actions and prompts", () => {
  it("builds targets without unused ownership metadata", () => {
    expect(chapterTarget(chapter)).toEqual({
      kind: "chapter",
      relPath: chapter.relPath,
      title: chapter.title,
      initialName: chapter.title,
    });
    expect(
      directoryTarget({
        entryKey: "f".repeat(64),
        name: "设定",
        relPath: "设定",
        directories: [],
        documents: [],
      }),
    ).toEqual({
      kind: "directory",
      relPath: "设定",
      title: "设定",
      initialName: "设定",
    });
    expect(documentTarget(documentSummary)).toMatchObject({
      kind: "document",
      relPath: "书/设定.md",
      initialName: "设定",
    });
  });

  it("keeps book ownership on book and volume targets for new-chapter", () => {
    expect(bookTarget(book)).toMatchObject({ bookRelPath: "书", initialName: "书" });
    expect(volumeTarget(book, "卷一", "书/正文/卷一")).toMatchObject({
      bookRelPath: "书",
      newChapterInVolume: "卷一",
      initialName: "卷一",
    });
  });

  it("keeps file creation and book management within the host's path-specific actions", () => {
    const target = bookTarget(book);
    expect(actionsFor(target, undefined, "files").map(({ id }) => id)).toEqual([
      "new-document",
      "new-directory",
      "import-document",
    ]);
    expect(actionsFor(target, undefined, "manage").map(({ id }) => id)).toEqual([
      "rename",
      "delete",
    ]);
    const allowed = { "": ["new-directory"], 书: ["new-document"], "书/设定": ["rename"] };
    expect(actionsFor(target, allowed, "files").map(({ id }) => id)).toEqual(["new-document"]);
    expect(actionsFor(target, allowed, "manage")).toEqual([]);
    expect(actionsFor({ ...target, relPath: "设定" }, allowed)).toEqual([]);
    expect(actionsFor({ ...target, relPath: "constructor" }, allowed)).toEqual([]);
  });

  it("builds rename and delete copy from the entry kind", () => {
    expect(renamePromptOptions(chapterTarget(chapter))).toMatchObject({
      title: "修改章节标题",
      label: "章节标题",
    });
    expect(renamePromptOptions(documentTarget(documentSummary))).toMatchObject({
      label: "文件名",
      initial: "设定",
    });
    expect(deleteConfirmOptions(bookTarget(book))).toMatchObject({
      title: "删除书",
      detail: "其中的章节、子目录和文档也会一并删除。",
    });
    expect(deleteConfirmOptions(chapterTarget(chapter))).toMatchObject({
      title: "删除章节",
      detail: "文件将从书库中删除。",
    });
  });
});

describe("workbench formatting and read model", () => {
  it("derives import titles from file stems", () => {
    expect(sourceStem("/tmp/夜的命名术.txt")).toBe("夜的命名术");
    expect(sourceStem("C:\\notes\\设定.md")).toBe("设定");
    expect(sourceStem(".hidden")).toBe("导入内容");
  });

  it("keeps save and newline labels stable", () => {
    expect(newlineLabel("crlf")).toBe("CRLF");
    expect(newlineLabel("lf")).toBe("LF");
    expect(saveStateLabel({ saveState: "saving" })).toBe("保存中…");
    expect(saveStateLabel({ saveState: "error" })).toBe("保存失败");
  });

  it("parses reading-mode blocks and keeps intentional empty paragraphs", () => {
    expect(parseReadBlocks("# 标题\n\n### 小节\n\n\n## 二级\n正文\n")).toEqual([
      { kind: "title", text: "标题" },
      { kind: "empty", text: "" },
      { kind: "h3", text: "小节" },
      { kind: "empty", text: "" },
      { kind: "empty", text: "" },
      { kind: "h2", text: "二级" },
      { kind: "p", text: "正文" },
    ]);
  });

  it("only treats the first line as a chapter title in reading mode", () => {
    expect(parseReadBlocks("# 章节\n# 不是标题\n正文\n")).toEqual([
      { kind: "title", text: "章节" },
      { kind: "p", text: "# 不是标题" },
      { kind: "p", text: "正文" },
    ]);
  });

  it("derives tree labels and chapter counts", () => {
    expect(bookChapterCount(book)).toBe(2);
    expect(findBookForPath(tree, chapter.relPath)).toBe(book);
    expect(pathBasename("书")).toBe("书");
    expect(pathBasename("书/设定")).toBe("设定");
    expect(pathBasename("设定/人物")).toBe("人物");
  });
});
