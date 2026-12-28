import { expect, test } from "@playwright/test";
import { installTauriMock } from "./fixtures/tauri-mock";
import { openNote, chapter, editorButton } from "./fixtures/markdown";
import {
  chooseMockVault,
  chooseSidebarMenu,
  mockState,
  mockEmit,
  mobileBooks,
  fillPrompt,
} from "./helpers";
import { openChapter, setRange, row, CHAPTER, TYPOGRAPHY_KEY } from "./fixtures/typography";

test("桌面端章节默认排版、设置即时生效且不修改正文", async ({ page }) => {
  await openChapter(page);

  const styles = await page.evaluate(() => {
    const content = document.querySelector<HTMLElement>(".cm-content");
    const scroller = document.querySelector<HTMLElement>(".cm-scroller");
    const title = document.querySelector<HTMLElement>(".cm-chapter-title");
    const empty = document.querySelector<HTMLElement>(".cm-chapter-empty");
    const bodyLine = Array.from(document.querySelectorAll<HTMLElement>(".cm-line")).find(
      (line) => line.textContent?.startsWith("第一段") === true,
    );
    if (!content || !scroller || !title || !empty || !bodyLine) {
      throw new Error("chapter decorations are missing");
    }
    const lineStyle = getComputedStyle(bodyLine);
    const gridStyle = getComputedStyle(bodyLine, "::before");
    const emptyStyle = getComputedStyle(empty);
    const titleStyle = getComputedStyle(title);
    return {
      contentMaxWidth: getComputedStyle(content).maxWidth,
      fontSize: parseFloat(lineStyle.fontSize),
      lineHeight: parseFloat(lineStyle.lineHeight),
      textIndent: parseFloat(lineStyle.textIndent),
      paragraphPadding: parseFloat(lineStyle.paddingBottom),
      emptyPadding: parseFloat(emptyStyle.paddingBottom),
      emptyIndent: parseFloat(emptyStyle.textIndent),
      titleSize: parseFloat(titleStyle.fontSize),
      titleAlign: titleStyle.textAlign,
      gridBackground: gridStyle.backgroundImage,
      gridMask: gridStyle.maskImage || gridStyle.webkitMaskImage,
      gridOpacity: parseFloat(gridStyle.opacity),
      emptyCount: document.querySelectorAll(".cm-chapter-empty").length,
      trailingCount: document.querySelectorAll(".cm-chapter-trailing").length,
    };
  });

  expect(styles.contentMaxWidth).toBe("904px");
  expect(styles.fontSize).toBe(18);
  expect(styles.lineHeight).toBeCloseTo(27.9, 1);
  expect(styles.textIndent).toBe(36);
  expect(styles.paragraphPadding).toBeCloseTo(19.8, 1);
  expect(styles.emptyPadding).toBe(0);
  expect(styles.emptyIndent).toBe(36);
  expect(styles.emptyCount).toBe(1);
  expect(styles.trailingCount).toBe(1);
  expect(styles.titleSize).toBeCloseTo(24.3, 1);
  expect(styles.titleAlign).toBe("left");
  expect(styles.gridBackground).toContain("repeating-linear-gradient");
  expect(styles.gridMask).not.toBe("none");
  expect(styles.gridOpacity).toBeCloseTo(0.55, 2);

  await page.getByRole("button", { name: "排版设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "排版设置" });
  await expect(dialog).toBeVisible();

  await setRange(page, "字号", 24);
  await expect
    .poll(() =>
      page
        .locator(".cm-editor")
        .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--lore-editor-font-size")),
    )
    .toBe("24px");
  expect(
    await page
      .locator(".cm-line")
      .filter({ hasText: "第一段" })
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
  ).toBe(24);

  await dialog.getByRole("button", { name: "页面", exact: true }).click();
  await dialog.getByRole("button", { name: "居中" }).click();
  expect(
    await page.locator(".cm-chapter-title").evaluate((el) => getComputedStyle(el).textAlign),
  ).toBe("center");

  await dialog.getByRole("button", { name: "信纸", exact: true }).click();
  await dialog.getByLabel("信纸网格线").uncheck();
  await expect
    .poll(() =>
      page
        .locator(".cm-editor")
        .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--lore-editor-grid-opacity")),
    )
    .toBe("0");

  const stored = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
    TYPOGRAPHY_KEY,
  );
  expect(stored).toMatchObject({ fontSize: 24, titleAlign: "center", gridEnabled: false });

  // Typography is display-only: the chapter stays clean and no save is issued.
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await expect(page.locator(".lore-dot")).toHaveCount(0);
  expect((await mockState(page)).saved).toEqual([]);

  // The device preference and chapter are restored after a full reload.
  await page.reload();
  await expect(page.locator(".cm-chapter-title")).toHaveText(CHAPTER);
  await expect
    .poll(() =>
      page
        .locator(".cm-editor")
        .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--lore-editor-font-size")),
    )
    .toBe("24px");
  await page.getByRole("button", { name: "排版设置", exact: true }).click();
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "恢复默认" }).click();
  expect(
    await page
      .locator(".cm-editor")
      .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--lore-editor-font-size")),
  ).toBe("18px");

  await dialog.getByRole("button", { name: "关闭排版设置" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "排版设置", exact: true })).toBeFocused();
});

test("排版样张的字号独立于行高，无法识别的偏好保留并提示", async ({ page }) => {
  await page.addInitScript((key) => localStorage.setItem(key, "invalid"), TYPOGRAPHY_KEY);
  await openChapter(page);
  await page.getByRole("button", { name: "排版设置", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "排版设置" });
  await expect(panel.getByRole("status")).toContainText("已保留原件");
  const sample = panel.locator(".lore-type-sample p").first();
  const fontSize = await sample.evaluate((el) => getComputedStyle(el).fontSize);
  await setRange(page, "行高", 2.4);
  await expect(sample).toHaveCSS("font-size", fontSize);
  await setRange(page, "字号", 32);
  await expect(sample).not.toHaveCSS("font-size", fontSize);
  await expect(page.locator(".cm-chapter-body").first()).toHaveCSS("font-size", "32px");
  for (const section of ["正文", "页面", "信纸"]) {
    await panel.getByRole("button", { name: section, exact: true }).click();
    await expect
      .poll(() =>
        panel.locator(".lore-type-sample").evaluate((el) => el.scrollHeight - el.clientHeight),
      )
      .toBe(0);
  }
  await panel.getByRole("button", { name: "恢复默认" }).click();
  expect(await page.evaluate((key) => localStorage.getItem(key), TYPOGRAPHY_KEY)).toBe("invalid");
  expect((await mockState(page)).saved).toEqual([]);
});

test("桌面端切换普通文档时关闭排版浮层且不显示入口", async ({ page }) => {
  await openChapter(page);
  const trigger = page.getByRole("button", { name: "排版设置", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "排版设置" });
  await expect(dialog).toBeVisible();

  // Create an ordinary document; it gets its own tab and hides the Aa trigger.
  await chooseSidebarMenu(page, "新建", "新建文档");
  await fillPrompt(page, "新建文档", "文档名", "设定");
  await expect(page.locator(".lore-tab.active .lore-tab-title")).toHaveText("设定");
  await expect(trigger).toHaveCount(0);
  await expect(dialog).toHaveCount(0);

  // Switch back to the chapter tab, open the popover, then switch to the
  // document with the keyboard (no pointerdown outside the popover).
  await page.getByRole("tab", { name: CHAPTER, exact: true }).click();
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(dialog).toBeVisible();
  await page.getByRole("tab", { name: "设定", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".lore-tab.active .lore-tab-title")).toHaveText("设定");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toHaveCount(0);

  await page.getByRole("tab", { name: CHAPTER, exact: true }).click();
  await expect(trigger).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test("长路径错误横幅下仍可操作排版面板最后一项", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 655 });
  await openNote(page, false, "[旧笔记](" + "资料与文件夹/".repeat(25) + "旧笔记.md)\n\n");
  await page.getByRole("link", { name: "旧笔记" }).click({ modifiers: ["ControlOrMeta"] });
  await expect(page.getByRole("alert")).toContainText("旧笔记.md");
  await editorButton(page, chapter.title).click();
  await editorButton(page, "排版设置").click();
  const dialog = page.getByRole("dialog", { name: "排版设置" });
  await dialog.getByRole("button", { name: "页面" }).click();
  const last = dialog.getByRole("slider", { name: "底部留白" });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await last.click();
  await expect(last).toHaveValue("200");
  await expect(page.locator(".cm-content")).toHaveCSS("padding-bottom", "200px");
});

test("桌面端路径栏的排版设置支持 Escape 关闭并把焦点还给入口", async ({ page }) => {
  await openChapter(page);
  const trigger = page.getByRole("button", { name: "排版设置", exact: true });
  await trigger.click();
  await expect(page.getByRole("dialog", { name: "排版设置" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "排版设置" })).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test.describe("移动端排版", () => {
  test.use({
    viewport: { width: 360, height: 740 },
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test("返回书页面再进入章节，字号仍同步到实际正文", async ({ page }) => {
    await openChapter(page, true);
    const line = page.locator(".cm-line").filter({ hasText: "第一段" });
    await expect(line).toHaveCSS("font-size", "18px");
    for (const size of [20, 24]) {
      await page.getByRole("button", { name: "排版设置", exact: true }).click();
      await setRange(page, "字号", size);
      await expect(row(page, "字号").locator("input")).toHaveValue(String(size));
      expect(
        await page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
          TYPOGRAPHY_KEY,
        ),
      ).toMatchObject({ fontSize: size });
      await expect(line).toHaveCSS("font-size", `${size}px`);
      await page.getByRole("button", { name: "关闭排版设置" }).click();
      await mockEmit(page, "backButton");
      await expect(page.locator(".cm-editor")).toHaveCount(0);
      await page.getByRole("button", { name: "打开正文" }).click();
      await expect(line).toHaveCSS("font-size", `${size}px`);
    }
    expect((await mockState(page)).saved).toEqual([]);
  });

  test("阅读模式保留空段，排版设置通过底部 sheet 生效", async ({ page }) => {
    await openChapter(page, true);
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
    const reading = page.getByLabel("阅读模式");
    await expect(reading).toContainText("第一段。");
    await expect(reading).toContainText("空段后的段落。");
    await expect(reading.locator(".cm-chapter-empty")).toHaveCount(1);
    const readingStyle = await reading.evaluate((el) => {
      const style = getComputedStyle(el);
      const paragraph = getComputedStyle(
        el.querySelector(".cm-chapter-body") as HTMLElement,
        "::before",
      );
      return {
        fontSize: parseFloat(style.fontSize),
        textIndent: parseFloat(
          getComputedStyle(el.querySelector(".cm-chapter-body") as HTMLElement).textIndent,
        ),
        lineHeight: parseFloat(style.lineHeight),
        gridBackground: paragraph.backgroundImage,
      };
    });
    expect(readingStyle.fontSize).toBe(18);
    expect(readingStyle.textIndent).toBe(36);
    expect(readingStyle.lineHeight).toBeCloseTo(27.9, 1);
    expect(readingStyle.gridBackground).toContain("repeating-linear-gradient");

    await page.getByRole("button", { name: "排版设置", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "排版设置" });
    await expect(sheet).toBeVisible();
    const touchHeights = await sheet.evaluate((el) => ({
      close: el.querySelector<HTMLElement>('[aria-label="关闭排版设置"]')?.getBoundingClientRect()
        .height,
      range: el.querySelector<HTMLElement>('input[type="range"]')?.getBoundingClientRect().height,
    }));
    expect(touchHeights.close).toBeGreaterThanOrEqual(44);
    expect(touchHeights.range).toBeGreaterThanOrEqual(44);
    await setRange(page, "字号", 22);
    expect(await reading.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(22);

    await sheet.getByRole("button", { name: "关闭排版设置" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole("button", { name: "排版设置", exact: true })).toBeFocused();
  });

  test("阅读模式修改排版后回到写作视图不跳回顶部", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第5章 长夜");
    await page.locator(".cm-scroller").evaluate((el) => {
      el.scrollTop = 1800;
    });
    await expect
      .poll(async () => await page.locator(".cm-scroller").evaluate((el) => el.scrollTop))
      .toBeGreaterThan(1200);

    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
    await page.getByRole("button", { name: "排版设置", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "排版设置" });
    await expect(sheet).toBeVisible();
    await setRange(page, "字号", 24);
    await sheet.getByRole("button", { name: "关闭排版设置" }).click();
    await page.getByRole("button", { name: "切换到编辑模式" }).click();
    await expect(page.locator(".cm-content")).toBeVisible();
    await expect
      .poll(async () => await page.locator(".cm-scroller").evaluate((el) => el.scrollTop))
      .toBeGreaterThan(1200);
  });

  test("Android 返回先关闭排版 sheet，留在章节页", async ({ page }) => {
    await openChapter(page, true);
    await page.getByRole("button", { name: "排版设置", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "排版设置" });
    await expect(sheet).toBeVisible();
    await mockEmit(page, "backButton");
    await expect(sheet).toHaveCount(0);
    await expect(page.locator(".cm-chapter-title")).toHaveText(CHAPTER);
    expect((await mockState(page)).appExited).toBe(0);
  });
});
