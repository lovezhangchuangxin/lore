import { expect, test, type Page } from "@playwright/test";

import {
  installTauriMock,
  type MockChapter,
  type InstallTauriMockOptions,
} from "./fixtures/tauri-mock";
import { chooseMockVault, chooseRowAction, fillPrompt, mockState } from "./helpers";

function writingLibrary(): InstallTauriMockOptions {
  const chapters: Record<string, MockChapter> = {};
  function file(path: string, text: string) {
    const title = path.slice(path.lastIndexOf("/") + 1);
    const relPath = path + ".md";
    chapters[relPath] = {
      content: "# " + title + "\n\n" + text,
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
    };
    return { title, fileName: title + ".md", relPath };
  }
  return {
    chapters,
    vaultTree: {
      books: [
        {
          name: "雾港来信",
          relPath: "雾港来信",
          chapters: [file("雾港来信/正文/渡口", "起雾了。")],
          volumes: [],
          directories: [
            {
              name: "设定",
              relPath: "雾港来信/设定",
              directories: [
                {
                  name: "人物",
                  relPath: "雾港来信/设定/人物",
                  directories: [],
                  documents: [file("雾港来信/设定/人物/林照", "最后一名信使")],
                },
              ],
              documents: [],
            },
          ],
          documents: [file("雾港来信/大纲", "信件的去向")],
        },
        { name: "旧城札记", relPath: "旧城札记", chapters: [], volumes: [] },
      ],
      directories: [
        {
          name: "设定",
          relPath: "设定",
          directories: [],
          documents: [file("设定/林照", "独立设定")],
        },
      ],
      documents: [file("随笔", "下雨了。")],
    },
  };
}

function treeRow(page: Page, path: string) {
  return page.locator('.lore-tree-main[data-path="' + path + '"]');
}

test("桌面端：正文、书内资料与根目录同树，键盘可导航，切换标签只展开当前路径", async ({ page }) => {
  await installTauriMock(page, writingLibrary());
  await chooseMockVault(page, "雾港来信");
  const book = treeRow(page, "雾港来信");
  const text = treeRow(page, "雾港来信/正文");
  const folder = treeRow(page, "雾港来信/设定");
  const notes = treeRow(page, "雾港来信/设定/人物/林照.md");
  await expect(book).toHaveAttribute("aria-expanded", "false");
  await book.dispatchEvent("keydown", { key: "ArrowRight", isComposing: true });
  await expect(book).toHaveAttribute("aria-expanded", "false");
  await book.press("ArrowRight");
  await book.press("ArrowRight");
  await expect(text).toBeFocused();
  await expect(treeRow(page, "雾港来信/正文/渡口.md")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowDown");
  await expect(folder).toBeFocused();
  await folder.press("ArrowRight");
  await treeRow(page, "雾港来信/设定/人物").click();
  await notes.click();
  await expect(page.locator(".cm-content")).toContainText("最后一名信使");
  await book.click();
  await treeRow(page, "设定").click();
  await treeRow(page, "设定/林照.md").click();
  await expect(page.locator(".cm-content")).toContainText("独立设定");
  await page.locator('[data-tab-id="雾港来信/设定/人物/林照.md"]').click();
  await expect(notes).toHaveAttribute("aria-current", "page");
  await expect(text).toHaveAttribute("aria-expanded", "false");
  await expect(treeRow(page, "设定/林照.md")).not.toHaveAttribute("aria-current", "page");
  const more = notes.locator("..").getByRole("button", { name: /更多操作/ });
  await more.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "重命名文档" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "正文操作" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["新建章节", "新建卷"]);
  await page.keyboard.press("Escape");
  await chooseRowAction(page, folder.locator(".."), "重命名目录");
  await fillPrompt(page, "重命名", "名称", "世界观");
  await expect(treeRow(page, "雾港来信/世界观/人物/林照.md")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(treeRow(page, "设定/林照.md")).toBeVisible();
});

test("桌面端：从书创建目录和文档使用真实父路径，空正文可直接新建第一章", async ({ page }) => {
  await installTauriMock(page, writingLibrary());
  await chooseMockVault(page, "雾港来信");
  const book = treeRow(page, "旧城札记");
  await chooseRowAction(page, book.locator(".."), "新建目录");
  await fillPrompt(page, "新建目录", "目录名", "大纲");
  await expect(book).toHaveAttribute("aria-expanded", "true");
  await chooseRowAction(page, treeRow(page, "旧城札记/大纲").locator(".."), "新建文档");
  await fillPrompt(page, "新建文档", "文档名", "故事主线");
  await expect(treeRow(page, "旧城札记/大纲/故事主线.md")).toHaveAttribute("aria-current", "page");
  expect((await mockState(page)).mutations).toEqual([
    { kind: "createDirectory", parentRelPath: "旧城札记", name: "大纲" },
    { kind: "createDocument", parentRelPath: "旧城札记/大纲", title: "故事主线" },
  ]);
  await page.getByRole("button", { name: "新建第一章" }).click();
  await fillPrompt(page, "新建章节", "章节标题", "入城");
  await expect(treeRow(page, "旧城札记/正文/入城.md")).toHaveAttribute("aria-current", "page");
  await expect(treeRow(page, "旧城札记/大纲/故事主线.md")).toBeVisible();
});
