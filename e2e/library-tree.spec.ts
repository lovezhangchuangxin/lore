import { expect, test, type Page } from "@playwright/test";

import {
  installTauriMock,
  type MockChapter,
  type InstallTauriMockOptions,
} from "./fixtures/tauri-mock";
import {
  chooseMockVault,
  chooseRowAction,
  fillPrompt,
  mockState,
  mockEmit,
  queueDialogPaths,
  mobileBooks,
  failNextCommand,
} from "./helpers";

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

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const section = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });
const back = (page: Page) => mockEmit(page, "backButton");

test.describe("移动端书库目录", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 393, height: 852 },
  });

  test.beforeEach(async ({ page }) => {
    await installTauriMock(page, writingLibrary());
    await chooseMockVault(page, "雾港来信");
  });

  test("书架进入正文，文件进入同一本书的资料，资料与根目录的同名文档互不混淆", async ({ page }) => {
    await mobileBooks(page).first().tap();
    await expect(page.getByRole("heading", { name: "雾港来信" })).toHaveCount(1);
    await expect(section(page, "正文")).toHaveAttribute("aria-selected", "true");
    await expect(button(page, "渡口")).toBeVisible();
    await section(page, "资料").tap();
    await expect(button(page, "渡口")).toHaveCount(0);
    await expect(button(page, "大纲")).toBeVisible();
    await back(page);
    await expect(section(page, "书架")).toHaveAttribute("aria-selected", "true");
    await section(page, "文件").tap();
    await expect(page.getByRole("listitem")).toHaveCount(4);
    await button(page, "设定").tap();
    await button(page, "林照").tap();
    await expect(page.locator(".cm-content")).toContainText("独立设定");
    await back(page);
    await back(page);
    await button(page, "雾港来信").tap();
    await expect(section(page, "资料")).toHaveAttribute("aria-selected", "true");
    await button(page, "设定").tap();
    await button(page, "人物").tap();
    const path = page.getByTitle("雾港来信 / 设定", { exact: true });
    await expect(path).toBeVisible();
    await expect(path).toHaveText("雾港来信 / 设定");
    await button(page, "林照").tap();
    await expect(page.locator(".cm-content")).toContainText("最后一名信使");
    await back(page);
    await expect(page.getByRole("heading", { name: "人物" })).toBeVisible();
    await button(page, "返回上一级").tap();
    await expect(page.getByRole("heading", { name: "设定" })).toBeVisible();
    await back(page);
    await expect(section(page, "资料")).toHaveAttribute("aria-selected", "true");
    await section(page, "正文").tap();
    await button(page, "渡口").tap();
    await expect(page.locator(".cm-content")).toContainText("起雾了。");
    await back(page);
    await expect(section(page, "正文")).toHaveAttribute("aria-selected", "true");
    await back(page);
    await expect(section(page, "文件")).toHaveAttribute("aria-selected", "true");
    expect((await mockState(page)).appExited).toBe(0);
  });

  test("空书直达首章，书内新建与导入不产生额外资料目录，取消和失败不改路径", async ({ page }) => {
    await mobileBooks(page).last().tap();
    await expect(button(page, "打开正文")).toHaveCount(0);
    await button(page, "新建第一章").tap();
    await fillPrompt(page, "新建章节", "章节标题", "入城");
    await expect(page.locator(".cm-chapter-title")).toHaveText("入城");
    await expect(page.getByLabel("正文编辑区")).toHaveAttribute("contenteditable", "true");
    await back(page);
    await button(page, "入城").tap();
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
    await back(page);
    await button(page, "书操作").tap();
    await button(page, "新建目录").tap();
    await failNextCommand(page, "mutate_vault");
    await fillPrompt(page, "新建目录", "目录名", "大纲");
    await expect(page.getByRole("alert")).toContainText("新建目录失败");
    await expect(page.getByLabel("目录名")).toHaveValue("大纲");
    await back(page);
    await expect(section(page, "正文")).toHaveAttribute("aria-selected", "true");
    await section(page, "资料").tap();
    await expect(button(page, "新建文档")).toBeVisible();
    await button(page, "新建目录").tap();
    await fillPrompt(page, "新建目录", "目录名", "大纲");
    await button(page, "大纲").tap();
    await button(page, "新建子目录").tap();
    await fillPrompt(page, "新建目录", "目录名", "前传");
    await button(page, "前传").tap();
    await button(page, "新建文档").tap();
    await fillPrompt(page, "新建文档", "文档名", "主线");
    await expect(page.getByLabel("正文编辑区")).toHaveAttribute("contenteditable", "true");
    expect((await mockState(page)).mutations.slice(-3)).toEqual([
      { kind: "createDirectory", parentRelPath: "旧城札记", name: "大纲" },
      { kind: "createDirectory", parentRelPath: "旧城札记/大纲", name: "前传" },
      { kind: "createDocument", parentRelPath: "旧城札记/大纲/前传", title: "主线" },
    ]);
    await back(page);
    await expect(button(page, "主线")).toBeVisible();
    await back(page);
    await back(page);
    await expect(section(page, "资料")).toHaveAttribute("aria-selected", "true");
    const uri = "content://provider/document/doc%3A431";
    await queueDialogPaths(page, [uri, uri]);
    const add = button(page, "新建或导入");
    const pick = button(page, "导入文档到此书");
    await add.tap();
    await pick.tap();
    await expect(page.getByLabel("文档名")).toHaveValue("");
    await back(page);
    await expect(add).toBeFocused();
    expect(
      (await mockState(page)).mutations.filter((m) => m.kind === "importDocument"),
    ).toHaveLength(0);
    await add.tap();
    await pick.tap();
    await fillPrompt(page, "导入文档", "文档名", "旧城地图");
    await button(page, "知道了").tap();
    await expect(page.locator(".cm-content")).toContainText("导入正文");
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
    expect((await mockState(page)).mutations.at(-1)).toEqual({
      kind: "importDocument",
      sourcePath: uri,
      parentRelPath: "旧城札记",
      name: "旧城地图",
    });
    await back(page);
    await expect(button(page, "旧城地图")).toBeVisible();
    await back(page);
    await expect(section(page, "书架")).toHaveAttribute("aria-selected", "true");
  });

  test("目录改名已提交但刷新失败时退到最近的父页，返回不重入，也不重复提交", async ({ page }) => {
    await section(page, "文件").tap();
    await button(page, "雾港来信").tap();
    await button(page, "设定").tap();
    await button(page, "更多操作：设定").tap();
    await button(page, "重命名目录").tap();
    await failNextCommand(page, "scan_vault");
    await fillPrompt(page, "重命名", "名称", "新设定");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("已完成");
    await expect(alert).toContainText("刷新失败");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(section(page, "资料")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("heading", { name: "雾港来信" })).toBeVisible();
    await back(page);
    await expect(section(page, "文件")).toHaveAttribute("aria-selected", "true");
    await expect(alert).toContainText("刷新失败");

    // Foregrounding retries the scan, never the committed rename.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await button(page, "雾港来信").tap();
    await expect(button(page, "新设定")).toBeVisible();
    await expect(button(page, "设定")).toHaveCount(0);
    await button(page, "新设定").tap();
    await expect(button(page, "人物")).toBeVisible();
    const state = await mockState(page);
    expect(state.mutations).toHaveLength(1);
    expect(state.mutations[0]).toMatchObject({
      kind: "rename",
      relPath: "雾港来信/设定",
      newName: "新设定",
    });
    expect(state.appExited).toBe(0);
  });

  test("从文件行新建后打开所属书，改名保留当前页，删除后退到真实上级", async ({ page }) => {
    await section(page, "文件").tap();
    await button(page, "更多操作：旧城札记").tap();
    await button(page, "新建文档").tap();
    await fillPrompt(page, "新建文档", "文档名", "线索");
    await expect(page.locator(".cm-content")).toBeVisible();
    await back(page);
    await expect(section(page, "资料")).toHaveAttribute("aria-selected", "true");
    await expect(button(page, "线索")).toBeVisible();
    await button(page, "书操作").tap();
    await button(page, "重命名书").tap();
    await fillPrompt(page, "重命名书", "名称", "旧城记事");
    await expect(page.getByRole("heading", { name: "旧城记事" })).toBeVisible();
    await expect(button(page, "线索")).toBeVisible();
    await button(page, "书操作").tap();
    await button(page, "删除书").tap();
    const confirm = page.getByRole("dialog", { name: "删除书" });
    await expect(confirm).toContainText("文档也会一并删除");
    await confirm.getByRole("button", { name: "删除", exact: true }).tap();
    await expect(section(page, "文件")).toHaveAttribute("aria-selected", "true");
    await expect(button(page, "旧城记事")).toHaveCount(0);
    await expect(button(page, "雾港来信")).toBeVisible();
    expect((await mockState(page)).appExited).toBe(0);
  });
});
