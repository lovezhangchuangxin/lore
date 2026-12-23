import { expect, test, type Page } from "@playwright/test";

import { installTauriMock } from "./fixtures/tauri-mock";
import { calledCommands, failNextCommand, mockEmit, mockState, queueDialogPaths } from "./helpers";

async function openEmptyVault(page: Page): Promise<void> {
  await installTauriMock(page, { vaultTree: { books: [] } });
  await page.goto("/");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
}

async function fillPrompt(
  page: Page,
  dialogName: string,
  label: string,
  value: string,
): Promise<void> {
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(label).fill(value);
  await dialog.getByRole("button", { name: /新建|导入|保存|修改/ }).click();
}

test("桌面端：空书库新建书、建章、编辑保存、改标题与删除", async ({ page }) => {
  await openEmptyVault(page);
  await expect(page.getByText("书库还是空的", { exact: false })).toBeVisible();

  await page.locator(".lore-sidebar-toolbar").getByRole("button", { name: "新建书" }).click();
  await fillPrompt(page, "新建书", "书名", "长夜");
  await expect(page.locator(".lore-book-row").filter({ hasText: "长夜" })).toBeVisible();

  await page
    .locator(".lore-book-row")
    .filter({ hasText: "长夜" })
    .getByRole("button", { name: "更多操作" })
    .click();
  const bookActions = page.getByRole("dialog", { name: "操作：长夜" });
  await bookActions.getByRole("button", { name: "新建章节" }).click();
  await fillPrompt(page, "新建章节", "章节标题", "第1章 起点");
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 起点");

  await page.locator(".cm-content").click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
  await page.keyboard.type("正文第一段");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存", { timeout: 6000 });

  const chapterRow = page.locator(".lore-chapter-item").filter({ hasText: "第1章 起点" });
  await chapterRow.locator("xpath=..").getByRole("button", { name: "更多操作" }).click();
  const chapterActions = page.getByRole("dialog", { name: "操作：第1章 起点" });
  await chapterActions.getByRole("button", { name: "修改章节标题" }).click();
  await fillPrompt(page, "修改章节标题", "章节标题", "第一章 新生");
  await expect(page.locator(".lore-chapter-item").filter({ hasText: "第一章 新生" })).toBeVisible();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第一章 新生");
  await expect(page.locator(".cm-content")).toContainText("正文第一段");

  await page
    .locator(".lore-chapter-item")
    .filter({ hasText: "第一章 新生" })
    .locator("xpath=..")
    .getByRole("button", { name: "更多操作" })
    .click();
  await page
    .getByRole("dialog", { name: "操作：第一章 新生" })
    .getByRole("button", { name: "删除章节" })
    .click();
  const confirm = page.getByRole("dialog", { name: "删除章节" });
  await confirm.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.locator(".lore-chapter-item").filter({ hasText: "第一章 新生" })).toHaveCount(
    0,
  );
  await expect(page.locator(".lore-tab")).toHaveCount(0);

  expect((await mockState(page)).saved.some((entry) => entry.content.includes("正文第一段"))).toBe(
    true,
  );
});

test("桌面端：导入 TXT 拆书、导入普通文档并编辑", async ({ page }) => {
  await openEmptyVault(page);

  await queueDialogPaths(page, ["/mock/夜行.txt"]);
  await page.locator(".lore-sidebar-toolbar").getByRole("button", { name: "导入书" }).click();
  const bookPrompt = page.getByRole("dialog", { name: "导入 TXT 为书" });
  await expect(bookPrompt.getByLabel("书名")).toHaveValue("夜行");
  await bookPrompt.getByRole("button", { name: "导入" }).click();

  const report = page.getByRole("dialog", { name: "导入完成" });
  await expect(report).toContainText("共 3 章，1 卷");
  await report.getByRole("button", { name: "知道了" }).click();
  await expect(page.getByRole("button", { name: "第1章 导入一", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "第3章 导入三", exact: true })).toBeVisible();
  expect((await mockState(page)).saved).toHaveLength(0);

  await queueDialogPaths(page, ["/mock/设定.md"]);
  await page.locator(".lore-sidebar-toolbar").getByRole("button", { name: "导入文档" }).click();
  const docReport = page.getByRole("dialog", { name: "导入完成" });
  await expect(docReport).toContainText("已作为普通文档导入");
  await docReport.getByRole("button", { name: "知道了" }).click();
  await expect(page.locator(".lore-tab-title")).toHaveText("设定");
  await expect(page.locator(".cm-content")).toContainText("导入正文");
  await expect(page.locator(".cm-chapter-title")).toHaveCount(0);
  await expect(page.locator(".cm-strong")).toHaveCount(0);

  await page.locator(".cm-content").click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
  await page.keyboard.type("桌面编辑");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存", { timeout: 6000 });
  const saved = (await mockState(page)).saved.at(-1);
  expect(saved).toMatchObject({ relPath: "设定.md" });
  expect(saved?.content).toContain("桌面编辑");
});

test("桌面端：普通目录与文档新建、重命名、删除，取消导入不留内容", async ({ page }) => {
  await openEmptyVault(page);

  await page.locator(".lore-sidebar-toolbar").getByRole("button", { name: "新建目录" }).click();
  await fillPrompt(page, "新建目录", "目录名", "设定");
  await expect(page.locator(".lore-tree-dir").filter({ hasText: "设定" })).toBeVisible();

  await page
    .locator(".lore-tree-dir")
    .filter({ hasText: "设定" })
    .first()
    .locator(".lore-tree-row")
    .first()
    .getByRole("button", { name: "更多操作" })
    .click();
  await page
    .getByRole("dialog", { name: "操作：设定" })
    .getByRole("button", { name: "新建文档" })
    .click();
  await fillPrompt(page, "新建文档", "文档名", "人物");
  await expect(page.locator(".lore-tree-doc").filter({ hasText: "人物" })).toBeVisible();
  await expect(page.locator(".lore-tab-title")).toHaveText("人物");
  await expect(page.locator(".cm-chapter-title")).toHaveCount(0);

  await page.locator(".cm-content").click();
  await page.keyboard.type("普通文档正文");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存", { timeout: 6000 });
  expect((await mockState(page)).saved.at(-1)).toMatchObject({ relPath: "设定/人物.md" });

  await page
    .locator(".lore-tree-doc")
    .filter({ hasText: "人物" })
    .getByRole("button", { name: "更多操作" })
    .click();
  await page
    .getByRole("dialog", { name: "操作：人物" })
    .getByRole("button", { name: "重命名文档" })
    .click();
  await fillPrompt(page, "重命名", "文件名", "角色");
  await expect(page.locator(".lore-tree-doc").filter({ hasText: "角色" })).toBeVisible();
  await expect(page.locator(".lore-tab-title")).toHaveText("角色");
  await expect(page.locator(".cm-content")).toContainText("普通文档正文");

  // Cancelling the native picker is a no-op.
  await queueDialogPaths(page, [null]);
  await page.locator(".lore-sidebar-toolbar").getByRole("button", { name: "导入文档" }).click();
  await expect(page.getByRole("dialog", { name: "导入完成" })).toHaveCount(0);
  await expect.poll(async () => (await mockState(page)).dialogPaths.length).toBe(0);
  expect((await calledCommands(page)).filter((call) => call === "import_document")).toHaveLength(0);

  // Deleting the active document with unsaved edits saves and closes it first.
  await page.locator(".cm-content").click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
  await page.keyboard.type("删除前修改");
  await page
    .locator(".lore-tree-doc")
    .filter({ hasText: "角色" })
    .getByRole("button", { name: "更多操作" })
    .click();
  await page
    .getByRole("dialog", { name: "操作：角色" })
    .getByRole("button", { name: "删除文档" })
    .click();
  await page
    .getByRole("dialog", { name: "删除文档" })
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await expect(page.locator(".lore-tree-doc").filter({ hasText: "角色" })).toHaveCount(0);
  await expect(page.locator(".lore-tab")).toHaveCount(0);
  expect((await mockState(page)).saved.at(-1)?.content).toContain("删除前修改");
  const calls = await calledCommands(page);
  const saveIndex = calls.lastIndexOf("save_file");
  const deleteIndex = calls.lastIndexOf("delete_entry");
  expect(saveIndex).toBeGreaterThanOrEqual(0);
  expect(deleteIndex).toBeGreaterThan(saveIndex);
});

test("桌面端：删除前保存失败会取消删除并保留修改", async ({ page }) => {
  await openEmptyVault(page);
  await page.locator(".lore-sidebar-toolbar").getByRole("button", { name: "新建文档" }).click();
  await fillPrompt(page, "新建文档", "文档名", "草稿");
  await expect(page.locator(".lore-tab-title")).toHaveText("草稿");
  await page.locator(".cm-content").click();
  await page.keyboard.type("未保存内容");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await failNextCommand(page, "save_file", "conflict");

  await page
    .locator(".lore-tree-doc")
    .filter({ hasText: "草稿" })
    .getByRole("button", { name: "更多操作" })
    .click();
  await page
    .getByRole("dialog", { name: "操作：草稿" })
    .getByRole("button", { name: "删除文档" })
    .click();
  const confirm = page.getByRole("dialog", { name: "删除文档" });
  await confirm.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.locator(".lore-error-banner")).toContainText("未能保存");
  await expect(confirm).toBeVisible();
  expect((await calledCommands(page)).filter((call) => call === "delete_entry")).toHaveLength(0);
  await expect(page.locator(".cm-content")).toContainText("未保存内容");
  await confirm.getByRole("button", { name: "取消" }).click();
});

test("桌面端：创建失败展示可读错误并保留输入", async ({ page }) => {
  await openEmptyVault(page);
  await page.locator(".lore-sidebar-toolbar").getByRole("button", { name: "新建书" }).click();
  await fillPrompt(page, "新建书", "书名", "重复");
  await page.locator(".lore-sidebar-toolbar").getByRole("button", { name: "新建书" }).click();
  await fillPrompt(page, "新建书", "书名", "重复");
  const error = page.locator(".lore-error-banner");
  await expect(error).toContainText("新建书失败");
  await expect(error).toContainText("already exists");
  await expect(page.getByRole("dialog", { name: "新建书" }).getByLabel("书名")).toHaveValue("重复");
  await page.getByRole("dialog", { name: "新建书" }).getByRole("button", { name: "取消" }).click();
});

test.describe("移动端文件操作", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test("新建、导入、编辑文档、重命名与删除", async ({ page }) => {
    await openEmptyVault(page);
    await page.getByRole("button", { name: "新建或导入" }).click();
    await page
      .getByRole("dialog", { name: "新建或导入" })
      .getByRole("button", { name: "新建书" })
      .click();
    await fillPrompt(page, "新建书", "书名", "夜行");
    await expect(page.locator(".lore-mobile-book-card")).toContainText("夜行");

    await queueDialogPaths(page, ["/mock/手机笔记.md"]);
    await page.getByRole("button", { name: "新建或导入" }).click();
    await page
      .getByRole("dialog", { name: "新建或导入" })
      .getByRole("button", { name: "导入 TXT / Markdown 为文档" })
      .click();
    const report = page.getByRole("dialog", { name: "导入完成" });
    await expect(report).toBeVisible();
    await report.getByRole("button", { name: "知道了" }).click();
    await expect(page.locator(".lore-mobile .cm-content")).toContainText("导入正文");
    await expect(page.locator(".lore-mobile-topbar-title")).toHaveText("手机笔记");

    await page.locator(".lore-mobile .cm-content").click();
    await page.keyboard.press("End");
    await page.keyboard.type("移动编辑");
    await expect(page.locator(".lore-mobile .lore-status-save")).toHaveText("未保存");
    await expect(page.locator(".lore-mobile .lore-status-save")).toHaveText("已保存", {
      timeout: 6000,
    });
    expect((await mockState(page)).saved.at(-1)).toMatchObject({ relPath: "手机笔记.md" });

    await page.getByRole("button", { name: "返回上一页" }).click();
    const row = page.locator(".lore-mobile-doc-row").filter({ hasText: "手机笔记" });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "更多操作" }).click();
    await page
      .getByRole("dialog", { name: "操作：手机笔记" })
      .getByRole("button", { name: "重命名文档" })
      .click();
    await fillPrompt(page, "重命名", "文件名", "随手记");
    await expect(page.locator(".lore-mobile-doc-row").filter({ hasText: "随手记" })).toBeVisible();

    await page
      .locator(".lore-mobile-doc-row")
      .filter({ hasText: "随手记" })
      .getByRole("button", { name: "更多操作" })
      .click();
    await page
      .getByRole("dialog", { name: "操作：随手记" })
      .getByRole("button", { name: "删除文档" })
      .click();
    await page
      .getByRole("dialog", { name: "删除文档" })
      .getByRole("button", { name: "删除", exact: true })
      .click();
    await expect(page.locator(".lore-mobile-doc-row").filter({ hasText: "随手记" })).toHaveCount(0);
  });

  test("移动端取消导入不改变书库", async ({ page }) => {
    await openEmptyVault(page);
    await queueDialogPaths(page, [null]);
    await page.getByRole("button", { name: "新建或导入" }).click();
    await page
      .getByRole("dialog", { name: "新建或导入" })
      .getByRole("button", { name: "导入 TXT / Markdown 为文档" })
      .click();
    await expect(page.getByRole("dialog", { name: "导入完成" })).toHaveCount(0);
    await expect.poll(async () => (await mockState(page)).dialogPaths.length).toBe(0);
    expect((await calledCommands(page)).filter((call) => call === "import_document")).toHaveLength(
      0,
    );
    await expect(page.locator(".lore-mobile-doc-row")).toHaveCount(0);
  });

  test("删除当前文档后返回键直接退出，不会吞掉一次返回", async ({ page }) => {
    await openEmptyVault(page);
    await queueDialogPaths(page, ["/mock/临时文档.md"]);
    await page.getByRole("button", { name: "新建或导入" }).click();
    await page
      .getByRole("dialog", { name: "新建或导入" })
      .getByRole("button", { name: "导入 TXT / Markdown 为文档" })
      .click();
    const report = page.getByRole("dialog", { name: "导入完成" });
    await expect(report).toBeVisible();
    await report.getByRole("button", { name: "知道了" }).click();
    await expect(page.locator(".lore-mobile .cm-content")).toBeVisible();
    await page.getByRole("button", { name: "更多操作" }).click();
    await page
      .getByRole("dialog", { name: "操作：临时文档" })
      .getByRole("button", { name: "删除文档" })
      .click();
    await page
      .getByRole("dialog", { name: "删除文档" })
      .getByRole("button", { name: "删除", exact: true })
      .click();
    await expect(page.getByRole("heading", { name: "书籍" })).toBeVisible();
    await mockEmit(page, "backButton");
    await expect.poll(async () => (await mockState(page)).appExited).toBe(1);
  });

  test("文档间切换标签不会堆积返回栈，返回一次回书库", async ({ page }) => {
    await openEmptyVault(page);
    await queueDialogPaths(page, ["/mock/甲.md", "/mock/乙.md"]);
    await page.getByRole("button", { name: "新建或导入" }).click();
    await page
      .getByRole("dialog", { name: "新建或导入" })
      .getByRole("button", { name: "导入 TXT / Markdown 为文档" })
      .click();
    let report = page.getByRole("dialog", { name: "导入完成" });
    await report.getByRole("button", { name: "知道了" }).click();
    await page.getByRole("button", { name: "返回上一页" }).click();
    await page.getByRole("button", { name: "新建或导入" }).click();
    await page
      .getByRole("dialog", { name: "新建或导入" })
      .getByRole("button", { name: "导入 TXT / Markdown 为文档" })
      .click();
    report = page.getByRole("dialog", { name: "导入完成" });
    await report.getByRole("button", { name: "知道了" }).click();
    await expect(page.locator(".lore-mobile-topbar-title")).toHaveText("乙");

    await page.getByRole("button", { name: "已打开文档" }).click();
    const sheet = page.getByRole("dialog", { name: "已打开" });
    await sheet.getByRole("button", { name: "甲", exact: true }).click();
    await expect(page.locator(".lore-mobile-topbar-title")).toHaveText("甲");
    await page.getByRole("button", { name: "返回上一页" }).click();
    await expect(page.getByRole("heading", { name: "书籍" })).toBeVisible();
  });

  test("重命名当前目录后仍停留在目录页，返回一次回书库", async ({ page }) => {
    await openEmptyVault(page);
    await page.getByRole("button", { name: "新建或导入" }).click();
    await page
      .getByRole("dialog", { name: "新建或导入" })
      .getByRole("button", { name: "新建目录" })
      .click();
    await fillPrompt(page, "新建目录", "目录名", "设定");
    await page
      .locator(".lore-mobile-doc-row")
      .filter({ hasText: "设定" })
      .getByRole("button", { name: "设定" })
      .click();
    await expect(page.getByRole("heading", { name: "目录" })).toBeVisible();
    await page.getByRole("button", { name: "更多操作" }).click();
    await page
      .getByRole("dialog", { name: "操作：设定" })
      .getByRole("button", { name: "重命名目录" })
      .click();
    await fillPrompt(page, "重命名", "名称", "资料");
    await expect(page.locator(".lore-mobile-topbar-title")).toHaveText("资料");
    await expect(page.getByRole("button", { name: "返回上一级" })).toBeVisible();
    await mockEmit(page, "backButton");
    await expect(page.getByRole("heading", { name: "书籍" })).toBeVisible();
    expect((await mockState(page)).appExited).toBe(0);
  });
});
