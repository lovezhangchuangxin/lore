import { expect, test, type Locator, type Page } from "@playwright/test";

import { installTauriMock } from "./fixtures/tauri-mock";
import { chooseMockVault, DOCUMENT_END_KEY, listedMods, mobileBooks } from "./helpers";

const PREVIEW_MOD = "@loreapp/mod-preview";
const EDITOR = ".lore-editor-area .cm-scroller";
const PHONE = ".lp-reader .cm-scroller";

async function openPreview(page: Page) {
  await page.getByRole("button", { name: "预览", exact: true }).click();
  const panel = page.getByRole("region", { name: "预览" });
  await expect(panel).toBeVisible();
  return panel;
}

/** The first text at or below the top edge of a scroller; empty paragraphs do not count. */
function passageAtTop(page: Page, scroller: string): Promise<string | null> {
  return page.locator(scroller).evaluate((element) => {
    const edge = element.getBoundingClientRect().top + 2;
    const lines = Array.from(element.querySelectorAll(".cm-line"));
    const covering = lines.find((line) => {
      const rect = line.getBoundingClientRect();
      return rect.top <= edge && rect.bottom > edge;
    });
    let line: Element | null =
      covering ?? lines.find((item) => item.getBoundingClientRect().top >= edge) ?? null;
    for (; line; line = line.nextElementSibling as HTMLElement | null) {
      const text = line.textContent?.trim();
      if (text) return text;
    }
    return null;
  });
}

/** How large the phone is laid out: the screen's width and the fraction of its own size. */
function phoneSize(panel: Locator) {
  return panel.locator(".lp-screen").evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    scale: Number.parseFloat(getComputedStyle(element).getPropertyValue("--lore-reader-scale")),
  }));
}

async function scrollEditor(page: Page, ratio: number): Promise<void> {
  await page.locator(EDITOR).evaluate((element, at) => {
    element.scrollTop = (element.scrollHeight - element.clientHeight) * at;
  }, ratio);
}

/** CodeMirror redraws its viewport a frame after a scroll: wait for a paragraph to show. */
async function expectEditorSettled(page: Page): Promise<string> {
  await expect.poll(() => passageAtTop(page, EDITOR)).not.toBeNull();
  return (await passageAtTop(page, EDITOR))!;
}

/** The phone shows the paragraph the editor shows at its top. */
async function expectPhoneFollows(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const editor = await passageAtTop(page, EDITOR);
      return editor !== null && (await passageAtTop(page, PHONE)) === editor;
    })
    .toBe(true);
}

test.describe("手机预览", () => {
  test("按手机宽度只读镜像当前章节，并跟着编辑器滚动", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();

    // Scrolled first: the panel opens on what the editor is showing, not on the top.
    await scrollEditor(page, 0.5);
    await expectEditorSettled(page);
    const panel = await openPreview(page);
    const mirror = panel.locator(".lp-reader .cm-editor");

    // The same reading presentation a phone gets, read-only, at the phone's own width.
    await expect(mirror).toHaveAttribute("data-lore-presentation", "reading");
    await expect(mirror).toHaveAttribute("data-lore-reader", "");
    await expect(panel.locator(".lp-reader .cm-content")).toHaveAttribute(
      "contenteditable",
      "false",
    );
    // Fitted to the panel: laid out at a fraction of the phone's own size, not
    // shrunk with a transform, so the mirror's measurements stay real.
    const { width, scale } = await phoneSize(panel);
    expect(scale).toBeGreaterThan(0);
    expect(scale).toBeLessThanOrEqual(1);
    expect(width).toBeCloseTo(393 * scale, 0);
    await expect(panel.locator(".lp-phone")).toHaveCSS("transform", "none");
    await expectPhoneFollows(page);

    // The whole phone fits the panel.
    const fitted = await panel
      .locator(".lp-phone")
      .evaluate((el) => el.getBoundingClientRect().width);
    const room = await panel.locator(".lp-room").evaluate((el) => el.clientWidth);
    expect(fitted).toBeGreaterThan(0);
    expect(fitted).toBeLessThanOrEqual(room + 1);

    // Scrolling the editor takes the phone to the same paragraph, wherever it lands.
    for (const ratio of [0.05, 0.8, 0.3]) {
      await scrollEditor(page, ratio);
      await expectEditorSettled(page);
      await expectPhoneFollows(page);
    }
    // So does the wheel, which is how a reader scrolls.
    await page.locator(EDITOR).hover();
    await page.mouse.wheel(0, -1200);
    await expectEditorSettled(page);
    await expectPhoneFollows(page);

    // Moving the caret to the end scrolls the editor, and the phone follows as
    // far as it can: the phone wraps more, so it runs out of text first and
    // shows its last screen, which holds the paragraph at the editor's top.
    await page.locator(".lore-editor-area .cm-content").click();
    await page.keyboard.press(DOCUMENT_END_KEY);
    await expect(panel.locator(".lp-reader .cm-content")).toContainText("第80段");
    await expectEditorSettled(page);
    await expect
      .poll(() =>
        page
          .locator(PHONE)
          .evaluate(
            (element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
          ),
      )
      .toBe(true);
    await expect(panel.locator(".lp-reader .cm-content")).toContainText(
      (await passageAtTop(page, EDITOR))!,
    );

    // Typing in the writing view reaches the phone.
    await page.keyboard.type("新内容");
    await expect(panel.locator(".lp-reader .cm-content")).toContainText("新内容");

    // Another phone, another shape. Away from the end, where the phone can
    // line up: a wider phone rewraps the text; the place stays.
    await scrollEditor(page, 0.3);
    await expectEditorSettled(page);
    await expectPhoneFollows(page);
    const device = panel.getByRole("group", { name: "机型" });
    await device.getByRole("button", { name: "Pixel 8" }).click();
    await expect(device.getByRole("button", { name: "Pixel 8" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const pixel = await phoneSize(panel);
    expect(pixel.width).toBeCloseTo(412 * pixel.scale, 0);
    await panel.getByRole("group", { name: "外形" }).getByRole("button", { name: "刘海" }).click();
    await expect(panel.locator(".lp-cutout--notch")).toBeVisible();
    await expectPhoneFollows(page);

    // Closing the panel takes the mirror with it.
    await panel.getByRole("button", { name: "关闭面板" }).click();
    await expect(page.locator(".lp-reader .cm-editor")).toHaveCount(0);
    await expect(page.locator(".lore-editor-area .cm-content")).toContainText("新内容");
  });

  test("切标签后手机跟着到新章节的位置，回来还在原处", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
    const panel = await openPreview(page);
    await scrollEditor(page, 0.6);
    await expectEditorSettled(page);
    await expectPhoneFollows(page);

    await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
    await expect(panel.locator(".lp-reader .cm-chapter-title")).toHaveText("第1章 初入");
    await expect(panel.locator(".lp-reader .cm-content")).toContainText("正文第一行");

    await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
    await expect(panel.locator(".lp-reader .cm-chapter-title")).toHaveText("第5章 长夜");
    await expectEditorSettled(page);
    await expectPhoneFollows(page);
  });

  test("面板够宽时换机型，缩放比例不变也重新对齐", async ({ page }) => {
    // A wide, tall panel: both phones fit as they are, so the scale stays 1
    // across the switch and only the mirror's width changes.
    await page.setViewportSize({ width: 1280, height: 1400 });
    await page.addInitScript(() => {
      localStorage.setItem(
        "lore.layout.panes.v1",
        JSON.stringify({ leftWidth: 276, rightWidth: 480, leftCollapsed: false }),
      );
    });
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
    const panel = await openPreview(page);
    await scrollEditor(page, 0.3);
    await expectEditorSettled(page);
    await expectPhoneFollows(page);
    expect((await phoneSize(panel)).scale).toBe(1);

    await panel
      .getByRole("group", { name: "机型" })
      .getByRole("button", { name: "iPhone SE" })
      .click();
    const se = await phoneSize(panel);
    expect(se.scale).toBe(1);
    expect(se.width).toBeCloseTo(375, 0);
    // Rewrapped at another width, the paragraph in view is still the editor's.
    await expectPhoneFollows(page);
  });

  test("滚动手机屏幕，编辑器跟着到同一段，两边不来回跳", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
    const panel = await openPreview(page);
    await scrollEditor(page, 0.2);
    await expectEditorSettled(page);
    await expectPhoneFollows(page);
    const before = (await passageAtTop(page, EDITOR))!;

    // The wheel over the phone scrolls it, a few frames later, and the editor follows.
    await page.locator(PHONE).hover();
    await page.mouse.wheel(0, 600);
    await expect.poll(() => passageAtTop(page, PHONE)).not.toBe(before);
    await expectEditorSettled(page);
    await expectPhoneFollows(page);
    expect(await passageAtTop(page, EDITOR)).not.toBe(before);

    // Settled: neither side keeps moving the other.
    const top = () => page.locator(EDITOR).evaluate((element) => element.scrollTop);
    const settled = await top();
    await page.waitForTimeout(300);
    expect(await top()).toBe(settled);
    await expectPhoneFollows(page);

    // The other direction still holds right after.
    await page.locator(EDITOR).hover();
    await page.mouse.wheel(0, -400);
    await expectEditorSettled(page);
    await expectPhoneFollows(page);
    await panel.getByRole("button", { name: "关闭面板" }).click();
  });

  test("没有打开文档时给出提示", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    const panel = await openPreview(page);
    await expect(panel.locator(".lp-placeholder")).toContainText("打开章节或文档后");

    await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
    await expect(panel.locator(".lp-placeholder")).toHaveCount(0);
    await expect(panel.locator(".lp-reader .cm-content")).toContainText("正文第一行");
  });
});

test.describe("手机上不加载手机预览", () => {
  test.use({
    userAgent: "Android 14",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 360, height: 740 },
  });

  test("清单声明只在桌面平台，Android 上既不加载也不出现在辅助面板", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    expect(await listedMods(page)).not.toContainEqual([PREVIEW_MOD, "active"]);

    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
    await page.getByRole("button", { name: "辅助面板" }).click();
    const sheet = page.getByRole("dialog", { name: "辅助面板" });
    await expect(sheet).toContainText("字数");
    await expect(sheet).not.toContainText("预览");
  });
});
