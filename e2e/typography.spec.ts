import { expect, test, type Page } from "@playwright/test";

import { installTauriMock, type MockChapter, type MockVaultTree } from "./fixtures/tauri-mock";
import {
  DOCUMENT_END_KEY,
  chooseMockVault,
  chooseSidebarMenu,
  mockEmit,
  mockState,
} from "./helpers";

const BOOK = "排版测试";
const CHAPTER = "第1章 测试";
const CHAPTER_PATH = `${BOOK}/正文/${CHAPTER}.md`;
const TYPOGRAPHY_KEY = "lore.editor.typography.v1";

const CHAPTER_FILE: MockChapter = {
  content: [
    `# ${CHAPTER}`,
    "第一段。夜色压在山脊上，风从旧城墙的缺口里穿过来。",
    "第二段。他把灯芯拨亮了一些。",
    "",
    "空段后的段落。",
    "最后一段。",
    "",
  ].join("\n"),
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
};

const VAULT_TREE: MockVaultTree = {
  books: [
    {
      name: BOOK,
      relPath: BOOK,
      chapters: [
        {
          title: CHAPTER,
          relPath: CHAPTER_PATH,
          fileName: `${CHAPTER}.md`,
        },
      ],
      volumes: [],
    },
  ],
};

async function openChapter(page: Page, mobile = false): Promise<void> {
  await installTauriMock(page, {
    vaultTree: VAULT_TREE,
    chapters: { [CHAPTER_PATH]: CHAPTER_FILE },
  });
  await chooseMockVault(page, BOOK);
  if (mobile) {
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
  } else {
    await page.getByRole("button", { name: CHAPTER, exact: true }).click();
  }
  await expect(page.locator(".cm-chapter-title")).toHaveText(CHAPTER);
}

function row(page: Page, label: string) {
  return page
    .locator(".lore-typography-row")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${label}$`) }) });
}

async function fillPrompt(
  page: Page,
  dialogName: string,
  label: string,
  value: string,
): Promise<void> {
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(label).fill(value);
  await dialog.getByRole("button", { name: /新建|导入|保存|修改/ }).click();
}

async function setRange(page: Page, label: string, value: number): Promise<void> {
  await row(page, label)
    .locator('input[type="range"]')
    .evaluate((el, next) => {
      (el as HTMLInputElement).value = String(next);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
}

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

  await dialog.getByRole("button", { name: "居中" }).click();
  expect(
    await page.locator(".cm-chapter-title").evaluate((el) => getComputedStyle(el).textAlign),
  ).toBe("center");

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
  const topLine = async () =>
    page.evaluate(() => {
      const scroller = document.querySelector(".cm-scroller")?.getBoundingClientRect();
      if (!scroller) return "";
      const lines = Array.from(document.querySelectorAll<HTMLElement>(".cm-line"));
      const visible = lines.find((line) => line.getBoundingClientRect().bottom > scroller.top + 4);
      return visible?.textContent?.slice(0, 14) ?? "";
    });
  await expect.poll(topLine).not.toBe("");
  const before = await topLine();
  const editorNode = await page.evaluate(() => {
    const node = document.querySelector(".cm-editor");
    (window as unknown as { __editorNode: Element | null }).__editorNode = node;
    return node !== null;
  });
  expect(editorNode).toBe(true);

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
  const sameNode = await page.evaluate(
    () =>
      document.querySelector(".cm-editor") ===
      (window as unknown as { __editorNode: Element | null }).__editorNode,
  );
  expect(sameNode).toBe(true);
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
  const topLine = () =>
    page.evaluate(() => {
      const scroller = document.querySelector(".cm-scroller")?.getBoundingClientRect();
      if (!scroller) return "";
      const lines = Array.from(document.querySelectorAll<HTMLElement>(".cm-line"));
      const visible = lines.find((line) => line.getBoundingClientRect().bottom > scroller.top + 6);
      return visible?.textContent?.slice(0, 14) ?? "";
    });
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
    const runtime = (window as unknown as { __loreWorkbench: { runtime: any } }).__loreWorkbench
      .runtime;
    const editor = document.querySelector<HTMLElement>(".cm-editor");
    if (!editor) return null;
    const vars: Record<string, string> = {};
    for (let index = 0; index < editor.style.length; index += 1) {
      const key = editor.style.item(index);
      if (key.startsWith("--")) vars[key] = editor.style.getPropertyValue(key);
    }
    vars["--lore-editor-font-size"] = "28px";
    vars["--lore-editor-line-height-px"] = "43.4px";
    runtime.editorCore.applyTypography(vars);
    return {
      composing: runtime.editorCore.isComposing() as boolean,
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
      await page.getByRole("button", { name: "继续写作" }).click();
      await expect(line).toHaveCSS("font-size", `${size}px`);
    }
    expect((await mockState(page)).saved).toEqual([]);
  });

  test("阅读模式保留空段，排版设置通过底部 sheet 生效", async ({ page }) => {
    await openChapter(page, true);
    await page.getByRole("button", { name: "切换到阅读模式" }).click();
    const reading = page.getByLabel("阅读模式");
    await expect(reading).toContainText("第一段。");
    await expect(reading).toContainText("空段后的段落。");
    await expect(reading.locator(".lore-mobile-read-empty")).toHaveCount(1);
    const readingStyle = await reading.evaluate((el) => {
      const style = getComputedStyle(el);
      const paragraph = getComputedStyle(el.querySelector("p") as HTMLElement, "::before");
      return {
        fontSize: parseFloat(style.fontSize),
        textIndent: parseFloat(getComputedStyle(el.querySelector("p") as HTMLElement).textIndent),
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
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第5章 长夜");
    await page.locator(".cm-scroller").evaluate((el) => {
      el.scrollTop = 1800;
    });
    await expect
      .poll(async () => await page.locator(".cm-scroller").evaluate((el) => el.scrollTop))
      .toBeGreaterThan(1200);

    await page.getByRole("button", { name: "切换到阅读模式" }).click();
    await page.getByRole("button", { name: "排版设置", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "排版设置" });
    await expect(sheet).toBeVisible();
    await setRange(page, "字号", 24);
    await sheet.getByRole("button", { name: "关闭排版设置" }).click();
    await page.getByRole("button", { name: "切换到写作模式" }).click();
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
