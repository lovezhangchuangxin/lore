import { expect, test } from "@playwright/test";

import {
  CHAPTER_PATHS,
  DEFAULT_VAULT_TREE,
  FIRST_CHAPTER_CONTENT,
  installTauriMock,
} from "./fixtures/tauri-mock";
import { UNDO_KEY, chooseMockVault, mockEmit, mockState, setConflictNext } from "./helpers";

test.describe("移动端外壳", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test("书架 → 书页面 → 章节页（阅读 / 写作切换与目录 sheet）", async ({ page }) => {
    await installTauriMock(page);
    await page.goto("/");
    await expect(page.locator(".lore-mobile")).toBeVisible();

    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    await expect(page.getByRole("heading", { name: "书籍" })).toBeVisible();
    await expect(page.locator(".lore-mobile-book-card")).toHaveCount(1);

    await page.locator(".lore-mobile-book-card").click();
    await expect(page.getByRole("heading", { name: "目录" })).toBeVisible();
    await page.getByRole("button", { name: "继续写作" }).click();

    await expect(page.locator(".cm-content")).toBeVisible();
    await page.keyboard.type("新段落");
    await page.getByRole("button", { name: "切换到阅读模式" }).click();
    const reading = page.getByLabel("阅读模式");
    await expect(reading).toContainText("第1章 初入");
    await expect(reading).toContainText("新段落");
    await page.getByRole("button", { name: "切换到写作模式" }).click();
    await expect(page.locator(".cm-content")).toBeVisible();
    // Read/write toggle keeps the same EditorView, so undo history survives.
    await page.keyboard.press(UNDO_KEY);
    await expect(page.locator(".cm-content")).not.toContainText("新段落");

    await expect(page.locator(".lore-mod-word-count-status")).toContainText("目标 ·");
    await page.getByRole("button", { name: "辅助面板" }).click();
    const panelDialog = page.getByRole("dialog", { name: "辅助面板" });
    await expect(panelDialog).toContainText("当前章节字数");
    await panelDialog.getByRole("button", { name: "关闭辅助面板" }).click();
    await expect(panelDialog).toHaveCount(0);

    // Reading mode is remembered when switching chapters from the TOC.
    await page.getByRole("button", { name: "切换到阅读模式" }).click();
    await page.getByRole("button", { name: "目录" }).click();
    const sheet = page.getByRole("dialog", { name: "章节目录" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "第2章 夜雨", exact: true }).click();
    await expect(reading).toContainText("第2章 夜雨");
    await expect(page.getByRole("button", { name: "切换到写作模式" })).toBeVisible();
    await page.getByRole("button", { name: "切换到写作模式" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");

    await page.getByRole("button", { name: "返回书页面" }).click();
    await expect(page.getByRole("heading", { name: "目录" })).toBeVisible();
    await page.getByRole("button", { name: "返回书库" }).click();
    await expect(page.getByRole("heading", { name: "书籍" })).toBeVisible();
  });

  test("目录 sheet 锁定焦点，Escape 关闭后焦点回到目录按钮", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
    const tocButton = page.getByRole("button", { name: "目录", exact: true });
    await tocButton.click();
    const sheet = page.getByRole("dialog", { name: "章节目录" });
    await expect(sheet).toBeVisible();
    for (let index = 0; index < 5; index += 1) {
      await page.keyboard.press("Tab");
      const insideSheet = await page.evaluate(
        () => document.activeElement?.closest('[role="dialog"]') !== null,
      );
      expect(insideSheet).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(tocButton).toBeFocused();
  });

  test("目录 sheet 的“已打开”里可以切换和关闭章节", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");

    await page.getByRole("button", { name: "目录", exact: true }).click();
    await page
      .getByRole("dialog", { name: "章节目录" })
      .getByRole("button", { name: "第2章 夜雨", exact: true })
      .click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");

    // Switching chapters keeps both tabs open; they are listed under "已打开".
    await page.getByRole("button", { name: "目录", exact: true }).click();
    await page
      .getByRole("dialog", { name: "章节目录" })
      .getByRole("button", { name: "已打开 2" })
      .click();
    const openList = page.getByRole("list", { name: "已打开章节" });
    await expect(openList.getByRole("button", { name: "第1章 初入", exact: true })).toBeVisible();
    await expect(openList.getByRole("button", { name: "第2章 夜雨", exact: true })).toBeVisible();

    // Closing a background tab leaves the current chapter on screen and closes
    // the sheet; reopening it stays on the "已打开" section.
    await openList.getByRole("button", { name: "关闭 第1章 初入" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
    await page.getByRole("button", { name: "目录", exact: true }).click();
    const reopened = page.getByRole("dialog", { name: "已打开章节" });
    await expect(reopened.getByRole("button", { name: "第1章 初入", exact: true })).toHaveCount(0);
    await expect(reopened.getByRole("button", { name: "已打开 1" })).toBeVisible();

    // Closing the last tab returns to the library page.
    await reopened.getByRole("button", { name: "关闭 第2章 夜雨" }).click();
    await expect(page.getByRole("heading", { name: "书籍" })).toBeVisible();
    await expect(page.locator(".cm-content")).toHaveCount(0);
  });

  test("Android 返回先关闭目录 sheet 和确认弹窗，不跳过这些层级退出", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
    await page.keyboard.type("返回层级");
    await expect(page.locator(".lore-status-save")).toHaveText("未保存");

    // The sheet closes first; the app stays on the chapter and does not exit.
    await page.getByRole("button", { name: "目录", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "章节目录" });
    await expect(sheet).toBeVisible();
    await mockEmit(page, "backButton");
    await expect(sheet).toHaveCount(0);
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
    let state = await mockState(page);
    expect(state.appExited).toBe(0);
    expect(state.saved).toHaveLength(0);

    // A confirmation prompt is cancelled by back instead of letting it trigger exit.
    await page.getByRole("button", { name: "返回书页面" }).click();
    await page.getByRole("button", { name: "第2章 夜雨", exact: true }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
    await page.keyboard.type("改");
    await expect(page.getByRole("heading", { name: "保存前转换文件格式？" })).toBeVisible({
      timeout: 5000,
    });
    await mockEmit(page, "backButton");
    await expect(page.getByRole("heading", { name: "保存前转换文件格式？" })).toHaveCount(0);
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
    state = await mockState(page);
    expect(state.appExited).toBe(0);
    expect(state.saved.every((entry) => entry.relPath !== CHAPTER_PATHS.second)).toBe(true);
  });

  test("Android 书库根页展示扫描提示", async ({ page }) => {
    await installTauriMock(page, {
      vaultTree: {
        ...DEFAULT_VAULT_TREE,
        notices: [
          {
            code: "nested-book",
            relPath: "资料/嵌套",
            message: "“嵌套”位于普通目录中，按普通目录处理。",
          },
        ],
      },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    const notices = page.locator("details.lore-scan-notices");
    await expect(notices).toBeVisible();
    await expect(notices.locator("summary")).toHaveText("书库有 1 项需要核对");
    await expect(notices).toContainText("资料/嵌套");
    await expect(notices).toContainText("按普通目录处理");
  });

  test("Android 书库根页返回退出前先保存，重复返回只退出一次", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
    await page.keyboard.type("返回前");
    await expect(page.locator(".lore-status-save")).toHaveText("未保存");

    // chapter → book page → library → exit attempt, then one duplicate back.
    await mockEmit(page, "backButton", 4);

    await expect.poll(async () => (await mockState(page)).appExited).toBe(1);
    const state = await mockState(page);
    expect(state.saved).toHaveLength(1);
    expect(state.saved[0]).toMatchObject({
      relPath: CHAPTER_PATHS.first,
      content: `${FIRST_CHAPTER_CONTENT}返回前`,
    });
    expect(state.windowDestroyed).toBe(0);
  });

  test("Android 返回退出时保存失败会留在应用内并保留修改", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
    await page.keyboard.type("留在这里");
    await expect(page.locator(".lore-status-save")).toHaveText("未保存");
    await setConflictNext(page);
    await mockEmit(page, "backButton", 3);

    await expect(page.locator(".lore-error-banner")).toContainText("未能写入");
    await expect(page.locator(".lore-error-banner")).toContainText("退出");
    let state = await mockState(page);
    expect(state.appExited).toBe(0);
    expect(state.saved).toHaveLength(1);

    // The app stays usable and the unsaved edit is still in the open tab.
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    await expect(page.locator(".cm-content")).toContainText("留在这里");
    await page.getByRole("button", { name: "用当前内容替换磁盘上的文件" }).click();
    await expect(page.locator(".lore-status-save")).toHaveText("已保存");
    // chapter → book page → library → exit.
    await mockEmit(page, "backButton", 3);
    await expect.poll(async () => (await mockState(page)).appExited).toBe(1);
    state = await mockState(page);
    expect(state.saved).toHaveLength(2);
  });
});
