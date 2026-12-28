import { expect, test } from "@playwright/test";
import { installTauriMock } from "./fixtures/tauri-mock";
import { androidEditor, openNote, chapter, editorButton, documentText } from "./fixtures/markdown";
import {
  chooseMockVault,
  mockState,
  UNDO_KEY,
  DOCUMENT_END_KEY,
  scrollAfterLayout,
  scrollTop,
  visiblePassage,
  expectRestoredPassage,
} from "./helpers";

test("桌面直接读写库内文档和章节，Markdown 与章节语法不会串用", async ({ page }) => {
  await openNote(page);
  await page.locator(".cm-md-link").click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator(".cm-md-h1")).toHaveText("航班");
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "true");
  await editorButton(page, chapter.title).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("渡口");
  await expect(page.locator(".cm-content")).toContainText("- 列表");
  await expect(page.locator(".cm-strong")).toHaveText("你好");
  await expect(page.locator(".cm-em")).toHaveText("再见");
  await expect(page.locator(".cm-lore-dialogue")).toHaveText("“船快开了。”");
  await expect(page.locator(".cm-md-list")).toHaveCount(0);
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "true");
  await expect(page.getByRole("button", { name: /^(阅读|编辑|源码)$/ })).toHaveCount(0);
  await editorButton(page, "查看 Markdown 源码").click();
  await expect(page.locator(".cm-content")).toContainText("**你好**");
  await expect(editorButton(page, "排版设置")).toHaveCount(0);
  await page.getByRole("tab", { name: "随笔" }).click();
  await expect(page.locator(".cm-md-h1")).toHaveText("渡口随笔");
  await expect(page.locator(".cm-content")).toBeFocused();
  expect((await mockState(page)).saved).toEqual([]);
});

test("文档续写列表只在普通文档生效，长文查看源码后返回正文保留位置", async ({ page }) => {
  await openNote(
    page,
    false,
    "# 行程\n\n" +
      Array.from({ length: 160 }, (_, index) => "第" + index + "站，**夜班船** 还未靠岸。").join(
        "\n",
      ) +
      "\n\n- [ ] 等船",
  );
  await page.keyboard.press(DOCUMENT_END_KEY);
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("买票");
  expect(await documentText(page)).toMatch(/- \[ \] 等船\n- \[ \] 买票$/);
  const scroller = page.locator(".cm-scroller");
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(2500);
  await scroller.evaluate((el) => {
    el.scrollTop = 1800;
  });
  const topLine = () =>
    scroller.evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      // CM virtualizes lines. Wait until the new viewport covers this pixel.
      const firstVisible = Array.from(el.querySelectorAll(".cm-line")).find((line) => {
        const box = line.getBoundingClientRect();
        return box.top <= top + 3 && box.bottom > top + 3;
      });
      return firstVisible?.textContent?.split("，")[0] ?? "";
    });
  await expect.poll(topLine).toMatch(/^第\d+站/);
  const first = await topLine();
  for (const label of ["查看 Markdown 源码", "返回正文"]) {
    await editorButton(page, label).click();
    await expect.poll(topLine).toBe(first);
  }
});

test("桌面滚动阅读后切标签，回到原处点段落即可输入并撤销", async ({ page }) => {
  const content =
    "# 随笔\n\n" +
    Array.from({ length: 360 }, (_, i) => "第" + i + "段，江面升起了薄雾。").join("\n");
  await openNote(page, false, content);
  await scrollAfterLayout(page, 3100);
  const visible = await visiblePassage(page);
  await editorButton(page, chapter.title).click();
  await page.getByRole("tab", { name: "随笔" }).click();
  await expectRestoredPassage(page, visible);
  const box = (await page.locator(".cm-scroller").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + 105);
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.insertText("新写");
  await expect.poll(async () => Math.abs((await scrollTop(page)) - 3100)).toBeLessThan(80);
  const after = await documentText(page);
  const index = after.indexOf("新写");
  expect(index).toBeGreaterThan(content.indexOf("第90段"));
  expect(index).toBeLessThan(content.indexOf("第140段"));
  expect(after.replace("新写", "")).toBe(content);
  await page.keyboard.press(UNDO_KEY);
  expect(await documentText(page)).toBe(content);
});

test.describe("手机原位编辑", () => {
  test.use(androidEditor());
  test("从长文阅读和源码切回编辑后，输入落在可见位置并可撤销", async ({ page }) => {
    const doc =
      "# 站点\n\n" +
      Array.from({ length: 450 }, (_, index) => "第" + index + "站，夜班船还未靠岸。").join("\n");
    await openNote(page, true, doc);
    const scroller = page.locator(".cm-scroller");
    for (const [action, offset] of [
      ["切换到编辑模式", 3500],
      ["返回正文", 7200],
    ] as const) {
      if (action === "返回正文") await editorButton(page, "查看 Markdown 源码").tap();
      await scrollAfterLayout(page, offset);
      await expect
        .poll(() => scroller.evaluate((el) => el.scrollTop))
        .toBeGreaterThan(offset - 200);
      await editorButton(page, action).tap();
      await expect
        .poll(() =>
          scroller.evaluate((el) => {
            const bounds = el.getBoundingClientRect();
            const cursor = el.querySelector(".cm-cursor")?.getBoundingClientRect();
            return (
              !!cursor &&
              cursor.height > 0 &&
              cursor.top >= bounds.top &&
              cursor.bottom <= bounds.bottom
            );
          }),
        )
        .toBe(true);
      const position = await page.evaluate(
        () => window.__loreWorkbench.runtime.editorCore.getSelection()!.from,
      );
      expect(position).toBeGreaterThan(500);
      await page.keyboard.insertText("改写");
      expect(await documentText(page)).toBe(doc.slice(0, position) + "改写" + doc.slice(position));
      await page.keyboard.press(UNDO_KEY);
      expect(await documentText(page)).toBe(doc);
    }
  });
});

test("桌面在同一正文中连续换章并返回原来的阅读位置，不写入文件", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
  const navigation = page.getByRole("navigation", { name: "章节导航" });
  const progress = () =>
    page
      .locator(".cm-editor")
      .evaluate((el) => Number(getComputedStyle(el).getPropertyValue("--lore-read-progress")));
  await expect(navigation).toContainText("5 / 6");
  await expect(page.getByLabel("正文编辑区")).toHaveAttribute("contenteditable", "true");
  await page.locator(".cm-scroller").evaluate((el) => {
    el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.45;
  });
  await expect.poll(progress).toBeGreaterThan(0.38);
  await expect.poll(progress).toBeLessThan(0.55);
  const passage = await visiblePassage(page);
  await navigation.getByRole("button", { name: /^下一章/ }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第6章 再长");
  await expect(navigation.getByRole("button", { name: /^下一章/ })).toBeDisabled();
  await expect.poll(progress).toBe(0);
  await navigation.getByRole("button", { name: /^上一章/ }).click();
  await expect(navigation).toContainText("5 / 6");
  await expectRestoredPassage(page, passage);
  await expect.poll(progress).toBeGreaterThan(0.38);
  await expect(page.locator(".cm-content")).toBeFocused();
  expect((await mockState(page)).saved).toEqual([]);
});
