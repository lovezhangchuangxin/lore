import { expect, test } from "@playwright/test";
import {
  openNote,
  source,
  editorButton,
  documentText,
  placeCaret,
  androidEditor,
} from "./fixtures/markdown";
import {
  mockState,
  mockEmit,
  UNDO_KEY,
  DOCUMENT_END_KEY,
  runtimeErrors,
  scrollAfterLayout,
} from "./helpers";

test.use(androidEditor());
test("手机顶栏选区排版与撤销重做共享原稿，窄屏操作不会挤出视口", async ({ page }) => {
  const text = "河湾有雾。";
  await openNote(page, true, text);
  const undo = editorButton(page, "撤销");
  const redo = editorButton(page, "重做");
  const bold = editorButton(page, "粗体");
  const editor = page.locator(".cm-content");
  await expect(undo).toHaveCount(0);
  await page.evaluate(() => {
    document.documentElement.dataset.imeVisible = "true";
  });
  await placeCaret(page, 0, 2);
  await expect(bold).toBeVisible();
  await expect(undo).toBeDisabled();
  const bar = page.locator(".lore-mobile-topbar");
  const height = await bar.evaluate((el) => el.clientHeight);
  for (const width of [320, 350, 380, 390, 468]) {
    await page.setViewportSize({ width, height: 390 });
    await expect
      .poll(() =>
        bar.evaluate(
          (el, h) =>
            el.clientHeight === h &&
            Array.from(el.querySelectorAll("button")).every((button) => {
              const r = button.getBoundingClientRect();
              return r.width >= 40 && r.height >= 40 && r.left >= 0 && r.right <= innerWidth;
            }),
          height,
        ),
      )
      .toBe(true);
  }
  await bold.tap();
  await expect(editor).toBeFocused();
  await expect(page.locator(".cm-md-strong")).toHaveText("河湾");
  await expect(redo).toBeDisabled();
  await undo.tap();
  expect(await documentText(page)).toBe(text);
  await expect(undo).toBeDisabled();
  await redo.tap();
  expect(await documentText(page)).toBe("**河湾**有雾。");
  await expect(editor).toBeFocused();
  await editorButton(page, "切换到阅读模式").tap();
  await expect(bold).toHaveCount(0);
  await expect(undo).toHaveCount(0);
  await editorButton(page, "切换到编辑模式").tap();
  await editorButton(page, "切换到源码模式").tap();
  await expect(bold).toHaveCount(0);
  await undo.tap();
  expect(await documentText(page)).toBe(text);
  await expect(redo).toBeEnabled();
  expect(await runtimeErrors(page)).toEqual([]);
});

for (const tapped of [false, true]) {
  test(
    tapped ? "软键盘弹出时保留已经点选的段落" : "首开文档等键盘弹出后仍从首段开始",
    async ({ page }) => {
      await page.addInitScript(() => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.dataset.imeVisible = "false";
        });
      });
      const doc =
        "# 随笔\n\n" + Array.from({ length: 16 }, (_, i) => "第" + i + "段，海上有雾。").join("\n");
      await openNote(page, true, doc);
      const scroller = page.locator(".cm-scroller");
      const caret = () =>
        page.evaluate(() => window.__loreWorkbench.runtime.editorCore.getSelection()!.from);
      expect(await caret()).toBe(doc.length);
      if (tapped)
        await page
          .locator(".cm-line")
          .filter({ hasText: "第14段" })
          .tap({ position: { x: 35, y: 10 } });
      if (tapped) await expect.poll(caret).toBeLessThan(doc.indexOf("第15段"));
      const before = await caret();
      if (tapped) expect(before).toBeGreaterThanOrEqual(doc.indexOf("第14段"));
      await page.setViewportSize({ width: 360, height: 390 });
      await page.evaluate(() => {
        document.documentElement.dataset.imeVisible = "true";
      });
      await expect.poll(caret).toBe(tapped ? before : doc.indexOf("第0段"));
      await expect.poll(() => scroller.evaluate((el) => el.scrollTop > 0)).toBe(tapped);
      const pos = await caret();
      await page.keyboard.insertText("潮");
      expect(await documentText(page)).toBe(doc.slice(0, pos) + "潮" + doc.slice(pos));
    },
  );
}
test("横屏首次弹出键盘后，首段和光标同时可见", async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 375 });
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.dataset.imeVisible = "false";
    });
  });
  const doc = "# 随笔\n\n风吹来。\n\n灯亮了。";
  await openNote(page, true, doc);
  await page.evaluate(() => {
    document.documentElement.dataset.imeVisible = "true";
  });
  await expect(page.locator(".lore-mobile-editor-bar")).toBeHidden();
  await page.setViewportSize({ width: 740, height: 175 });
  await expect
    .poll(() =>
      page.locator(".cm-scroller").evaluate((el) => {
        const box = el.getBoundingClientRect();
        const cursor = el.querySelector(".cm-cursor")?.getBoundingClientRect();
        return (
          !!cursor && cursor.height > 0 && cursor.top >= box.top && cursor.bottom <= box.bottom - 20
        );
      }),
    )
    .toBe(true);
  await page.keyboard.insertText("夜");
  expect(await documentText(page)).toBe(doc.replace("风吹来", "夜风吹来"));
});
test("软键盘展开后续写和横屏输入为拼音浮层留出一行", async ({ page }) => {
  const initial = "# 随笔\n\n" + "河边传来脚步声。\n".repeat(80);
  await openNote(page, true, initial);
  await page.evaluate(() => {
    document.documentElement.dataset.imeVisible = "true";
  });
  const gap = () =>
    page.locator(".cm-scroller").evaluate((el) => {
      const box = el.getBoundingClientRect();
      const cursor = el.querySelector(".cm-cursor")?.getBoundingClientRect();
      return cursor && cursor.height && cursor.top >= box.top ? box.bottom - cursor.bottom : 0;
    });
  await page.setViewportSize({ width: 360, height: 432 });
  await page.keyboard.press(DOCUMENT_END_KEY);
  const phrase = "她回过头，雨声渐远。".repeat(30);
  await page.keyboard.insertText(phrase);
  await expect.poll(gap).toBeGreaterThanOrEqual(28);
  await page.setViewportSize({ width: 740, height: 175 });
  await page.keyboard.insertText(phrase);
  await expect.poll(gap).toBeGreaterThanOrEqual(18);
  expect(await documentText(page)).toBe(initial + phrase + phrase);
  expect(await runtimeErrors(page)).toEqual([]);
});
test("长文中跟随链接跨到章节再返回，链接保持原来的屏幕位置", async ({ page }) => {
  const content =
    "# 随笔\n\n" +
    Array.from({ length: 220 }, (_, i) =>
      i === 120
        ? "[船期](时间表.md) [渡口](夜行船/正文/第1章%20渡口.md)"
        : i + " 门外的声音越来越小。",
    ).join("\n");
  await openNote(page, true, content);
  await editorButton(page, "切换到阅读模式").tap();
  const scroller = page.locator(".cm-scroller");
  await scrollAfterLayout(page, 3070);
  const position = () =>
    scroller.evaluate((el) => el.querySelector(".cm-md-link")?.getBoundingClientRect().top);
  const link = page.getByRole("link", { name: "渡口" });
  await expect(link).toBeInViewport();
  const y = await position();
  for (const [label, selector] of [
    ["船期", ".cm-md-h1"],
    ["渡口", ".cm-chapter-title"],
  ] as const) {
    await page.getByRole("link", { name: label }).tap();
    await expect(page.locator(selector)).toHaveText(label === "船期" ? "航班" : "渡口");
    await editorButton(page, label === "船期" ? "切换到编辑模式" : "切换到写作模式").tap();
    await editorButton(page, "返回上一页").tap();
    await expect(page.getByLabel("阅读模式", { exact: true })).toBeVisible();
    await page.keyboard.insertText("误触");
    expect(await documentText(page)).toBe(content);
    await expect(link).toBeInViewport();
    await expect.poll(async () => Math.abs(((await position()) ?? Infinity) - y!)).toBeLessThan(4);
  }
  expect((await mockState(page)).saved).toEqual([]);
});
test("跟随文档和章节链接后，顶部和系统返回都能回到来源文档", async ({ page }) => {
  const content = "# 随笔\n\n[船期](时间表.md)\n\n[渡口](夜行船/正文/第1章%20渡口.md)\n";
  await openNote(page, true, content);
  await editorButton(page, "切换到阅读模式").tap();
  await page.getByRole("link", { name: "船期" }).tap();
  await expect(page.locator(".cm-md-h1")).toHaveText("航班");
  await editorButton(page, "返回上一页").tap();
  await expect(page.locator(".cm-md-h1")).toHaveText("随笔");
  await page.getByRole("link", { name: "渡口" }).tap();
  await expect(page.locator(".cm-chapter-title")).toHaveText("渡口");
  await expect(editorButton(page, "返回上一页")).toBeVisible();
  await mockEmit(page, "backButton");
  await expect(page.getByLabel("阅读模式").locator(".cm-md-h1")).toHaveText("随笔");
  // The target is already open on the second visit.
  await page.getByRole("link", { name: "船期" }).tap();
  await expect(page.locator(".cm-md-h1")).toHaveText("航班");
  await mockEmit(page, "backButton");
  await expect(page.locator(".cm-md-h1")).toHaveText("随笔");
  await editorButton(page, "返回上一页").tap();
  await expect(page.getByRole("tab", { name: "文件" })).toBeVisible();
  expect((await mockState(page)).saved).toEqual([]);
});
test("可以阅读、查看原文、回到编辑和撤销，没有章节排版入口", async ({ page }) => {
  await openNote(page, true);
  await page.keyboard.press(DOCUMENT_END_KEY);
  await page.keyboard.insertText("雨停了。");
  await editorButton(page, "切换到阅读模式").tap();
  await expect(page.getByLabel("阅读模式")).toContainText("雨停了。");
  await expect(page.getByLabel("阅读模式")).toHaveAttribute("contenteditable", "false");
  await expect(editorButton(page, "排版设置")).toHaveCount(0);
  await editorButton(page, "切换到编辑模式").tap();
  await editorButton(page, "切换到源码模式").tap();
  await expect(page.locator(".cm-content")).toContainText("**忽然**");
  await editorButton(page, "返回排版编辑").tap();
  await expect(page.locator(".cm-md-strong")).toHaveText("忽然");
  await page.keyboard.press(UNDO_KEY);
  await expect.poll(() => documentText(page)).toBe(source);
  expect(await page.locator(".cm-scroller").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
    0,
  );
});
