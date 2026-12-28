import { expect, test } from "@playwright/test";

import {
  CHAPTER_PATHS,
  DEFAULT_VAULT_TREE,
  FIRST_CHAPTER_CONTENT,
  SECOND_VAULT,
  installTauriMock,
  interceptNextReply,
} from "./fixtures/tauri-mock";
import {
  UNDO_KEY,
  chooseMockVault,
  fillPrompt,
  mobileBooks,
  mockEmit,
  mockState,
  queueDialogPaths,
  setConflictNext,
  enableMobileEditing,
} from "./helpers";

test.describe("移动端外壳", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test.describe("触屏书库", () => {
    test.use({ isMobile: true, hasTouch: true, viewport: { width: 360, height: 740 } });

    test("长书名完整折行，长文档列表滚动时保留分栏与安全区，末行操作可点", async ({ page }) => {
      const name = "在旧港等了二十年，我终于收到了那封没有写下地址的信 · UnbrokenTitle".repeat(2);
      const documents = Array.from({ length: 200 }, (_, i) => ({
        title: `资料 ${i}`,
        relPath: `${i}.md`,
        fileName: `${i}.md`,
      }));
      await installTauriMock(page, {
        vaultTree: {
          books: [...DEFAULT_VAULT_TREE.books, { name, relPath: name, chapters: [], volumes: [] }],
          documents,
        },
      });
      await chooseMockVault(page);
      await page.evaluate(() => {
        const style = document.documentElement.style;
        style.setProperty("--lore-inset-top", "32px");
        style.setProperty("--lore-inset-bottom", "24px");
      });
      const books = mobileBooks(page);
      await expect(books).toHaveCount(2);
      await expect(books.last()).toHaveAccessibleName(name + " 0 章");
      const title = books.last().getByText(name, { exact: true });
      expect(
        await title.evaluate(
          (el) =>
            el.clientHeight > parseFloat(getComputedStyle(el).lineHeight) &&
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= el.clientHeight,
        ),
      ).toBe(true);
      const files = page.getByRole("tab", { name: "文件" });
      await files.tap();
      const list = page.getByRole("list", { name: "书库文件" });
      await expect(list.getByRole("listitem")).toHaveCount(documents.length + 2);
      await expect(list.getByRole("button", { name: /^资料 / })).toHaveCount(documents.length);
      await expect(list.getByRole("button", { name, exact: true })).toBeVisible();
      await expect(list.getByRole("button", { name: "资料 0", exact: true })).toBeInViewport({
        ratio: 1,
      });
      const main = page.getByRole("main");
      await main.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      await expect(files).toBeInViewport({ ratio: 1 });
      const more = list.getByRole("button", { name: "更多操作：资料 199" });
      await expect(more).toBeInViewport({ ratio: 1 });
      const target = await more.boundingBox();
      expect(target!.width).toBeGreaterThanOrEqual(44);
      expect(target!.height).toBeGreaterThanOrEqual(44);
      expect(target!.y + target!.height).toBeLessThanOrEqual(740 - 24);
      await page.touchscreen.tap(target!.x + target!.width - 2, target!.y + 22);
      await expect(page.getByRole("dialog", { name: "操作：资料 199" })).toBeVisible();
      await mockEmit(page, "backButton");
      await expect(more).toBeFocused();
      const finalAction = list.getByRole("button", { name: "更多操作：" + name, exact: true });
      await expect(finalAction).toBeInViewport({ ratio: 1 });
      const last = await finalAction.boundingBox();
      expect(last!.y + last!.height).toBeLessThanOrEqual(740 - 24);
      await finalAction.tap();
      await expect(page.getByRole("dialog", { name: "操作：" + name })).toBeVisible();
      await mockEmit(page, "backButton");
      await expect(finalAction).toBeFocused();
      const offset = await main.evaluate((el) => el.scrollTop);
      await list.getByRole("button", { name, exact: true }).tap();
      await expect(page.getByRole("tab", { name: "资料", selected: true })).toBeVisible();
      await mockEmit(page, "backButton");
      await expect(files).toHaveAttribute("aria-selected", "true");
      await expect.poll(async () => main.evaluate((el) => el.scrollTop)).toBe(offset);
      await page.getByRole("tab", { name: "书架" }).tap();
      await expect(books.first()).toBeInViewport({ ratio: 1 });
      expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect((await mockState(page)).mutations).toEqual([]);
    });

    test("长资料列表改名时等待新树，保留滚动位置，新建目录后露出实际条目", async ({ page }) => {
      const documents = Array.from({ length: 100 }, (_, i) => ({
        title: "资料 " + i,
        fileName: i + ".md",
        relPath: "雾港来信/" + i + ".md",
      }));
      await installTauriMock(page, {
        vaultTree: {
          books: [{ name: "雾港来信", relPath: "雾港来信", chapters: [], volumes: [], documents }],
        },
      });
      await chooseMockVault(page, "雾港来信");
      await page.getByRole("tab", { name: "文件" }).tap();
      await page.getByRole("button", { name: "雾港来信", exact: true }).tap();
      const main = page.getByRole("main");
      const offset = await main.evaluate((el) => (el.scrollTop = 3400));
      await page.getByRole("button", { name: "书操作" }).tap();
      await page.getByRole("button", { name: "重命名书" }).tap();
      const release = await interceptNextReply(page, "scan_vault", { hold: true });
      await fillPrompt(page, "重命名书", "名称", "港口往事");
      await expect.poll(async () => (await mockState(page)).mutations.at(-1)?.kind).toBe("rename");
      await expect(page.locator("h1")).toHaveText("雾港来信");
      await expect(page.getByRole("tab", { name: "资料", selected: true })).toBeVisible();
      await release();
      await expect(page.locator("h1")).toHaveText("港口往事");
      await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(offset);
      await mockEmit(page, "backButton");
      await page.getByRole("button", { name: "港口往事", exact: true }).tap();
      await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(offset);
      await page.getByRole("button", { name: "新建或导入" }).tap();
      await page.getByRole("button", { name: "新建目录" }).tap();
      await fillPrompt(page, "新建目录", "目录名", "第二部大纲");
      await expect(page.getByRole("button", { name: "第二部大纲", exact: true })).toBeInViewport({
        ratio: 1,
      });
      expect((await mockState(page)).mutations.at(-1)).toEqual({
        kind: "createDirectory",
        parentRelPath: "港口往事",
        name: "第二部大纲",
      });
    });

    test("分栏支持键盘且避让组字，取消切库保留分栏，成功切库更新标题和默认页", async ({ page }) => {
      await installTauriMock(page);
      await chooseMockVault(page);
      const books = page.getByRole("tab", { name: "书架" });
      const files = page.getByRole("tab", { name: "文件" });
      await books.focus();
      await books.dispatchEvent("keydown", { key: "ArrowRight", isComposing: true });
      await expect(books).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("ArrowRight");
      await expect(files).toBeFocused();
      await page.keyboard.press("Home");
      await expect(books).toBeFocused();
      await page.keyboard.press("End");
      await expect(files).toBeFocused();
      const more = page.getByRole("button", { name: "书库更多操作" });
      const choose = page.getByRole("button", { name: "切换书库" });
      await queueDialogPaths(page, [null, SECOND_VAULT]);
      await more.tap();
      await choose.tap();
      await expect(more).toBeFocused();
      await expect(files).toHaveAttribute("aria-selected", "true");
      await more.tap();
      await choose.tap();
      await expect(page.getByRole("heading", { name: "vault-copy" })).toBeVisible();
      await expect(books).toHaveAttribute("aria-selected", "true");
      await expect(mobileBooks(page)).toBeVisible();
    });
  });

  test("书架 → 书页面 → 章节页（阅读 / 写作切换与目录 sheet）", async ({ page }) => {
    await installTauriMock(page);
    await page.goto("/");
    await expect(page.locator(".lore-mobile")).toBeVisible();

    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    await expect(page.getByRole("tab", { name: "书架", selected: true })).toBeVisible();
    await expect(mobileBooks(page)).toHaveCount(1);
    await expect(mobileBooks(page)).toHaveAccessibleName("示例书 6 章");

    await mobileBooks(page).click();
    await expect(page.getByRole("heading", { name: "目录" })).toBeVisible();
    await page.getByRole("button", { name: "打开正文" }).click();

    await expect(page.locator(".cm-content")).toBeVisible();
    await enableMobileEditing(page);
    await page.keyboard.type("新段落");
    await page.getByRole("button", { name: "切换到阅读模式" }).click();
    const reading = page.getByLabel("阅读模式");
    await expect(reading).toContainText("第1章 初入");
    await expect(reading).toContainText("新段落");
    const navigation = page.getByRole("navigation", { name: "章节导航" });
    await expect(navigation).toContainText("1 / 6");
    await expect(navigation.getByRole("button", { name: /^上一章/ })).toBeDisabled();
    await navigation.getByRole("button", { name: /^下一章/ }).click();
    await expect(reading).toContainText("第2章 夜雨");
    await navigation.getByRole("button", { name: /^上一章/ }).click();
    await expect(reading).toContainText("新段落");
    await page.getByRole("button", { name: "切换到编辑模式" }).click();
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
    await expect(page.getByRole("button", { name: "切换到编辑模式" })).toBeVisible();
    await page.getByRole("button", { name: "切换到编辑模式" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");

    await page.getByRole("button", { name: "返回书页面" }).click();
    await expect(page.getByRole("heading", { name: "目录" })).toBeVisible();
    await page.getByRole("button", { name: "返回书库" }).click();
    await expect(page.getByRole("tab", { name: "书架", selected: true })).toBeVisible();
  });

  test("目录 sheet 锁定焦点，Escape 关闭后焦点回到目录按钮", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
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
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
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
    await expect(page.getByRole("tab", { name: "书架", selected: true })).toBeVisible();
    await expect(page.locator(".cm-content")).toHaveCount(0);
  });

  test("Android 返回先关闭目录 sheet 和确认弹窗，不跳过这些层级退出", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
    await enableMobileEditing(page);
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
    await enableMobileEditing(page);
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
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
    await enableMobileEditing(page);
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
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
    await enableMobileEditing(page);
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
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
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
