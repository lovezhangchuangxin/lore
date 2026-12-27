import { expect, test, type Page } from "@playwright/test";

import { CHAPTER_PATHS, FIRST_VAULT, installTauriMock } from "./fixtures/tauri-mock";
import {
  DOCUMENT_END_KEY,
  calledCommands,
  chooseMockVault,
  chooseRowAction,
  chooseSidebarMenu,
  externalEdit,
  failNextCommand,
  mobileBooks,
  mockEmit,
  mockState,
  queueDialogPaths,
  seedRecovery,
} from "./helpers";

async function openEmptyVault(page: Page): Promise<void> {
  await installTauriMock(page, { vaultTree: { books: [] } });
  await page.goto("/");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
}

async function confirmDocumentImport(page: Page): Promise<void> {
  const report = page.getByRole("dialog", { name: "导入完成" });
  await expect(report).toContainText("已作为普通文档导入");
  const editor = page.locator(".cm-content");
  await expect(editor).toContainText("导入正文");
  await expect(report.getByRole("button", { name: "知道了" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(report).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(editor.locator(".cm-line")).toHaveText(["**导入正文**", ""]);
  expect((await mockState(page)).saved).toHaveLength(0);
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

  await chooseSidebarMenu(page, "新建", "新建书");
  await fillPrompt(page, "新建书", "书名", "长夜");
  await expect(page.locator(".lore-book-row").filter({ hasText: "长夜" })).toBeVisible();

  await chooseRowAction(
    page,
    page.locator(".lore-book-row").filter({ hasText: "长夜" }),
    "新建章节",
  );
  await fillPrompt(page, "新建章节", "章节标题", "第1章 起点");
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 起点");

  await page.locator(".cm-content").click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
  await page.keyboard.type("正文第一段");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存", { timeout: 6000 });

  const chapterRow = page.locator(".lore-chapter-item").filter({ hasText: "第1章 起点" });
  await chooseRowAction(page, chapterRow.locator("xpath=.."), "修改章节标题");
  await fillPrompt(page, "修改章节标题", "章节标题", "第一章 新生");
  await expect(page.locator(".lore-chapter-item").filter({ hasText: "第一章 新生" })).toBeVisible();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第一章 新生");
  await expect(page.locator(".cm-content")).toContainText("正文第一段");

  await chooseRowAction(
    page,
    page.locator(".lore-chapter-item").filter({ hasText: "第一章 新生" }).locator("xpath=.."),
    "删除章节",
  );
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

test("稍后处理的草稿随书和章节文件改名，恢复后只保存到新路径", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  const content = "# 第1章 初入\n\n之前的草稿。";
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: CHAPTER_PATHS.first,
    content,
    deviceName: "旧电脑",
  });
  const chapter = page.getByRole("button", { name: "第1章 初入", exact: true });
  await chapter.click();
  const recovery = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
  await recovery.getByRole("button", { name: "稍后处理" }).click();
  await chooseRowAction(page, page.locator(".lore-book-row"), "重命名书");
  await fillPrompt(page, "重命名书", "名称", "新书名");
  await expect(recovery).toContainText("旧电脑");
  await recovery.getByRole("button", { name: "稍后处理" }).click();
  await chooseRowAction(page, chapter.locator("xpath=.."), "重命名章节文件");
  await fillPrompt(page, "重命名章节文件", "文件名", "01");
  await expect(recovery).toContainText("旧电脑");
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  const relPath = "新书名/正文/01.md";
  const state = await mockState(page);
  expect(Object.values(state.recovery)).toMatchObject([{ relPath, content }]);
  expect(state.saved).toHaveLength(0);
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("lore.sessions") ?? "{}")),
  ).toEqual({
    [FIRST_VAULT]: { tabs: [relPath], activeId: relPath },
  });
  await recovery.getByRole("button", { name: "恢复内容" }).click();
  await expect(page.locator(".cm-content")).toContainText("之前的草稿。");
  await expect
    .poll(async () => (await mockState(page)).saved)
    .toMatchObject([{ relPath, content }]);
  await expect.poll(async () => (await mockState(page)).recovery).toEqual({});
});

test("目标已有草稿时保留原标签和目标日志，刚提交的中文按原路径保存", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  const target = "示例书/正文/其他.md";
  await seedRecovery(page, { vaultPath: FIRST_VAULT, relPath: target, content: "目标草稿" });
  const chapter = page.getByRole("button", { name: "第1章 初入", exact: true });
  await chapter.click();
  await page.locator(".cm-content").click();
  await page.keyboard.press(DOCUMENT_END_KEY);
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", { text: "nihao", selectionStart: 5, selectionEnd: 5 });
  await ime.send("Input.insertText", { text: "你好" });
  await ime.detach();
  await chooseRowAction(page, chapter.locator("xpath=.."), "重命名章节文件");
  await fillPrompt(page, "重命名章节文件", "文件名", "其他");
  await expect(page.locator(".lore-error-banner")).toContainText("目标已有恢复日志");
  const dialog = page.getByRole("dialog", { name: "重命名章节文件" });
  await expect(dialog.getByLabel("文件名")).toBeFocused();
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.locator(".cm-content")).toContainText("正文第一行。你好");
  const state = await mockState(page);
  expect(state.saved).toMatchObject([
    { relPath: CHAPTER_PATHS.first, content: expect.stringContaining("正文第一行。你好") },
  ]);
  expect(Object.values(state.recovery)).toMatchObject([{ relPath: target, content: "目标草稿" }]);
  await expect(page.locator(".lore-tab")).toHaveCount(1);
});

test("桌面端：导入 TXT 拆书、导入普通文档并编辑", async ({ page }) => {
  await openEmptyVault(page);

  await queueDialogPaths(page, ["/mock/夜行.txt"]);
  await chooseSidebarMenu(page, "导入", "导入 TXT 为书");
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
  await chooseSidebarMenu(page, "导入", "导入文档");
  await confirmDocumentImport(page);
  await expect(page.locator(".lore-tab-title")).toHaveText("设定");
  await expect(page.locator(".cm-chapter-title")).toHaveCount(0);
  await expect(page.locator(".cm-strong")).toHaveCount(0);

  await page.keyboard.press(DOCUMENT_END_KEY);
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", { text: "nihao", selectionStart: 5, selectionEnd: 5 });
  await ime.send("Input.insertText", { text: "你好" });
  await ime.detach();
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存", { timeout: 6000 });
  expect((await mockState(page)).saved).toMatchObject([
    { relPath: "设定.md", content: "**导入正文**\n你好" },
  ]);
});

test("桌面端：普通目录与文档新建、重命名、删除，取消导入不留内容", async ({ page }) => {
  await openEmptyVault(page);

  await chooseSidebarMenu(page, "新建", "新建目录");
  await fillPrompt(page, "新建目录", "目录名", "设定");
  await expect(page.locator(".lore-tree-dir").filter({ hasText: "设定" })).toBeVisible();

  await chooseRowAction(
    page,
    page
      .locator(".lore-tree-dir")
      .filter({ hasText: "设定" })
      .first()
      .locator(".lore-tree-row")
      .first(),
    "新建文档",
  );
  await fillPrompt(page, "新建文档", "文档名", "人物");
  await expect(page.locator(".lore-tree-doc").filter({ hasText: "人物" })).toBeVisible();
  await expect(page.locator(".lore-tab-title")).toHaveText("人物");
  await expect(page.locator(".cm-chapter-title")).toHaveCount(0);

  await page.locator(".cm-content").click();
  await page.keyboard.type("普通文档正文");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存", { timeout: 6000 });
  expect((await mockState(page)).saved.at(-1)).toMatchObject({ relPath: "设定/人物.md" });

  await chooseRowAction(
    page,
    page.locator(".lore-tree-doc").filter({ hasText: "人物" }),
    "重命名文档",
  );
  await fillPrompt(page, "重命名", "文件名", "角色");
  await expect(page.locator(".lore-tree-doc").filter({ hasText: "角色" })).toBeVisible();
  await expect(page.locator(".lore-tab-title")).toHaveText("角色");
  await expect(page.locator(".cm-content")).toContainText("普通文档正文");

  // Cancelling the native picker is a no-op.
  await queueDialogPaths(page, [null]);
  await chooseSidebarMenu(page, "导入", "导入文档");
  await expect(page.getByRole("dialog", { name: "导入完成" })).toHaveCount(0);
  await expect.poll(async () => (await mockState(page)).dialogPaths.length).toBe(0);
  expect(
    (await mockState(page)).mutations.filter((change) => change.kind === "importDocument"),
  ).toHaveLength(0);

  // Deleting the active document with unsaved edits saves and closes it first.
  await page.locator(".cm-content").click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
  await page.keyboard.type("删除前修改");
  await chooseRowAction(
    page,
    page.locator(".lore-tree-doc").filter({ hasText: "角色" }),
    "删除文档",
  );
  await page
    .getByRole("dialog", { name: "删除文档" })
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await expect(page.locator(".lore-tree-doc").filter({ hasText: "角色" })).toHaveCount(0);
  await expect(page.locator(".lore-tab")).toHaveCount(0);
  expect((await mockState(page)).saved.at(-1)?.content).toContain("删除前修改");
  const calls = await calledCommands(page);
  const saveIndex = calls.lastIndexOf("save_file");
  const proofIndex = calls.lastIndexOf("source_token");
  const deleteIndex = calls.lastIndexOf("mutate_vault");
  expect((await mockState(page)).mutations.at(-1)).toEqual({
    kind: "delete",
    relPath: "设定/角色.md",
    expected: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  expect(saveIndex).toBeGreaterThanOrEqual(0);
  expect(proofIndex).toBeGreaterThan(saveIndex);
  expect(deleteIndex).toBeGreaterThan(proofIndex);
});

test("桌面端：删除前保存失败会取消删除并保留修改", async ({ page }) => {
  await openEmptyVault(page);
  await chooseSidebarMenu(page, "新建", "新建文档");
  await fillPrompt(page, "新建文档", "文档名", "草稿");
  await expect(page.locator(".lore-tab-title")).toHaveText("草稿");
  await page.locator(".cm-content").click();
  await page.keyboard.type("未保存内容");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await failNextCommand(page, "save_file", "conflict");

  await chooseRowAction(
    page,
    page.locator(".lore-tree-doc").filter({ hasText: "草稿" }),
    "删除文档",
  );
  await expect(page.locator(".lore-error-banner")).toContainText("未能保存");
  await expect(page.getByRole("dialog", { name: "删除文档" })).toHaveCount(0);
  await expect(page.locator(".lore-tree-doc").filter({ hasText: "草稿" })).toBeVisible();
  await expect(page.locator(".lore-tab-title")).toHaveText("草稿");
  await expect(page.locator(".cm-content")).toContainText("未保存内容");
  expect(await calledCommands(page)).not.toContain("source_token");
  expect((await mockState(page)).mutations).toEqual([
    { kind: "createDocument", parentRelPath: null, title: "草稿" },
  ]);
});

test("桌面端：确认后删除被拒绝，恢复标签并保留对话框以便取消", async ({ page }) => {
  await openEmptyVault(page);
  await chooseSidebarMenu(page, "新建", "新建文档");
  await fillPrompt(page, "新建文档", "文档名", "草稿");
  await expect(page.locator(".lore-tab-title")).toHaveText("草稿");
  await page.locator(".cm-content").click();
  await page.keyboard.type("删除前修改");
  await chooseRowAction(
    page,
    page.locator(".lore-tree-doc").filter({ hasText: "草稿" }),
    "删除文档",
  );
  const confirm = page.getByRole("dialog", { name: "删除文档" });
  await expect(confirm).toBeVisible();
  expect((await mockState(page)).saved.at(-1)?.content).toBe("删除前修改");
  await failNextCommand(page, "mutate_vault", "conflict");
  await confirm.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.locator(".lore-error-banner")).toContainText("删除失败");
  await expect(confirm).toBeVisible();
  await expect(page.locator(".lore-tab-title")).toHaveText("草稿");
  await expect(page.locator(".cm-content")).toContainText("删除前修改");
  await expect(confirm.getByRole("button", { name: "取消" })).toBeFocused();
  expect((await calledCommands(page)).filter((cmd) => cmd === "mutate_vault")).toHaveLength(2);
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.locator(".lore-tree-doc").filter({ hasText: "草稿" })).toBeVisible();
});

test("桌面端：创建失败展示可读错误并保留输入", async ({ page }) => {
  await openEmptyVault(page);
  await chooseSidebarMenu(page, "新建", "新建书");
  await fillPrompt(page, "新建书", "书名", "重复");
  await chooseSidebarMenu(page, "新建", "新建书");
  await fillPrompt(page, "新建书", "书名", "重复");
  const error = page.locator(".lore-error-banner");
  await expect(error).toContainText("新建书失败");
  await expect(error).toContainText("already exists");
  await expect(page.getByRole("dialog", { name: "新建书" }).getByLabel("书名")).toHaveValue("重复");
  await page.getByRole("dialog", { name: "新建书" }).getByRole("button", { name: "取消" }).click();
});

test("桌面端：新增与删除确认锁定焦点，组字取消和退出都不会提交", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await chooseSidebarMenu(page, "新建", "新建文档");
  const prompt = page.getByRole("dialog", { name: "新建文档" });
  const field = prompt.getByLabel("文档名");
  await expect(field).toBeFocused();
  await field.fill("待核对");
  await field.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await expect(field).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(prompt).toHaveCount(0);
  await chooseRowAction(page, page.locator(".lore-book-row"), "删除书");
  const confirm = page.getByRole("dialog", { name: "删除书" });
  const cancel = confirm.getByRole("button", { name: "取消" });
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(confirm.getByRole("button", { name: "删除", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(confirm).toHaveCount(0);
  await expect(page.locator(".lore-book-row")).toBeVisible();
  expect(await calledCommands(page)).not.toContain("mutate_vault");
});

test("桌面端：整书删除前核对已打开章节，不接受后台改写的版本", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-content")).toContainText("正文第一行。");
  await externalEdit(page, FIRST_VAULT, CHAPTER_PATHS.first, "# 另一份正文\n", false);
  await chooseRowAction(page, page.locator(".lore-book-row"), "删除书");
  await expect(page.locator(".lore-error-banner")).toContainText("核对");
  await expect(page.getByRole("dialog", { name: "删除书" })).toHaveCount(0);
  await expect(page.locator(".lore-book-row")).toBeVisible();
  await expect(page.locator(".cm-content")).toContainText("正文第一行。");
  const commands = await calledCommands(page);
  expect(commands).toContain("source_token");
  expect(commands).not.toContain("mutate_vault");
  expect(commands).not.toContain("save_file");
});

test.describe("移动端文件操作", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test("空书库直接导入 TXT，创建目录成功才转到文档，空目录内可直接新建文档", async ({ page }) => {
    await openEmptyVault(page);
    const add = page.getByRole("button", { name: "新建或导入" });
    await expect(add).toHaveCount(0);
    await queueDialogPaths(page, ["/mock/夜行.txt"]);
    await page.getByRole("button", { name: "导入 TXT", exact: true }).click();
    const prompt = page.getByRole("dialog", { name: "导入 TXT 为书" });
    await expect(prompt.getByLabel("书名")).toHaveValue("夜行");
    await prompt.getByRole("button", { name: "导入" }).click();
    const report = page.getByRole("dialog", { name: "导入完成" });
    await expect(report).toContainText("共 3 章，1 卷");
    await report.getByRole("button", { name: "知道了" }).click();
    await expect(mobileBooks(page)).toHaveAccessibleName("夜行 3 章");

    const menu = page.getByRole("dialog", { name: "新建或导入" });
    await add.click();
    await expect(menu.getByRole("button", { name: "导入 TXT 为书" })).toBeVisible();
    await menu.getByRole("button", { name: "新建书" }).click();
    await expect(page.getByLabel("书名")).toBeFocused();
    await mockEmit(page, "backButton");
    await expect(add).toBeFocused();
    await add.click();
    await menu.getByRole("button", { name: "新建目录" }).click();
    await mockEmit(page, "backButton");
    await expect(page.getByRole("tab", { name: "书籍", selected: true })).toBeVisible();
    expect((await mockState(page)).mutations).toHaveLength(1);

    await add.click();
    await menu.getByRole("button", { name: "新建目录" }).click();
    await fillPrompt(page, "新建目录", "目录名", "资料");
    await expect(page.getByRole("tab", { name: "文档", selected: true })).toBeVisible();
    await page.getByRole("button", { name: "资料", exact: true }).click();
    await page.getByRole("button", { name: "新建文档" }).click();
    await fillPrompt(page, "新建文档", "文档名", "港口地图");
    await expect(page.locator(".cm-content")).toBeVisible();
    expect((await mockState(page)).mutations.at(-1)).toEqual({
      kind: "createDocument",
      parentRelPath: "资料",
      title: "港口地图",
    });
    await page.getByRole("button", { name: "返回上一页" }).click();
    await expect(page.getByRole("button", { name: "港口地图", exact: true })).toBeVisible();
    await mockEmit(page, "backButton");
    await expect(page.getByRole("tab", { name: "文档", selected: true })).toBeVisible();
  });

  test("Android 选择器返回的文档 ID 不作文件名，取消不写入，确认后按原 URI 导入", async ({
    page,
  }) => {
    await openEmptyVault(page);
    const txt = "content://provider/document/document%3A123";
    const note = "content://provider/document/document%3A456";
    await queueDialogPaths(page, [txt, note, note]);
    await page.getByRole("button", { name: "导入 TXT", exact: true }).click();
    await expect(page.getByLabel("书名")).toHaveValue("");
    await fillPrompt(page, "导入 TXT 为书", "书名", "归航记");
    await page.getByRole("button", { name: "知道了" }).click();
    await expect(mobileBooks(page)).toHaveAccessibleName("归航记 3 章");
    await page.getByRole("tab", { name: "文档" }).click();
    const select = page.getByRole("button", { name: "导入文档", exact: true });
    await select.click();
    const field = page.getByLabel("文档名");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await expect(page.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
    await mockEmit(page, "backButton");
    await expect(select).toBeFocused();
    expect((await mockState(page)).mutations).toEqual([
      { kind: "importBook", sourcePath: txt, name: "归航记" },
    ]);
    await select.click();
    await fillPrompt(page, "导入文档", "文档名", "北岸地图");
    await confirmDocumentImport(page);
    expect((await mockState(page)).mutations.at(-1)).toEqual({
      kind: "importDocument",
      sourcePath: note,
      parentRelPath: null,
      name: "北岸地图",
    });
    await page.getByRole("button", { name: "返回上一页" }).click();
    await expect(page.getByRole("button", { name: "北岸地图", exact: true })).toBeVisible();
  });

  test("纯文档库优先显示文档，从菜单新建书后显示书籍", async ({ page }) => {
    await installTauriMock(page, {
      vaultTree: {
        books: [],
        documents: [{ title: "笔记", fileName: "笔记.md", relPath: "笔记.md" }],
      },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    await expect(page.getByRole("tab", { name: "文档", selected: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "笔记", exact: true })).toBeVisible();
    const add = page.getByRole("button", { name: "新建或导入" });
    await add.click();
    await mockEmit(page, "backButton");
    await expect(add).toBeFocused();
    expect((await mockState(page)).appExited).toBe(0);
    await add.click();
    await page.getByRole("button", { name: "新建书", exact: true }).click();
    await fillPrompt(page, "新建书", "书名", "长夜");
    await expect(page.getByRole("tab", { name: "书籍", selected: true })).toBeVisible();
    await expect(mobileBooks(page)).toHaveAccessibleName("长夜 0 章");
  });

  test("新建、导入、编辑文档、重命名与删除", async ({ page }) => {
    await openEmptyVault(page);
    await expect(page.getByRole("button", { name: "新建或导入" })).toHaveCount(0);
    await page.getByRole("button", { name: "新建书", exact: true }).click();
    await fillPrompt(page, "新建书", "书名", "夜行");
    await expect(mobileBooks(page)).toContainText("夜行");

    await queueDialogPaths(page, ["/mock/手机笔记.md"]);
    await page.getByRole("button", { name: "新建或导入" }).click();
    await page
      .getByRole("dialog", { name: "新建或导入" })
      .getByRole("button", { name: "导入 TXT / Markdown 为文档" })
      .click();
    await confirmDocumentImport(page);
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
    const row = page.locator(".lore-mobile-row").filter({ hasText: "手机笔记" });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "更多操作" }).click();
    await page
      .getByRole("dialog", { name: "操作：手机笔记" })
      .getByRole("button", { name: "重命名文档" })
      .click();
    await fillPrompt(page, "重命名", "文件名", "随手记");
    await expect(page.locator(".lore-mobile-row").filter({ hasText: "随手记" })).toBeVisible();

    await page
      .locator(".lore-mobile-row")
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
    await expect(page.locator(".lore-mobile-row").filter({ hasText: "随手记" })).toHaveCount(0);
  });

  test("移动端取消导入不改变书库", async ({ page }) => {
    await openEmptyVault(page);
    await queueDialogPaths(page, [null]);
    await page.getByRole("tab", { name: "文档" }).click();
    await page.getByRole("button", { name: "导入文档", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "导入完成" })).toHaveCount(0);
    await expect.poll(async () => (await mockState(page)).dialogPaths.length).toBe(0);
    expect(
      (await mockState(page)).mutations.filter((change) => change.kind === "importDocument"),
    ).toHaveLength(0);
    await expect(page.getByRole("tab", { name: "文档", selected: true })).toBeVisible();
    await expect(page.locator(".lore-mobile-row")).toHaveCount(0);
  });

  test("删除当前文档后返回键直接退出，不会吞掉一次返回", async ({ page }) => {
    await openEmptyVault(page);
    await queueDialogPaths(page, ["/mock/临时文档.md"]);
    await page.getByRole("tab", { name: "文档" }).click();
    await page.getByRole("button", { name: "导入文档", exact: true }).click();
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
    await expect(page.getByRole("tab", { name: "书籍" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "文档", selected: true })).toBeVisible();
    await mockEmit(page, "backButton");
    await expect.poll(async () => (await mockState(page)).appExited).toBe(1);
  });

  test("文档间切换标签不会堆积返回栈，返回一次回书库", async ({ page }) => {
    await openEmptyVault(page);
    await queueDialogPaths(page, ["/mock/甲.md", "/mock/乙.md"]);
    await page.getByRole("tab", { name: "文档" }).click();
    await page.getByRole("button", { name: "导入文档", exact: true }).click();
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
    await expect(page.getByRole("tab", { name: "书籍" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "文档", selected: true })).toBeVisible();
  });

  test("重命名当前目录后仍停留在目录页，返回一次回书库", async ({ page }) => {
    await openEmptyVault(page);
    await page.getByRole("tab", { name: "文档" }).click();
    await page.getByRole("button", { name: "新建目录", exact: true }).click();
    await fillPrompt(page, "新建目录", "目录名", "设定");
    await page
      .locator(".lore-mobile-row")
      .filter({ hasText: "设定" })
      .getByRole("button", { name: "设定", exact: true })
      .click();
    await expect(page.getByRole("heading", { name: "设定" })).toBeVisible();
    await expect(page.getByText("空目录")).toBeVisible();
    await page.getByRole("button", { name: "更多操作" }).click();
    await page
      .getByRole("dialog", { name: "操作：设定" })
      .getByRole("button", { name: "重命名目录" })
      .click();
    await fillPrompt(page, "重命名", "名称", "资料");
    await expect(page.locator(".lore-mobile-topbar-title")).toHaveText("资料");
    await expect(page.getByRole("button", { name: "返回上一级" })).toBeVisible();
    await mockEmit(page, "backButton");
    await expect(page.getByRole("tab", { name: "书籍" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "文档", selected: true })).toBeVisible();
    expect((await mockState(page)).appExited).toBe(0);
  });
});
