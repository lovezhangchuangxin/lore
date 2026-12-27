import { expect, test } from "@playwright/test";

import {
  CHAPTER_PATHS,
  FIRST_CHAPTER_CONTENT,
  FIRST_VERSION,
  FIRST_VAULT,
  SECOND_VAULT,
  installTauriMock,
} from "./fixtures/tauri-mock";
import {
  calledCommands,
  chooseMockVault,
  externalEdit,
  mockState,
  setChapterDeleted,
  setConflictNext,
  setNextVault,
  setOpenDelays,
  tab,
} from "./helpers";

test("保存冲突时可以覆盖磁盘或加载磁盘版本", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");

  // The file changed on disk after it was opened: autosave is refused and the
  // local text is kept.
  await setConflictNext(page);
  await page.keyboard.type("本地修改");
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败");
  await expect(page.locator(".lore-status-save-error")).toContainText("外部修改");
  await expect(page.locator(".cm-content")).toContainText("本地修改");

  // When the file itself is gone (deleted outside the app), "Load from disk"
  // fails with a message; the local text and the conflict stay.
  await setChapterDeleted(page, CHAPTER_PATHS.first);
  await page.getByRole("button", { name: "加载磁盘版本" }).click();
  await expect(page.locator(".lore-error-banner")).toContainText("加载磁盘版本失败");
  await expect(page.locator(".cm-content")).toContainText("本地修改");
  await page.locator(".lore-error-banner .lore-link-button").click();
  await setChapterDeleted(page, CHAPTER_PATHS.first, false);

  // "Load from disk" discards the local edit.
  await page.getByRole("button", { name: "加载磁盘版本" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await expect(page.locator(".cm-content")).not.toContainText("本地修改");
  await expect(page.locator(".lore-status-save-error")).toHaveCount(0);

  // Approval retains the version originally accepted by the editor.
  await setConflictNext(page);
  await page.keyboard.type("再次修改");
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败");
  await page.getByRole("button", { name: "覆盖磁盘" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await expect(page.locator(".cm-content")).toContainText("再次修改");

  const state = await mockState(page);
  expect(state.saved.map((entry) => [entry.content, entry.mode])).toEqual([
    [`${FIRST_CHAPTER_CONTENT}本地修改`, { checked: FIRST_VERSION }],
    [`${FIRST_CHAPTER_CONTENT}再次修改`, { checked: FIRST_VERSION }],
    [`${FIRST_CHAPTER_CONTENT}再次修改`, { overwrite: FIRST_VERSION }],
  ]);
});

test("加载磁盘版本还没返回时覆盖磁盘成功，迟到的读取不会回滚编辑器", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await setConflictNext(page);
  await page.keyboard.type("本地修改");
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败");

  // "Load from disk" answers late, with the file as it was when it was asked.
  await setOpenDelays(page, { [CHAPTER_PATHS.first]: 1500 });
  await page.getByRole("button", { name: "加载磁盘版本" }).click();
  await expect
    .poll(async () => (await calledCommands(page)).filter((cmd) => cmd === "open_file").length)
    .toBe(2);
  // "Keep mine" succeeds while that read is still out.
  await page.getByRole("button", { name: "覆盖磁盘" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");

  // The stale read has answered: it must not put the old text back, show the old
  // text as saved, or report a failed load.
  await expect.poll(async () => (await mockState(page)).opened).toBe(2);
  await expect(page.locator(".cm-content")).toContainText("本地修改");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await expect(page.locator(".lore-error-banner")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "加载磁盘版本" })).toHaveCount(0);

  // The next autosave continues from the file the overwrite wrote.
  await setOpenDelays(page, {});
  await page.locator(".cm-content").click();
  await page.keyboard.type("再写");
  await expect.poll(async () => (await mockState(page)).saved.length).toBe(3);
  const last = (await mockState(page)).saved[2];
  expect(last).toMatchObject({ mode: { checked: { mtimeMs: 1002 } } });
  expect(last?.content).toContain("再写");
});

test("重新打开应用后恢复上次的标签", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await page.getByRole("button", { name: "第2章 夜雨", exact: true }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(2);

  await page.reload();

  await expect(page.locator(".lore-tab")).toHaveCount(2);
  await expect(page.locator(".lore-tab.active")).toContainText("第2章 夜雨");
  await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
});

test("切换书库后同路径的章节是新书库的文件，切回后恢复原来的标签", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(2);

  // The other vault has the same book layout, so the same relative path is a
  // different file there.
  await setNextVault(page, SECOND_VAULT);
  await page.getByRole("button", { name: "切换书库" }).click();
  await expect(page.locator(".lore-vault")).toHaveAttribute("title", SECOND_VAULT);
  await expect(page.locator(".lore-vault-name")).toHaveText("vault-copy");
  await expect(page.locator(".lore-tab")).toHaveCount(0);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  // What is on screen and what gets saved is the file the kernel just read,
  // not editor state left over from the first vault.
  await expect(page.locator(".cm-content")).toContainText("另一个书库的同一章");
  await page.keyboard.type("新");
  await expect.poll(async () => (await mockState(page)).saved.length).toBe(1);
  expect((await mockState(page)).saved[0]).toMatchObject({
    vaultPath: SECOND_VAULT,
    relPath: CHAPTER_PATHS.first,
    content: "# 第1章 初入\n\n**重要** 段落。\n\n另一个书库的同一章。新",
  });

  // Back in the first vault: its session survived the switch, and the same
  // path shows that vault's own text again.
  await setNextVault(page, FIRST_VAULT);
  await page.getByRole("button", { name: "切换书库" }).click();
  await expect(page.locator(".lore-vault")).toHaveAttribute("title", FIRST_VAULT);
  await expect(page.locator(".lore-vault-name")).toHaveText("vault");
  await expect(page.locator(".lore-tab")).toHaveCount(2);
  await expect(page.locator(".lore-tab.active")).toContainText("第5章 长夜");
  await tab(page, "第1章 初入").click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await expect(page.locator(".cm-content")).toContainText("正文第一行。");
  await expect(page.locator(".cm-content")).not.toContainText("另一个书库的同一章");
});

test("连续点开几个章节时每个都打开成标签，最后点的是当前标签", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  // The first and third files answer late, so the fifth chapter is on screen
  // while they are still loading.
  await setOpenDelays(page, {
    [CHAPTER_PATHS.first]: 800,
    [CHAPTER_PATHS.third]: 800,
  });
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await page.getByRole("button", { name: "第3章 输入法测试", exact: true }).click();
  await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第5章 长夜");

  // Every click opens its tab, in the order clicked; the late ones open behind
  // the chapter the user ended on.
  await expect(page.locator(".lore-tab-title")).toHaveText(
    ["第1章 初入", "第3章 输入法测试", "第5章 长夜"],
    { timeout: 5000 },
  );
  await expect(page.locator(".lore-tab.active")).toContainText("第5章 长夜");
  await expect(page.locator(".cm-chapter-title")).toHaveText("第5章 长夜");
});

test("恢复上次标签时能收到外部改稿，期间点开的章节不会被抢走", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await page.getByRole("button", { name: "第5章 长夜", exact: true }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(2);

  // Both stored tabs answer late after the relaunch, which leaves time to open
  // another chapter while the session is still coming back.
  await setOpenDelays(page, {
    [CHAPTER_PATHS.first]: 1000,
    [CHAPTER_PATHS.fifth]: 1000,
  });
  await page.reload();
  await page.getByRole("button", { name: "第3章 输入法测试", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("输入法测试");

  // The first read captured the old file. Only the notification can correct it.
  expect((await mockState(page)).watchedVaultPath).toBe(FIRST_VAULT);
  await setOpenDelays(page, {});
  await externalEdit(
    page,
    FIRST_VAULT,
    CHAPTER_PATHS.first,
    "# 第1章 初入\n\n恢复期间的外部改稿。",
  );

  // The stored tabs come back in their stored order, behind the chosen one;
  // the stored active tab (第5章) does not take over when it arrives.
  await expect(page.locator(".lore-tab-title")).toHaveText(
    ["第1章 初入", "第5章 长夜", "第3章 输入法测试"],
    { timeout: 5000 },
  );
  await expect(page.locator(".lore-tab.active")).toContainText("第3章 输入法测试");
  await expect(page.locator(".cm-chapter-title")).toHaveText("输入法测试");
  await tab(page, "第1章 初入").click();
  await expect(page.locator(".cm-content")).toContainText("恢复期间的外部改稿。");
  expect((await mockState(page)).saved).toHaveLength(0);
});

test("非 UTF-8 章节修改后可以不保存并关闭", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第2章 夜雨", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
  await page.keyboard.type("改");
  await expect(page.getByRole("heading", { name: "保存前转换文件格式？" })).toBeVisible({
    timeout: 5000,
  });

  // Autosave prompted: the edits can be dropped and the tab closed instead.
  await page.getByRole("button", { name: "不保存并关闭" }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "保存前转换文件格式？" })).toHaveCount(0);

  // The same exit when the prompt comes from closing the tab.
  await page.getByRole("button", { name: "第2章 夜雨", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
  await expect(page.locator(".cm-content")).not.toContainText("旧编码的章节。改");
  await page.keyboard.type("又改");
  await page.locator(".lore-tab-close").click();
  await expect(page.getByRole("heading", { name: "保存前转换文件格式？" })).toBeVisible({
    timeout: 5000,
  });
  await page.getByRole("button", { name: "不保存并关闭" }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(0);

  // The file on disk was never written.
  expect((await mockState(page)).saved).toHaveLength(0);
});
