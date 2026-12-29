import { test, expect } from "@playwright/test";
import {
  androidEditor,
  documentText,
  editNote,
  editorButton,
  openNote,
  placeCaret,
} from "./fixtures/markdown";
import { mockEmit, mockState, UNDO_KEY } from "./helpers";

test("跳转不预先打开候选，取消归还焦点，返回恢复原选区", async ({ page }) => {
  await openNote(page);
  await placeCaret(page, 5, 2);
  await page.keyboard.press("ControlOrMeta+p");
  const input = page.getByRole("combobox", { name: "跳转目标" });
  await expect(input).toBeFocused();
  await input.fill("第一章");
  await expect(page.getByRole("option")).toHaveCount(1);
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await input.dispatchEvent("keydown", { key: "Escape", keyCode: 229 });
  await expect(input).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(1);
  expect((await mockState(page)).saved).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".cm-content")).toBeFocused();
  await editorButton(page, "快速跳转").click();
  await input.fill("１");
  await input.press("Enter");
  await expect(page.locator(".cm-chapter-title")).toHaveText("渡口");
  await editorButton(page, "导航后退").click();
  await expect(page.locator(".cm-md-h1")).toHaveText("渡口随笔");
  await editorButton(page, "导航前进").click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("渡口");
  await editorButton(page, "回到原稿").click();
  await expect(page.locator(".cm-content")).toBeFocused();
  expect(
    await page.evaluate(() => window.__loreWorkbench.runtime.editorCore.getSelection()),
  ).toMatchObject({ from: 2, to: 5 });
});

test("切回窗口后立即跳转，延迟恢复焦点不能把输入带回原稿", async ({ page }) => {
  const source = "原稿不能改动";
  await openNote(page, false, source);
  await placeCaret(page, 0, source.length);
  const jump = editorButton(page, "快速跳转");
  await jump.evaluate(async (button) => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    if (!(button instanceof HTMLButtonElement)) throw new Error("缺少快速跳转按钮");
    button.click();
    await new Promise(requestAnimationFrame);
  });
  await expect(page.getByRole("combobox", { name: "跳转目标" })).toBeFocused();
  await page.keyboard.insertText("渡口");
  await expect(page.getByRole("combobox", { name: "跳转目标" })).toHaveValue("渡口");
  await page.keyboard.press("Escape");
  await expect(page.locator(".cm-content")).toBeFocused();
  expect(await documentText(page)).toBe(source);
});

test("小节跳转识别重复标题并排除代码块，同篇可后退", async ({ page }) => {
  const text = "# 目录\n\n~~~\n# 例子\n~~~\n\n## 城门\n\n正文\n\n## 城门\n尾";
  await openNote(page, false, text);
  await placeCaret(page, 2);
  await page.keyboard.press("ControlOrMeta+p");
  await editorButton(page, "本篇标题").click();
  await expect(page.getByRole("option")).toHaveCount(3);
  await expect(page.getByRole("option").nth(1)).toContainText("目录 · 正文");
  await expect(page.getByRole("option").last()).toContainText("目录 · 尾");
  await page.getByRole("option").last().click();
  const position = () =>
    page.evaluate(() => window.__loreWorkbench.runtime.editorCore.getSelection()?.from);
  await expect.poll(position).toBe(text.lastIndexOf("##"));
  await editorButton(page, "导航后退").click();
  await expect.poll(position).toBe(2);
});

test.describe("手机跳转", () => {
  test.use(androidEditor());
  test("从普通文档跳到章节后只读，系统返回恢复编辑许可", async ({ page }) => {
    await editNote(page, true);
    await placeCaret(page, 4);
    await editorButton(page, "快速跳转与搜索").tap();
    await page.getByRole("combobox").fill("渡口.md");
    await page.getByRole("option").first().tap();
    await expect(page.locator(".cm-chapter-title")).toHaveText("渡口");
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
    await mockEmit(page, "backButton");
    await expect(page.locator(".cm-md-h1")).toHaveText("渡口随笔");
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "true");
    await expect
      .poll(() =>
        page.evaluate(() => window.__loreWorkbench.runtime.editorCore.getSelection()?.from),
      )
      .toBe(4);
  });
});

test("选中文字查找、首尾绕回、组字与英文大小写", async ({ page }) => {
  const source = "# 𠮷\n\nABC abc ABC\n";
  await openNote(page, false, source);
  const offset = source.indexOf("ABC");
  await placeCaret(page, offset, offset + 3);
  await page.keyboard.press("ControlOrMeta+f");
  const input = page.getByRole("textbox", { name: "查找文字" });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("ABC");
  const count = page.locator(".lore-find-count");
  await expect(count).toHaveText("1 / 3");
  await expect(page.locator(".cm-lore-match")).toHaveCount(3);
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await input.dispatchEvent("keydown", { key: "Escape", keyCode: 229 });
  await expect(count).toHaveText("1 / 3");
  await input.press("Shift+Enter");
  await expect(count).toHaveText("3 / 3");
  await expect(page.getByText("已回到最后一处")).toBeVisible();
  await editorButton(page, "区分大小写").click();
  await expect(count).toHaveText("2 / 2");
  await input.press("Enter");
  await expect(count).toHaveText("1 / 2");
  await input.press("Escape");
  await expect(page.locator(".cm-lore-match")).toHaveCount(0);
  await expect(page.locator(".cm-content")).toBeFocused();
  expect(await documentText(page)).toBe(source);
});

test("替换预览允许取消，保留粗体与链接，跨标记跳过，一次撤销", async ({ page }) => {
  const source = "# 标题\n\n**铜铃** [铜铃](铜铃.md) **铜**铃 铜铃";
  await openNote(page, false, source);
  await page.keyboard.press("ControlOrMeta+f");
  const input = page.getByLabel("查找文字");
  await input.fill("铜铃");
  await expect(page.locator(".lore-find-count")).toHaveText("1 / 4");
  await editorButton(page, "展开替换").click();
  await page.getByLabel("替换为").fill("银铃");
  await editorButton(page, "全部替换").click();
  await expect(page.getByText("将替换 3 处，跳过 1 处")).toBeVisible();
  expect(await documentText(page)).toBe(source);
  await editorButton(page, "取消").click();
  await editorButton(page, "全部替换").click();
  await editorButton(page, "确认替换").click();
  await expect(page.getByText("已替换 3 处，跳过 1 处")).toBeVisible();
  expect(await documentText(page)).toBe("# 标题\n\n**银铃** [银铃](铜铃.md) **铜**铃 银铃");
  await editorButton(page, "关闭查找").click();
  await page.keyboard.press(UNDO_KEY);
  await expect.poll(() => documentText(page)).toBe(source);
});

test("排版查不到链接目标，源码支持逐处替换和高亮", async ({ page }) => {
  const source = "[钟声](a.md) [河岸](a.md)";
  await openNote(page, false, source);
  await page.keyboard.press("ControlOrMeta+f");
  await page.getByLabel("查找文字").fill("a.md");
  await expect(page.getByText("没有匹配", { exact: true })).toBeVisible();
  await editorButton(page, "查看 Markdown 源码").click();
  await expect(page.locator(".cm-lore-match")).toHaveCount(2);
  await editorButton(page, "展开替换").click();
  await page.getByLabel("替换为").fill("b.md");
  await editorButton(page, "替换").click();
  await expect(page.locator(".cm-lore-current")).toHaveText("a.md");
  expect(await documentText(page)).toBe(source.replace("a.md", "b.md"));
});

test("编辑器组字期间不拦截快捷键，不替换预编辑的拼音", async ({ page }) => {
  await openNote(page, false, "钟声");
  await placeCaret(page, 2);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
  for (const key of ["f", "p"])
    await page.locator(".cm-content").dispatchEvent("keydown", { key, ctrlKey: true });
  await expect(page.locator(".lore-find,.lore-jump")).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__loreWorkbench.runtime.editorCore.find.prepare("坏", true)),
  ).toBeNull();
  await cdp.send("Input.insertText", { text: "钟" });
  await cdp.detach();
  await expect.poll(() => documentText(page)).toBe("钟声钟");
});

test.describe("手机查找", () => {
  test.use(androidEditor());
  test("阅读锁下只浏览，解锁才显示替换，系统返回收起查找", async ({ page }) => {
    await openNote(page, true);
    await editorButton(page, "快速跳转与搜索").tap();
    await editorButton(page, "篇内查找").tap();
    await page.getByLabel("查找文字").fill("渡口");
    await expect(page.locator(".lore-find-count")).toHaveText("1 / 1");
    await expect(editorButton(page, "展开替换")).toHaveCount(0);
    await editorButton(page, "切换到编辑模式").tap();
    await expect(editorButton(page, "展开替换")).toBeVisible();
    await editorButton(page, "展开替换").tap();
    await page.getByLabel("替换为").fill("港口");
    await editorButton(page, "替换").tap();
    await expect.poll(() => documentText(page)).toContain("港口随笔");
    await mockEmit(page, "backButton");
    await expect(page.locator(".lore-find")).toHaveCount(0);
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "true");
  });
});
