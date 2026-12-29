import { expect, test, type Page } from "@playwright/test";

import { PANE_LAYOUT_STORAGE_KEY } from "../packages/ui/src/workbench/layout";
import { installTauriMock } from "./fixtures/tauri-mock";
import { chooseMockVault } from "./helpers";

async function widthOf(page: Page, selector: string): Promise<number> {
  const width = await page
    .locator(selector)
    .first()
    .evaluate((el) => el.getBoundingClientRect().width);
  return Math.round(width);
}

async function dragSeparator(page: Page, selector: string, deltaX: number): Promise<void> {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`separator ${selector} is not visible`);
  const startX = Math.round(box.x + box.width / 2);
  const startY = Math.round(box.y + box.height / 2);
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + deltaX, startY, { steps: 6 });
  await page.mouse.up();
}

async function storedLayout(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  }, PANE_LAYOUT_STORAGE_KEY);
}

async function openChapterWithPanel(page: Page): Promise<void> {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await page.getByRole("button", { name: "字数" }).click();
  await expect(page.locator(".lore-rightbar .lore-right-panel")).toBeVisible();
}

test.describe("桌面端三栏布局", () => {
  test("拖动两条分界线调整宽度，刷新后记住，双击和键盘可复位", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChapterWithPanel(page);

    expect(await widthOf(page, ".lore-sidebar")).toBe(276);
    expect(await widthOf(page, ".lore-right-panel")).toBe(320);

    await dragSeparator(page, ".lore-pane-separator--left", 80);
    expect(await widthOf(page, ".lore-sidebar")).toBe(356);
    expect((await storedLayout(page)).leftWidth).toBe(356);

    await dragSeparator(page, ".lore-pane-separator--right", -60);
    expect(await widthOf(page, ".lore-right-panel")).toBe(380);
    expect((await storedLayout(page)).rightWidth).toBe(380);
    // Widths survive a full reload of the webview.
    await page.reload();
    await expect(page.locator(".lore-sidebar")).toBeVisible();
    await expect.poll(() => widthOf(page, ".lore-sidebar")).toBe(356);
    await page.getByRole("button", { name: "字数" }).click();
    await expect(page.locator(".lore-rightbar .lore-right-panel")).toBeVisible();
    expect(await widthOf(page, ".lore-right-panel")).toBe(380);

    await page.locator(".lore-pane-separator--left").dblclick();
    await expect.poll(() => widthOf(page, ".lore-sidebar")).toBe(276);
    const left = page.locator(".lore-pane-separator--left");
    await left.focus();
    await left.press("ArrowRight");
    await expect.poll(() => widthOf(page, ".lore-sidebar")).toBe(292);
    await left.press("ArrowLeft");
    await expect.poll(() => widthOf(page, ".lore-sidebar")).toBe(276);

    const right = page.locator(".lore-pane-separator--right");
    await right.focus();
    await right.press("ArrowLeft");
    await expect.poll(() => widthOf(page, ".lore-right-panel")).toBe(396);
    await right.press("Shift+ArrowRight");
    await expect.poll(() => widthOf(page, ".lore-right-panel")).toBe(332);
    expect((await storedLayout(page)).rightWidth).toBe(332);
    await right.dblclick();
    await expect.poll(() => widthOf(page, ".lore-right-panel")).toBe(320);
  });

  test("拖动受居中最小宽度约束，Escape 取消且不重挂载编辑器", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChapterWithPanel(page);
    const editor = await page.locator(".cm-editor").evaluateHandle((node) => node);

    // At 1440 with the inspector docked at 320 the sidebar grows to its own
    // maximum and the 480px editor floor still holds.
    await dragSeparator(page, ".lore-pane-separator--left", 600);
    expect(await widthOf(page, ".lore-sidebar")).toBe(420);
    expect(await widthOf(page, ".lore-right-panel")).toBe(320);
    expect(await widthOf(page, ".lore-main")).toBeGreaterThanOrEqual(480);

    // Dragging the inspector wider stops when the editor hits 480px.
    await dragSeparator(page, ".lore-pane-separator--right", -900);
    expect(await widthOf(page, ".lore-right-panel")).toBe(474);
    expect(await widthOf(page, ".lore-main")).toBe(480);

    // An in-progress drag cancelled with Escape restores the last committed width.
    const rightHandle = page.locator(".lore-pane-separator--right");
    const box = await rightHandle.boundingBox();
    if (!box) throw new Error("right separator not visible");
    const startX = Math.round(box.x + box.width / 2);
    const startY = Math.round(box.y + box.height / 2);
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 60, startY, { steps: 4 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await widthOf(page, ".lore-right-panel")).toBe(474);
    expect((await storedLayout(page)).rightWidth).toBe(474);
    await expect(page.locator("body")).not.toHaveClass(/lore-is-resizing/);

    expect(await editor.evaluate((node) => node === document.querySelector(".cm-editor"))).toBe(
      true,
    );
    await editor.dispose();

    await page.locator(".cm-content").click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
    await page.keyboard.type("拖动后继续写");
    await expect(page.locator(".cm-content")).toContainText("拖动后继续写");
  });

  test("书库动作菜单支持方向键、Esc 返还焦点", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installTauriMock(page);
    await chooseMockVault(page);
    const trigger = page.locator(".lore-sidebar-toolbar").getByRole("button", { name: "新建" });
    await trigger.focus();
    await trigger.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "新建" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "新建书" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: "新建文档", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Enter activation opens a prompt; the modal takes focus.
    await trigger.press("ArrowDown");
    await page.keyboard.press("Tab");
    await expect(menu).toHaveCount(0);
    // Tab from the open menu moves on from the trigger, not to the document start.
    await expect(
      page.locator(".lore-sidebar-toolbar").getByRole("button", { name: "导入" }),
    ).toBeFocused();

    // Enter activation opens a prompt; the modal takes focus.
    await trigger.focus();
    await trigger.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "新建书" })).toBeVisible();
  });

  test("关闭面板、收起与展开侧栏后焦点回到对应入口", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChapterWithPanel(page);

    await page.getByRole("button", { name: "关闭面板" }).click();
    await expect(page.locator(".lore-right-panel")).toHaveCount(0);
    await expect(page.locator(".lore-right-tab").filter({ hasText: "字数" })).toBeFocused();

    // Collapsing removes the focused button; focus moves to the topbar restore action.
    await page.getByRole("button", { name: "收起侧栏" }).click();
    await expect(page.locator(".lore-sidebar")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "展开侧栏" })).toBeFocused();
    await page.getByRole("button", { name: "展开侧栏" }).click();
    await expect(page.locator(".lore-sidebar")).toBeVisible();
    await expect(
      page.locator(".lore-sidebar-header").getByRole("button", { name: "收起侧栏" }),
    ).toBeFocused();

    // In the narrow overlay, Escape closes the panel and returns to its rail tab.
    await page.getByRole("button", { name: "字数" }).click();
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(page.locator(".lore-right-overlay")).toHaveCount(0);
    // Clicking the rail opens the overlay; clicking the rail again closes it
    // (the backdrop must not cover the rail).
    const railTab = page.locator(".lore-right-tab").filter({ hasText: "字数" });
    await railTab.click();
    await expect(page.locator(".lore-right-overlay")).toBeVisible();
    await railTab.click();
    await expect(page.locator(".lore-right-overlay")).toHaveCount(0);
    await expect(railTab).toBeFocused();
    await railTab.click();
    await expect(page.locator(".lore-right-overlay")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".lore-right-overlay")).toHaveCount(0);
    await expect(railTab).toBeFocused();
  });

  test("越界拖动回拉没有死区，拖一侧不覆盖另一侧被窗口压缩的宽度", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChapterWithPanel(page);

    // Continuous drag: past the 220px minimum, then 60px back must immediately
    // widen the sidebar again instead of waiting for the over-drag to unwind.
    const leftBox = await page.locator(".lore-pane-separator--left").boundingBox();
    if (!leftBox) throw new Error("left separator not visible");
    const x = Math.round(leftBox.x + leftBox.width / 2);
    const y = Math.round(leftBox.y + leftBox.height / 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 200, y);
    await expect.poll(() => widthOf(page, ".lore-sidebar")).toBe(220);
    await page.mouse.move(x - 140, y);
    await expect.poll(() => widthOf(page, ".lore-sidebar")).toBe(280);
    await page.mouse.up();
    expect((await storedLayout(page)).leftWidth).toBe(280);
    await page.locator(".lore-pane-separator--left").dblclick();
    await expect.poll(() => widthOf(page, ".lore-sidebar")).toBe(276);

    await dragSeparator(page, ".lore-pane-separator--right", -900);
    await expect.poll(() => widthOf(page, ".lore-right-panel")).toBe(480);

    // At 1200px the 480px saved inspector resolves to 378px, but that transient
    // clamp must not replace the saved preference when the sidebar is nudged.
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect.poll(() => widthOf(page, ".lore-right-panel")).toBe(378);
    const leftHandle = await page.locator(".lore-pane-separator--left").boundingBox();
    if (!leftHandle) throw new Error("left separator not visible");
    await page.mouse.click(
      Math.round(leftHandle.x + leftHandle.width / 2),
      Math.round(leftHandle.y + 80),
    );
    const afterClick = await storedLayout(page);
    expect(afterClick.rightWidth).toBe(480);
    expect(afterClick.leftWidth).toBe(276);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => widthOf(page, ".lore-right-panel")).toBe(480);
  });

  test("保存格式确认弹窗聚焦取消按钮，Tab 不逃出弹窗，Esc 后焦点回到编辑器", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.getByRole("button", { name: "第2章 夜雨", exact: true }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
    await page.locator(".cm-content").click();
    await page.keyboard.type("改");
    const dialog = page.getByRole("dialog", { name: "保存前转换文件格式？" });
    await expect(dialog).toBeVisible({ timeout: 5000 });
    await expect(dialog.getByRole("button", { name: "取消" })).toBeFocused();
    for (let index = 0; index < 5; index += 1) {
      await page.keyboard.press("Tab");
      const insideDialog = await page.evaluate(
        () => document.activeElement?.closest('[role="dialog"]') !== null,
      );
      expect(insideDialog).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".cm-content")).toBeFocused();
  });

  test("900px 最小窗口下侧栏仍给编辑区保留 480px", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 600 });
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
    await dragSeparator(page, ".lore-pane-separator--left", 500);
    await expect.poll(() => widthOf(page, ".lore-sidebar")).toBe(361);
    await expect.poll(() => widthOf(page, ".lore-main")).toBe(480);
    await page.getByRole("button", { name: "字数" }).click();
    await expect(page.locator(".lore-right-overlay")).toBeVisible();
    await expect.poll(() => widthOf(page, ".lore-main")).toBe(480);
  });

  test("侧栏可收起；窄窗口右栏折成工具轨并可用浮层展开", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChapterWithPanel(page);

    await page.getByRole("button", { name: "收起侧栏" }).click();
    await expect(page.locator(".lore-sidebar")).toHaveCount(0);
    await expect(page.locator(".lore-pane-separator--left")).toHaveCount(0);
    expect((await storedLayout(page)).leftCollapsed).toBe(true);

    await page.getByRole("button", { name: "展开侧栏" }).click();
    await expect(page.locator(".lore-sidebar")).toBeVisible();
    await expect.poll(() => widthOf(page, ".lore-sidebar")).toBe(276);

    // Below the 1180px dock breakpoint the panel folds back to the rail.
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(page.locator(".lore-rightbar .lore-right-panel")).toHaveCount(0);
    await expect(page.locator(".lore-pane-separator--right")).toHaveCount(0);
    await expect(page.locator(".lore-right-toolbar")).toBeVisible();
    const mainBefore = await widthOf(page, ".lore-main");

    await page.getByRole("button", { name: "字数" }).click();
    const overlay = page.locator(".lore-right-overlay");
    await expect(overlay).toBeVisible();
    await expect(overlay.getByRole("region", { name: "字数" })).toBeVisible();
    expect(await widthOf(page, ".lore-main")).toBe(mainBefore);

    // Escape closes the temporary overlay without touching the saved width.
    await page.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0);
    expect((await storedLayout(page)).rightWidth).toBe(320);

    await page.getByRole("button", { name: "字数" }).click();
    await expect(overlay).toBeVisible();
    // Widening the window docks the open panel again without losing it.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator(".lore-rightbar .lore-right-panel")).toBeVisible();
    await expect(overlay).toHaveCount(0);
  });

  test("滑到边即停：外壳与目录树、正文、标签条、面板都不参与过度滚动，标签条无滚动条", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChapterWithPanel(page);

    // A gesture over a toolbar or the end of a surface must never rubber-band the
    // shell or the surface itself. A misspelt token would silently fall back to
    // the default `auto`.
    const edges = await page.evaluate(() =>
      Object.fromEntries(
        (
          [
            ["shell", "html"],
            ["body", "body"],
            ["tree", ".lore-sidebar-scroll"],
            ["editor", ".cm-scroller"],
            ["tabs", ".lore-tabs"],
            ["panel", ".lore-right-panel-body"],
          ] as const
        ).map(([name, selector]) => {
          const style = getComputedStyle(document.querySelector(selector)!);
          return [name, [style.overscrollBehaviorX, style.overscrollBehaviorY]];
        }),
      ),
    );
    expect(edges).toEqual({
      shell: ["none", "none"],
      body: ["none", "none"],
      tree: ["none", "none"],
      editor: ["none", "none"],
      tabs: ["none", "none"],
      panel: ["none", "none"],
    });
    // The tab strip still scrolls sideways, just without a visible scrollbar. The
    // ::-webkit-scrollbar fallback is what older WebViews go by, so it is asserted
    // through the pseudo element's computed display rather than the standard property.
    const tabsScroll = await page.locator(".lore-tabs").evaluate((el) => ({
      overflowX: getComputedStyle(el).overflowX,
      scrollbarWidth: getComputedStyle(el).scrollbarWidth,
      webkitScrollbar: getComputedStyle(el, "::-webkit-scrollbar").display,
    }));
    expect(tabsScroll).toEqual({
      overflowX: "auto",
      scrollbarWidth: "none",
      webkitScrollbar: "none",
    });
  });
});
