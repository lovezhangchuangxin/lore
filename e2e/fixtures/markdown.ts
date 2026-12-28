import { expect, type Page } from "@playwright/test";
import { installTauriMock } from "./tauri-mock";
import { chooseMockVault, enableMobileEditing } from "../helpers";

export function androidEditor(chrome: 119 | 133 = 133) {
  return {
    viewport: { width: 360, height: 740 },
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" +
      chrome +
      ".0.0.0 Mobile Safari/537.36",
  };
}

const note = "随笔.md";
const linked = "时间表.md";
const lines = [
  "# 渡口随笔",
  "",
  "夜里 **忽然** 起风，*远处* 传来钟声。~~六点~~ 七点。",
  "",
  "> “今晚还走吗？”",
  "",
  "- [x] 初稿",
  "- [ ] 核对 [时间表](时间表.md)",
  "  - 对照旧站牌",
  "",
  "| 章节 | 地点 | 状态 |",
  "| :-- | :--: | --: |",
  "| 一 | 河岸 | 已完成 |",
  "| 二 | | 待定 |",
  "",
  "~~~ts",
  "const text = '夜色'",
  "~~~",
  "",
  "---",
  "",
  "<b>字面文字</b>",
  "",
  "![图](灯.png) ![外部](https://images.example.org/light.png)",
  "",
  "写到这里。",
  "",
];
export const source = lines.join("\n");
const imageData =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const book = "夜行船";
export const chapter = {
  title: "第1章 渡口",
  fileName: "第1章 渡口.md",
  relPath: book + "/正文/第1章 渡口.md",
};
const file = (content: string) => ({
  content,
  encoding: "UTF-8",
  bom: false,
  newline: "lf" as const,
});
export const chapterContent = "# 渡口\n- 列表\n**你好** 和 *再见*。\n“船快开了。”\n";
export const shortRows = "| A | B | C |\n| --- | --- | --- |\n甲\n| 甲 |\n甲|乙\n甲|乙\\\n\n";

export async function openNote(page: Page, mobile = false, content = source) {
  await installTauriMock(page, {
    vaultTree: {
      books: [{ name: book, relPath: book, chapters: [chapter], volumes: [] }],
      documents: [note, linked].map((path) => ({
        title: path.slice(0, -3),
        fileName: path,
        relPath: path,
      })),
    },
    chapters: {
      [note]: file(content),
      [linked]: file("# 航班\n\n今晚停航。\n"),
      [chapter.relPath]: file(chapterContent),
    },
    images: { "灯.png": imageData },
  });
  await chooseMockVault(page, book);
  if (mobile) await page.getByRole("tab", { name: "文件" }).click();
  await page.getByText("随笔", { exact: true }).first().click();
  await expect(page.locator(".cm-content")).toBeFocused();
}

export async function editNote(page: Page, mobile = false, content = source) {
  await openNote(page, mobile, content);
  if (mobile) await enableMobileEditing(page);
}

export function editorButton(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

export function documentText(page: Page) {
  return page.evaluate((path) => window.__loreWorkbench.runtime.editorCore.getText(path), note);
}

export async function placeCaret(page: Page, offset: number, head = offset) {
  await page.evaluate(
    ({ anchor, head: end }) => {
      const core = window.__loreWorkbench.runtime.editorCore;
      core.dispatch({ selection: { anchor, head: end }, scrollIntoView: true });
      core.focus();
    },
    { anchor: offset, head },
  );
}
