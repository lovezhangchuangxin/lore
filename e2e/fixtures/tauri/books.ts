import type { SaveResult } from "../../../packages/host/src/index";
import type { MockChapter, MockVaultTree } from "./types";

export const FIRST_VAULT = "/mock/vault";
export const FIRST_VERSION: SaveResult = {
  mtimeMs: 1000,
  hash: "1".repeat(64),
  fileKey: "f".repeat(64),
};
/** A second vault with the very same book layout, so relative paths collide. */
export const SECOND_VAULT = "/mock/vault-copy";

export const CHAPTER_PATHS = {
  first: "示例书/正文/第1章 初入.md",
  second: "示例书/正文/第2章 夜雨.md",
  third: "示例书/正文/第3章 输入法测试.md",
  dialogue: "示例书/正文/第4章 对话.md",
  fifth: "示例书/正文/第5章 长夜.md",
  sixth: "示例书/正文/第6章 再长.md",
} as const;

export const FIRST_CHAPTER_CONTENT = "# 第1章 初入\n\n**重要** 段落。\n\n正文第一行。";
export const SECOND_CHAPTER_CONTENT = "# 第2章 夜雨\n\n旧编码的章节。";

export const DIALOGUE_CHAPTER: MockChapter = {
  content: "# 第4章 对话\n\n“你来了。”他说，“坐下吧。”\n\n「好。」她答道。\n\n没有引号的一行。",
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
};

export const LONG_CHAPTER: MockChapter = {
  content: `# 第5章 长夜\n\n${Array.from(
    { length: 80 },
    (_, index) =>
      `第${index + 1}段。夜色像一层湿布，慢慢压在窗棂上，屋里只剩下笔尖划过纸面的声音。`,
  ).join("\n\n")}`,
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
};

export const LONGER_CHAPTER: MockChapter = {
  content: `# 第6章 再长\n\n${Array.from(
    { length: 120 },
    (_, index) =>
      `再长第${index + 1}段。窗外的雨没有停，屋里的人也没有再说话，只有灯芯偶尔响一声。`,
  ).join("\n\n")}`,
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
};

interface DefaultChapterSpec {
  readonly path: string;
  readonly title: string;
  readonly fileName: string;
  readonly file: MockChapter;
}

const DEFAULT_CHAPTER_SPECS: ReadonlyArray<DefaultChapterSpec> = [
  {
    path: CHAPTER_PATHS.first,
    title: "第1章 初入",
    fileName: "第1章 初入.md",
    file: {
      content: FIRST_CHAPTER_CONTENT,
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
    },
  },
  {
    path: CHAPTER_PATHS.second,
    title: "第2章 夜雨",
    fileName: "第2章 夜雨.md",
    file: {
      content: SECOND_CHAPTER_CONTENT,
      encoding: "GBK",
      newline: "crlf",
      bom: false,
    },
  },
  {
    path: CHAPTER_PATHS.third,
    title: "第3章 输入法测试",
    fileName: "第3章 输入法测试.md",
    file: {
      content: "# 输入法测试\n\n他推开门，屋里没有人。\n\n## 小节 一\n\n夜雨敲窗。",
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
    },
  },
  {
    path: CHAPTER_PATHS.dialogue,
    title: "第4章 对话",
    fileName: "第4章 对话.md",
    file: DIALOGUE_CHAPTER,
  },
  {
    path: CHAPTER_PATHS.fifth,
    title: "第5章 长夜",
    fileName: "第5章 长夜.md",
    file: LONG_CHAPTER,
  },
  {
    path: CHAPTER_PATHS.sixth,
    title: "第6章 再长",
    fileName: "第6章 再长.md",
    file: LONGER_CHAPTER,
  },
];

export const DEFAULT_CHAPTERS = Object.fromEntries(
  DEFAULT_CHAPTER_SPECS.map(({ path, file }) => [path, file]),
) as Record<string, MockChapter>;

export const DEFAULT_BOOK_NAME = "示例书";

export const DEFAULT_VAULT_TREE: MockVaultTree = {
  books: [
    {
      name: DEFAULT_BOOK_NAME,
      relPath: DEFAULT_BOOK_NAME,
      chapters: DEFAULT_CHAPTER_SPECS.map(({ path, title, fileName }) => ({
        title,
        relPath: path,
        fileName,
      })),
      volumes: [],
    },
  ],
};
