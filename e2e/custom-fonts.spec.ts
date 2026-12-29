import { expect, test, type Page } from "@playwright/test";
import { failNextCommand, mobileBooks, mockState, queueDialogPaths } from "./helpers";
import { CHAPTER, openChapter } from "./fixtures/typography";

const FONTS_KEY = "lore.editor.fonts.v1";
const TYPOGRAPHY_KEY = "lore.editor.typography.v1";
/** The picker answer the mock turns into a real, tiny font; the list shows it without the extension. */
const BRAND_FILE = "LXGWWenKai-Brand.woff2";
const BRAND = "LXGWWenKai-Brand";
const CUSTOM_STACK = /^"LoreUser-font-1", "LXGW WenKai"/;

async function editorFont(page: Page): Promise<string> {
  return page
    .locator(".cm-editor")
    .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--lore-editor-font"));
}

function stored(page: Page, key: string): Promise<unknown> {
  return page.evaluate((name) => JSON.parse(localStorage.getItem(name) ?? "null"), key);
}

async function openTypography(page: Page) {
  await page.getByRole("button", { name: "排版设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "排版设置" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function importSwitchRestartAndRemove(page: Page, mobile: boolean): Promise<void> {
  await openChapter(page, mobile);
  const dialog = await openTypography(page);
  const fonts = dialog.getByRole("group", { name: "字体" });
  const wenkai = fonts.getByRole("button", { name: "霞鹜文楷" });
  await expect(wenkai).toHaveAttribute("aria-pressed", "true");
  const before = await editorFont(page);

  await queueDialogPaths(page, [`/fonts/${BRAND_FILE}`]);
  await fonts.getByRole("button", { name: "添加字体" }).click();
  const tile = fonts.getByRole("button", { name: BRAND, exact: true });
  await expect(tile).toBeVisible();
  await expect(tile).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(() => stored(page, FONTS_KEY))
    .toEqual([{ id: "font-1", fileName: BRAND_FILE }]);
  expect((await mockState(page)).fonts).toEqual({
    "font-1": expect.objectContaining({ fileName: BRAND_FILE }),
  });
  // Choosing it is what loads it.
  expect(await editorFont(page)).toBe(before);
  // The 22px rule is for the glyph preview only; in a phone-width grid the
  // add label must stay on one line.
  const addLabel = fonts.getByRole("button", { name: "添加字体" }).locator("span");
  expect(
    await addLabel.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    }),
  ).toBe(1);

  await tile.click();
  await expect(tile).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => editorFont(page)).toMatch(CUSTOM_STACK);
  expect(await page.evaluate(() => document.fonts.check('16px "LoreUser-font-1"'))).toBe(true);
  await expect
    .poll(() => stored(page, TYPOGRAPHY_KEY))
    .toMatchObject({ fontFamily: { kind: "custom", id: "font-1" } });
  await expect(dialog.getByRole("status")).toHaveCount(0);

  // A restart brings back the selection, reads the stored copy and registers
  // it again. The desktop shell restores the open chapter; the mobile shell
  // starts on the shelf.
  await page.reload();
  if (mobile) {
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
  }
  await expect(page.locator(".cm-chapter-title")).toHaveText(CHAPTER);
  await expect.poll(() => editorFont(page)).toMatch(CUSTOM_STACK);
  const again = await openTypography(page);
  const fontsAgain = again.getByRole("group", { name: "字体" });
  await expect(fontsAgain.getByRole("button", { name: BRAND, exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Removing it asks first; then the copy and the selection both go away.
  await fontsAgain.getByRole("button", { name: `移除字体 ${BRAND}` }).click();
  const confirm = page.getByRole("dialog", { name: "移除字体" });
  await expect(confirm).toContainText(`从这台设备移除「${BRAND}」`);
  if (!mobile) {
    // The confirmation renders inside the typography popover, which sits in
    // `main.lore-main` (a size container); its scrim must still cover the
    // whole window.
    const scrim = await page.locator(".lore-modal-backdrop").boundingBox();
    const viewport = page.viewportSize()!;
    expect(scrim?.x).toBeCloseTo(0);
    expect(scrim?.y).toBeCloseTo(0);
    expect(scrim?.width).toBeCloseTo(viewport.width);
    expect(scrim?.height).toBeCloseTo(viewport.height);
  }
  expect((await mockState(page)).fonts).toHaveProperty("font-1");
  await confirm.getByRole("button", { name: "移除", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(fontsAgain.getByRole("button", { name: BRAND, exact: true })).toHaveCount(0);
  expect((await mockState(page)).fonts).toEqual({});
  await expect.poll(() => stored(page, FONTS_KEY)).toEqual([]);
  await expect(fontsAgain.getByRole("button", { name: "霞鹜文楷" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(again.getByRole("status")).toContainText(`已移除字体「${BRAND}」。`);
  await expect.poll(() => editorFont(page)).not.toMatch(CUSTOM_STACK);
}

test("桌面端导入字体后可切换，重启后仍生效，移除后回到默认字体", async ({ page }) => {
  await importSwitchRestartAndRemove(page, false);
});

test.describe("移动端自定义字体", () => {
  test.use({
    viewport: { width: 360, height: 740 },
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test("导入字体后可切换，重启后仍生效，移除后回到默认字体", async ({ page }) => {
    await importSwitchRestartAndRemove(page, true);
  });
});

test("选了不是字体的文件时说明原因，并保持原来的字体", async ({ page }) => {
  await openChapter(page);
  const dialog = await openTypography(page);
  const fonts = dialog.getByRole("group", { name: "字体" });
  await fonts.getByRole("button", { name: "宋体" }).click();

  await failNextCommand(page, "import_font", "unsupported-format");
  await queueDialogPaths(page, ["/fonts/photo.png"]);
  await fonts.getByRole("button", { name: "添加字体" }).click();
  await expect(dialog.getByRole("status")).toHaveText("forced failure");
  await expect(fonts.getByRole("button", { name: "宋体" })).toHaveAttribute("aria-pressed", "true");
  expect((await mockState(page)).fonts).toEqual({});
  expect(await stored(page, FONTS_KEY)).toBeNull();
  await expect(fonts.getByRole("button", { name: "添加字体" })).toBeEnabled();
});

test("取消选择文件时不添加任何字体", async ({ page }) => {
  await openChapter(page);
  const dialog = await openTypography(page);
  const fonts = dialog.getByRole("group", { name: "字体" });
  await queueDialogPaths(page, [null]);
  await fonts.getByRole("button", { name: "添加字体" }).click();
  await expect(fonts.getByRole("button")).toHaveCount(5);
  expect((await mockState(page)).calls).not.toContain("import_font");
  await expect(dialog.getByRole("status")).toHaveCount(0);
});
