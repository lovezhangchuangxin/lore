import { expect, test, type Page } from "@playwright/test";
import { installTauriMock } from "./fixtures/tauri-mock";
import {
  chooseMockVault,
  UNDO_KEY,
  DOCUMENT_END_KEY,
  scrollAfterLayout,
  scrollTop,
} from "./helpers";
import { androidEditor } from "./fixtures/markdown";
import { openChapter, setRange, TYPOGRAPHY_KEY } from "./fixtures/typography";

function topChapterLine(page: Page, offset: number) {
  return page.locator(".cm-scroller").evaluate((el, y) => {
    const top = el.getBoundingClientRect().top;
    const visible = Array.from(el.querySelectorAll(".cm-line")).find(
      (line) => line.getBoundingClientRect().bottom > top + y,
    );
    return visible?.textContent?.slice(0, 14) ?? "";
  }, offset);
}

// Sampling the actual paint catches clipped rules, which have the same
// computed gradient as working ones. Solid red isolates the grid from text.
for (const mobile of [false, true]) {
  test.describe(mobile ? "手机只读正文" : "桌面正文", () => {
    test.use(mobile ? androidEditor() : {});
    for (const settings of [
      { fontSize: 18, lineHeight: 1.55, paragraphSpacing: 1.1, gridStyle: "dashed" },
      { fontSize: 17, lineHeight: 1.75, paragraphSpacing: 0, gridStyle: "solid" },
      { fontSize: 25, lineHeight: 1.45, paragraphSpacing: 0.7, gridStyle: "dashed" },
      { fontSize: 12, lineHeight: 1.4, paragraphSpacing: 2, gridStyle: "solid" },
    ]) {
      test(
        "每一行正文都画信纸线，标题和空段留白 · " + settings.fontSize + "px",
        async ({ page }) => {
          await page.setViewportSize({ width: 960, height: 1080 });
          await page.addInitScript(
            ({ key, settings: prefs }) => {
              localStorage.setItem(
                key,
                JSON.stringify({ ...prefs, gridColor: "#ff0000", gridOpacity: 1 }),
              );
            },
            { key: TYPOGRAPHY_KEY, settings },
          );
          const content = [
            "# 章标题",
            "第一句。",
            "第二句。",
            "",
            "## 小节",
            "第三句。",
            "数不清的微光落进水面。".repeat(9),
            "最后一行。",
            "",
          ].join("\n");
          await openChapter(page, mobile, content);
          await expect(page.locator(".cm-chapter-body")).toHaveCount(5);
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          await expect(page.locator(".cm-content")).toHaveAttribute(
            "contenteditable",
            String(!mobile),
          );
          const expected = await page.locator(".cm-chapter-body").evaluateAll((elements) =>
            elements.flatMap((element) => {
              const box = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              const step = parseFloat(style.lineHeight);
              const rows = Math.round((box.height - parseFloat(style.paddingBottom)) / step);
              return Array.from(
                { length: rows },
                (_, index) => Math.round(box.top + (index + 1) * step) - 1,
              );
            }),
          );
          expect(expected.length).toBeGreaterThan(5);
          const png = await page.screenshot({ scale: "css" });
          const actual = await page.evaluate(async (data) => {
            const img = new Image();
            img.src = "data:image/png;base64," + data;
            await img.decode();
            const canvas = document.createElement("canvas");
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(img, 0, 0);
            const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
            // A rule between device pixels shares its coverage across two rows.
            const rules: { start: number; end: number }[] = [];
            for (let y = 0; y < img.height; y++) {
              let painted = 0;
              for (let x = 0; x < img.width; x++) {
                const index = (y * img.width + x) * 4;
                if (
                  pixels[index]! - pixels[index + 1]! > 64 &&
                  pixels[index]! - pixels[index + 2]! > 64
                )
                  painted++;
              }
              if (painted > 120) {
                const previous = rules.at(-1);
                if (previous && previous.end === y - 1) previous.end = y;
                else rules.push({ start: y, end: y });
              }
            }
            return rules;
          }, png.toString("base64"));
          expect(actual, "应只在正文各行下方画线，预期纵坐标为 " + expected.join(",")).toHaveLength(
            expected.length,
          );
          actual.forEach(({ start, end }, i) => {
            expect(end - start).toBeLessThanOrEqual(1);
            expect(Math.abs((start + end) / 2 - expected[i]!)).toBeLessThanOrEqual(1);
          });
        },
      );
    }
  });
}

test("从源码切回大字排版时保留可见光标，首次输入不跳动", async ({ page }) => {
  await page.addInitScript(
    (key) =>
      localStorage.setItem(
        key,
        JSON.stringify({ fontSize: 30, lineHeight: 2, paragraphSpacing: 1.5 }),
      ),
    TYPOGRAPHY_KEY,
  );
  const content =
    "# 大字\n" + Array.from({ length: 260 }, (_, i) => i + " 风停了。天亮了。").join("\n");
  await openChapter(page, false, content);
  await page.getByRole("button", { name: "查看 Markdown 源码", exact: true }).click();
  await scrollAfterLayout(page, 3200);
  const scroller = page.locator(".cm-scroller");
  const box = (await scroller.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.8);
  const line = await scroller.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return el.ownerDocument
      .elementFromPoint(b.x + b.width / 2, b.y + b.height * 0.8)
      ?.closest(".cm-line")?.textContent;
  });
  expect(line).toMatch(/^\d+ 风停了/);
  await page.getByRole("button", { name: "返回正文", exact: true }).click();
  await expect(scroller.locator(".cm-cursor")).toBeInViewport({ ratio: 1 });
  const top = await scrollTop(page);
  await page.keyboard.insertText("改写");
  await expect(scroller.locator(".cm-chapter-body").filter({ hasText: "改写" })).toHaveText(
    line + "改写",
  );
  expect(Math.abs((await scrollTop(page)) - top)).toBeLessThan(4);
  await page.keyboard.press(UNDO_KEY);
  await expect(scroller).not.toContainText("改写");
});

test("修改排版后保持长章节的滚动锚点，不重建编辑器", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第5章 长夜");
  await page.locator(".cm-scroller").evaluate((el) => {
    el.scrollTop = 1500;
  });
  await expect
    .poll(async () => await page.locator(".cm-scroller").evaluate((el) => el.scrollTop))
    .toBeGreaterThan(1000);
  const topLine = () => topChapterLine(page, 4);
  await expect.poll(topLine).not.toBe("");
  const before = await topLine();
  const editorNode = await page.locator(".cm-editor").elementHandle();

  await page.getByRole("button", { name: "排版设置", exact: true }).click();
  await setRange(page, "字号", 24);
  await expect
    .poll(() =>
      page
        .locator(".cm-editor")
        .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--lore-editor-font-size")),
    )
    .toBe("24px");

  await expect.poll(topLine).toBe(before);
  expect(await editorNode.evaluate((node) => node === document.querySelector(".cm-editor"))).toBe(
    true,
  );
});

test("组字中延后的排版变更不会污染切标签前的滚动位置", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第5章 长夜");
  await page.locator(".cm-scroller").evaluate((el) => {
    el.scrollTop = 2400;
  });
  await expect
    .poll(async () => await page.locator(".cm-scroller").evaluate((el) => el.scrollTop))
    .toBeGreaterThan(1800);
  const topLine = () => topChapterLine(page, 6);
  await expect.poll(topLine).not.toBe("");
  const before = await topLine();

  // Put the caret on a visible line and start a real IME composition.
  const targetLine = page.locator(".cm-line").filter({ hasText: before }).first();
  const box = await targetLine.boundingBox();
  if (!box) throw new Error("visible line not found");
  await page.mouse.click(box.x + box.width - 24, box.y + box.height / 2);
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", {
    text: "zhong",
    selectionStart: 5,
    selectionEnd: 5,
  });
  await client.detach();

  // Request a new font size while composing; it must stay deferred.
  const deferred = await page.evaluate(() => {
    const runtime = window.__loreWorkbench.runtime;
    const editor = document.querySelector<HTMLElement>(".cm-editor");
    if (!editor) return null;
    const vars: Record<string, string> = {};
    for (let index = 0; index < editor.style.length; index += 1) {
      const key = editor.style.item(index);
      if (key.startsWith("--")) vars[key] = editor.style.getPropertyValue(key);
    }
    vars["--lore-editor-font-size"] = "28px";
    runtime.editorCore.applyTypography(vars);
    return {
      composing: runtime.editorCore.isComposing(),
      applied: editor.style.getPropertyValue("--lore-editor-font-size"),
    };
  });
  expect(deferred).toEqual({ composing: true, applied: "18px" });

  await page.locator(".lore-tab").filter({ hasText: "第1章 初入" }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await page.locator(".lore-tab").filter({ hasText: "第5章 长夜" }).click();
  await expect
    .poll(() =>
      page
        .locator(".cm-editor")
        .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--lore-editor-font-size")),
    )
    .toBe("28px");
  await expect.poll(topLine).toBe(before);
});

test("新段落组字提交后文字位置不横向跳动", async ({ page }) => {
  await openChapter(page);
  await page.locator(".cm-content").click();
  await page.keyboard.press(DOCUMENT_END_KEY);
  const client = await page.context().newCDPSession(page);
  const measure = () =>
    page.evaluate(() => {
      const line = Array.from(document.querySelectorAll<HTMLElement>(".cm-line")).find((item) =>
        /zhong|中/.test(item.textContent ?? ""),
      );
      if (!line) return null;
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && (node.textContent ?? "").trim().length === 0) node = walker.nextNode();
      if (!node) return null;
      const range = document.createRange();
      range.selectNodeContents(node);
      return {
        text: node.textContent ?? "",
        left: range.getBoundingClientRect().left - line.getBoundingClientRect().left,
      };
    });
  await client.send("Input.imeSetComposition", {
    text: "zhong",
    selectionStart: 5,
    selectionEnd: 5,
  });
  const preedit = await measure();
  expect(preedit?.text).toContain("zhong");
  expect(preedit?.left).toBeGreaterThan(30);
  await client.send("Input.insertText", { text: "中" });
  await client.detach();
  await expect.poll(async () => (await measure())?.text).toContain("中");
  const committed = await measure();
  expect(Math.abs((committed?.left ?? 0) - (preedit?.left ?? 0))).toBeLessThan(1);
});
