import { expect, test } from "@playwright/test";

import { CHAPTER_PATHS, installTauriMock } from "./fixtures/tauri-mock";
import {
  DOCUMENT_END_KEY,
  UNDO_KEY,
  chooseMockVault,
  mockState,
  scrollTop,
  tab,
  visiblePassage,
  expectRestoredPassage,
} from "./helpers";

test("输入法组字不会破坏章节装饰后的正文", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第3章 输入法测试", exact: true }).click();

  const content = page.locator(".cm-content");
  await expect(content).toBeVisible();
  const targetLine = page.locator(".cm-line").filter({ hasText: "他推开门，屋里没有人。" });
  const lineBox = await targetLine.boundingBox();
  if (!lineBox) {
    throw new Error("target line is not visible");
  }
  await page.mouse.click(lineBox.x + lineBox.width - 16, lineBox.y + lineBox.height / 2);

  // Drive Chromium's real IME composition pipeline through CDP: preedit text
  // is replaced twice, then committed as a Chinese character. The cursor sits
  // before a `## ` heading and inline markers, where stale decoration offsets
  // used to corrupt the composed document.
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", {
    text: "t",
    selectionStart: 1,
    selectionEnd: 1,
  });
  await client.send("Input.imeSetComposition", {
    text: "tai",
    selectionStart: 3,
    selectionEnd: 3,
  });
  await client.send("Input.insertText", { text: "叹" });
  await client.detach();

  await expect.poll(async () => (await mockState(page)).saved.length, { timeout: 5000 }).toBe(1);

  const saved = (await mockState(page)).saved;
  expect(saved[0]?.content).toBe(
    "# 输入法测试\n\n他推开门，屋里没有人。叹\n\n## 小节 一\n\n夜雨敲窗。",
  );
});

test("切换标签后各章保留自己的撤销记录和滚动位置", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);

  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await page.keyboard.type("甲");
  await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第5章 长夜");
  // A long chapter first opens at the top with its caret on the first body
  // line; jump to the end to continue writing there for this scenario.
  await page.keyboard.press(DOCUMENT_END_KEY);
  await page.keyboard.type("乙");
  // Let CodeMirror finish its scroll-to-cursor, then park mid-document.
  await page.waitForTimeout(300);
  await page.locator(".cm-scroller").evaluate((el) => {
    el.scrollTop = 1500;
  });
  await page.waitForTimeout(300);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(1000);
  const passage = await visiblePassage(page);

  // Back in the first chapter, undo reverts only that chapter's edit.
  await tab(page, "第1章 初入").click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await page.keyboard.press(UNDO_KEY);
  await expect(page.locator(".cm-content")).not.toContainText("正文第一行。甲");
  await expect(page.locator(".cm-content")).toContainText("正文第一行。");

  // The long chapter kept its scroll position (CodeMirror only renders the
  // visible part, so check the offset first, then jump to the end for the text).
  await tab(page, "第5章 长夜").click();
  // The snapshot is applied on the next measure pass.
  await expectRestoredPassage(page, passage);
  await page.keyboard.press(DOCUMENT_END_KEY);
  await expect(page.locator(".cm-content")).toContainText("乙");
  await page.keyboard.press(UNDO_KEY);
  await expect(page.locator(".cm-content")).not.toContainText("乙");

  // The first chapter's undo did not touch the long one and vice versa; each
  // chapter was saved once, switching never re-saves.
  await tab(page, "第1章 初入").click();
  await expect(page.locator(".cm-content")).toContainText("正文第一行。");
  await expect(page.locator(".cm-content")).not.toContainText("正文第一行。甲");
  const state = await mockState(page);
  expect(state.saved.map((entry) => [entry.relPath, entry.content.slice(-1)])).toEqual([
    [CHAPTER_PATHS.first, "甲"],
    [CHAPTER_PATHS.fifth, "乙"],
    [CHAPTER_PATHS.first, "。"],
    [CHAPTER_PATHS.fifth, "。"],
  ]);
});

test("首次打开的章节从顶部开始显示", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第5章 长夜");
  await page.locator(".cm-scroller").evaluate((el) => {
    el.scrollTop = 1500;
  });
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(1000);

  // A chapter shown for the first time starts at its beginning, not where the
  // previous one happened to be scrolled to.
  await page.getByRole("button", { name: "第6章 再长", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第6章 再长");
  await expect.poll(() => scrollTop(page)).toBe(0);
  await expect(page.locator(".cm-content")).toContainText("再长第1段");
  // The caret starts on the first visible body line, not off-screen at the end.
  const caretInView = await page.evaluate(() => {
    const scroller = document.querySelector(".cm-scroller")?.getBoundingClientRect();
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!scroller || !range) {
      return false;
    }
    const caret = range.getBoundingClientRect();
    return (
      range.startContainer.parentElement
        ?.closest(".cm-line")
        ?.textContent?.startsWith("再长第1段") === true &&
      caret.top >= scroller.top &&
      caret.bottom <= scroller.bottom
    );
  });
  expect(caretInView).toBe(true);
});
