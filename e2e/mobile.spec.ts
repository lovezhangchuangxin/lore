import { expect, test } from "@playwright/test";

import { installTauriMock } from "./fixtures/tauri-mock";
import { UNDO_KEY, chooseMockVault } from "./helpers";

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
    await sheet.getByRole("button", { name: "第2章 夜雨" }).click();
    await expect(reading).toContainText("第2章 夜雨");
    await expect(page.getByRole("button", { name: "切换到写作模式" })).toBeVisible();
    await page.getByRole("button", { name: "切换到写作模式" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");

    await page.getByRole("button", { name: "返回书页面" }).click();
    await expect(page.getByRole("heading", { name: "目录" })).toBeVisible();
    await page.getByRole("button", { name: "返回书库" }).click();
    await expect(page.getByRole("heading", { name: "书籍" })).toBeVisible();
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
      .getByRole("button", { name: "第2章 夜雨" })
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
});
