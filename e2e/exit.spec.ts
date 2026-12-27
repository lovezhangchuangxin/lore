import { expect, test } from "@playwright/test";

import {
  CHAPTER_PATHS,
  FIRST_CHAPTER_CONTENT,
  FIRST_VERSION,
  SECOND_CHAPTER_CONTENT,
  installTauriMock,
} from "./fixtures/tauri-mock";
import { chooseMockVault, mockEmit, mockState, setConflictNext } from "./helpers";

test("关窗前先保存未落盘修改，重复关闭请求只执行一次", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await page.keyboard.type("关窗前");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");

  await mockEmit(page, "windowClose", 2);

  await expect.poll(async () => (await mockState(page)).windowDestroyed).toBe(1);
  const state = await mockState(page);
  expect(state.saved).toHaveLength(1);
  expect(state.saved[0]).toMatchObject({
    relPath: CHAPTER_PATHS.first,
    content: `${FIRST_CHAPTER_CONTENT}关窗前`,
    mode: { checked: FIRST_VERSION },
  });
  expect(state.appExited).toBe(0);
});

test("桌面退出事件先保存，重复触发只退出一次", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await page.keyboard.type("退出前");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");

  await mockEmit(page, "appQuit", 2);

  await expect.poll(async () => (await mockState(page)).appExited).toBe(1);
  const state = await mockState(page);
  expect(state.saved).toHaveLength(1);
  expect(state.saved[0]).toMatchObject({
    relPath: CHAPTER_PATHS.first,
    content: `${FIRST_CHAPTER_CONTENT}退出前`,
  });
  expect(state.windowDestroyed).toBe(0);
});

test("关窗时保存失败会留在应用并显示原因，处理后可以再关闭", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await page.keyboard.type("不能丢");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await setConflictNext(page);
  await mockEmit(page, "windowClose");

  await expect(page.locator(".lore-error-banner")).toContainText("未能写入");
  await expect(page.locator(".lore-error-banner")).toContainText("退出");
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败");
  await expect(page.locator(".cm-content")).toContainText("不能丢");
  let state = await mockState(page);
  expect(state.windowDestroyed).toBe(0);
  expect(state.saved).toHaveLength(1);

  // Resolve the conflict explicitly, then the next close succeeds.
  await page.getByRole("button", { name: "覆盖磁盘" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await mockEmit(page, "windowClose");
  await expect.poll(async () => (await mockState(page)).windowDestroyed).toBe(1);
  state = await mockState(page);
  expect(state.saved).toHaveLength(2);
  expect(state.saved[1]).toMatchObject({
    relPath: CHAPTER_PATHS.first,
    content: `${FIRST_CHAPTER_CONTENT}不能丢`,
    mode: { overwrite: FIRST_VERSION },
  });
  await expect(page.locator(".lore-error-banner")).toHaveCount(0);
});

test("编码转换确认阻止关窗，保留现有弹窗交互", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第2章 夜雨", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
  await page.keyboard.type("改");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await mockEmit(page, "windowClose");

  await expect(page.getByRole("heading", { name: "保存前转换文件格式？" })).toBeVisible();
  await expect(page.locator(".lore-error-banner")).toContainText("确认");
  await expect(page.locator(".lore-error-banner")).toContainText("退出");
  let state = await mockState(page);
  expect(state.windowDestroyed).toBe(0);
  expect(state.saved).toHaveLength(0);

  await page.getByRole("button", { name: "转换并保存" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await mockEmit(page, "windowClose");
  await expect.poll(async () => (await mockState(page)).windowDestroyed).toBe(1);
  state = await mockState(page);
  expect(state.saved).toHaveLength(1);
  expect(state.saved[0]).toMatchObject({
    relPath: CHAPTER_PATHS.second,
    content: `${SECOND_CHAPTER_CONTENT}改`,
  });
});
