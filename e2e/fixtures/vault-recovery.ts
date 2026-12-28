import { expect, type Locator, type Page } from "@playwright/test";

import { chooseSidebarMenu } from "../helpers";

export const reviewKey = "lore.write-review.vault-mock-1";

export async function openRecovery(page: Page, trigger = "书库恢复") {
  await page.getByRole("button", { name: trigger, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "书库恢复" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "关闭" })).toBeFocused();
  return dialog;
}

export async function submitNewDocument(page: Page, title: string, mobile = false) {
  if (mobile) {
    await expect(page.getByRole("tab", { name: "文件", selected: true })).toBeVisible();
    await page.getByRole("button", { name: "新建文档", exact: true }).click();
  } else await chooseSidebarMenu(page, "新建", "新建文档");
  const dialog = page.getByRole("dialog", { name: "新建文档" });
  await dialog.getByLabel("文档名").fill(title);
  await dialog.getByRole("button", { name: "新建", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

export async function reviewHint(page: Page) {
  return page.evaluate((key) => localStorage.getItem(key), reviewKey);
}

export async function expectFocusWithin(dialog: Locator) {
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
}
