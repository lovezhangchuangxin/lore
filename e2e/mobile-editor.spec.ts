import { expect, test } from "@playwright/test";
import {
  openNote,
  editNote,
  source,
  editorButton,
  documentText,
  placeCaret,
  androidEditor,
} from "./fixtures/markdown";
import {
  copyText,
  mockState,
  mockEmit,
  UNDO_KEY,
  DOCUMENT_END_KEY,
  runtimeErrors,
  scrollAfterLayout,
  scrollTop,
  mobileBooks,
  expectRestoredPassage,
  visiblePassage,
} from "./helpers";

test.use(androidEditor());

test("文档默认防误触，点笔原地编辑，切回只读仍可复制和跟随链接", async ({ page }) => {
  await openNote(page, true);
  const content = page.locator(".cm-content");
  const original = await content.elementHandle();
  await expect(content).toHaveAttribute("contenteditable", "false");
  await expect(content).toHaveAttribute("aria-readonly", "true");
  await expect(content.locator(".cm-syntax-marker")).toHaveCount(0);
  await expect(editorButton(page, "查看 Markdown 源码")).toHaveCount(0);
  await content.locator(".cm-md-task-box").last().tap();
  await content.locator(".cm-md-h1").tap();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("拦截写入");
  await expect(content).toHaveAttribute("contenteditable", "false");
  await expect(page.locator(".cm-cursor")).toHaveCount(0);
  expect(await documentText(page)).toBe(source);
  await editorButton(page, "切换到编辑模式").tap();
  await expect(content).toHaveAttribute("contenteditable", "true");
  await expect(content.locator(".cm-md-strong")).toHaveText("忽然");
  await expect(content.locator(".cm-md-table-cell")).toHaveCount(9);
  await expect(content.locator(".cm-md-image img")).toHaveAttribute("alt", "图");
  await expect(content).not.toContainText("**忽然**");
  await editorButton(page, "查看 Markdown 源码").tap();
  await expect(content).toContainText("**忽然**");
  await editorButton(page, "切换到阅读模式").tap();
  await expect(content).toHaveAttribute("contenteditable", "false");
  await expect(content.locator(".cm-md-h1")).toHaveText("渡口随笔");
  await page.keyboard.press("ControlOrMeta+a");
  const copied = await copyText(page);
  expect(copied).toBe(source);
  await editorButton(page, "切换到编辑模式").tap();
  await expect(page.getByLabel("正文编辑区")).toBeVisible();
  await editorButton(page, "切换到阅读模式").tap();
  expect(await original.evaluate((el) => el.isConnected)).toBe(true);
  await page.getByRole("link", { name: "时间表" }).tap();
  await expect(content.locator(".cm-md-h1")).toHaveText("航班");
  expect((await mockState(page)).saved).toEqual([]);
});

test("跨文档切换和关闭标签不传递编辑权限，重新打开仍显示正文", async ({ page }) => {
  await editNote(page, true);
  await editorButton(page, "查看 Markdown 源码").tap();
  await editorButton(page, "返回上一页").tap();
  await editorButton(page, "时间表").tap();
  const content = page.locator(".cm-content");
  await expect(content).toHaveAttribute("contenteditable", "false");
  await editorButton(page, "切换到编辑模式").tap();
  await editorButton(page, "已打开文档").tap();
  await editorButton(page, "随笔").tap();
  await expect(content).toHaveAttribute("contenteditable", "false");
  await expect(content.locator(".cm-md-h1")).toHaveText("渡口随笔");
  await editorButton(page, "切换到编辑模式").tap();
  await editorButton(page, "已打开文档").tap();
  await editorButton(page, "关闭 随笔").tap();
  await expect(content.locator(".cm-md-h1")).toHaveText("航班");
  await expect(content).toHaveAttribute("contenteditable", "false");
  await editorButton(page, "返回上一页").tap();
  await expect(page.getByRole("tab", { name: "文件" })).toBeVisible();
  expect((await mockState(page)).saved).toEqual([]);
});

test("从文件列表打开章节时只读，点笔与眼睛保留同一段、网格和强调", async ({ page }) => {
  await openNote(page, true);
  await editorButton(page, "返回上一页").tap();
  await page.getByRole("tab", { name: "书架" }).tap();
  await mobileBooks(page).tap();
  await editorButton(page, "打开正文").tap();
  const content = page.locator(".cm-content");
  const original = await content.elementHandle();
  const saved = await visiblePassage(page);
  await content.locator(".cm-chapter-body").first().tap();
  await expect(content).toHaveAttribute("contenteditable", "false");
  await page.keyboard.insertText("误触");
  await expect(content).not.toContainText("误触");
  for (const label of ["切换到编辑模式", "切换到阅读模式"]) {
    await editorButton(page, label).tap();
    await expect(content).toHaveAttribute("contenteditable", String(label === "切换到编辑模式"));
    await expectRestoredPassage(page, saved);
    await expect(content.locator(".cm-strong")).toHaveText("你好");
    await expect(content.locator(".cm-em")).toHaveText("再见");
    expect(
      await content
        .locator(".cm-chapter-body")
        .first()
        .evaluate((el) => getComputedStyle(el, "::before").backgroundImage),
    ).toContain("repeating-linear-gradient");
    expect(await original.evaluate((el) => el.isConnected)).toBe(true);
  }
  await mockEmit(page, "backButton");
  await expect(editorButton(page, "打开正文")).toBeVisible();
  expect((await mockState(page)).saved).toEqual([]);
});

test("手机顶栏选区排版与撤销重做共享原稿，窄屏操作不会挤出视口", async ({ page }) => {
  const text = "河湾有雾。";
  await editNote(page, true, text);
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
  await editorButton(page, "查看 Markdown 源码").tap();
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
      await page.locator(".cm-md-h1").tap();
      await editorButton(page, "切换到编辑模式").tap();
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
  await editNote(page, true, doc);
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

test("短文滚动一小段后弹键盘，切换两次都保留同一处正文", async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.dataset.imeVisible = "false";
    });
  });
  const doc =
    "# 随笔\n\n" + Array.from({ length: 16 }, (_, i) => "第" + i + "段，海上有雾。").join("\n");
  await openNote(page, true, doc);
  await scrollAfterLayout(page, 30);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(10);
  const before = await visiblePassage(page);
  await editorButton(page, "切换到编辑模式").tap();
  await page.setViewportSize({ width: 360, height: 390 });
  await page.evaluate(() => {
    document.documentElement.dataset.imeVisible = "true";
  });
  await expectRestoredPassage(page, before);
  expect(await documentText(page)).toBe(doc);
  await editorButton(page, "切换到阅读模式").tap();
  await page.setViewportSize({ width: 360, height: 740 });
  await expectRestoredPassage(page, before);
  expect((await mockState(page)).saved).toEqual([]);
});
test("软键盘展开后续写和横屏输入为拼音浮层留出一行", async ({ page }) => {
  const initial = "# 随笔\n\n" + "河边传来脚步声。\n".repeat(80);
  await editNote(page, true, initial);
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
  await expect(page.getByLabel("阅读模式", { exact: true })).toBeVisible();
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
    await editorButton(page, "切换到编辑模式").tap();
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
  await expect(page.getByLabel("阅读模式", { exact: true })).toBeVisible();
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
  await editNote(page, true);
  await page.keyboard.press(DOCUMENT_END_KEY);
  await page.keyboard.insertText("雨停了。");
  await editorButton(page, "切换到阅读模式").tap();
  await expect(page.getByLabel("阅读模式")).toContainText("雨停了。");
  await expect(page.getByLabel("阅读模式")).toHaveAttribute("contenteditable", "false");
  await expect(editorButton(page, "排版设置")).toHaveCount(0);
  await editorButton(page, "切换到编辑模式").tap();
  await editorButton(page, "查看 Markdown 源码").tap();
  await expect(page.locator(".cm-content")).toContainText("**忽然**");
  await editorButton(page, "返回正文").tap();
  await expect(page.locator(".cm-md-strong")).toHaveText("忽然");
  await page.keyboard.press(UNDO_KEY);
  await expect.poll(() => documentText(page)).toBe(source);
  expect(await page.locator(".cm-scroller").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
    0,
  );
});
