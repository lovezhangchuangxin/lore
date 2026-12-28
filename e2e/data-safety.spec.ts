import { expect, test } from "@playwright/test";

import {
  CHAPTER_PATHS,
  FIRST_CHAPTER_CONTENT,
  FIRST_VERSION,
  FIRST_VAULT,
  installTauriMock,
  interceptNextReply,
} from "./fixtures/tauri-mock";
import {
  chooseMockVault,
  externalDelete,
  externalEdit,
  failNextCommand,
  mockEmit,
  mockState,
  publishedText,
  reviewDrafts,
  seedRecovery,
  storedRecoveryLogs,
  tab,
  mobileBooks,
  enableMobileEditing,
} from "./helpers";

test("启动时恢复日志提示来源设备与时间，恢复后按正常流程保存", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");

  await page.keyboard.type("崩溃前修改");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect
    .poll(
      async () => {
        const logs = await storedRecoveryLogs(page);
        return Object.values(logs).some((log) => log.content.includes("崩溃前修改"));
      },
      { timeout: 1500, intervals: [50, 100, 200] },
    )
    .toBe(true);

  // Reload before the 2 s autosave so the disk still has the old text and the
  // recovery log is the only copy of the edit.
  await page.reload();
  const dialog = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("测试电脑");
  await expect(dialog).toContainText("第1章 初入");
  await expect(page.locator(".cm-content")).not.toContainText("崩溃前修改");

  await dialog.getByRole("button", { name: "恢复内容" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText("崩溃前修改");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存", { timeout: 5000 });
  const saved = (await mockState(page)).saved.at(-1);
  expect(saved).toMatchObject({
    vaultPath: FIRST_VAULT,
    relPath: CHAPTER_PATHS.first,
    content: `${FIRST_CHAPTER_CONTENT}崩溃前修改`,
    mode: { checked: FIRST_VERSION },
  });
  await expect.poll(async () => Object.keys(await storedRecoveryLogs(page)).length).toBe(0);
});

test("自动保存已落盘但回执丢失，加载磁盘后仍能核对提交版并另存后续编辑", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  const status = page.locator(".lore-status-save");
  const release = await interceptNextReply(page, "save_file", { hold: true, drop: true });
  const submitted = FIRST_CHAPTER_CONTENT + "已提交";
  const latest = submitted + "后续编辑";
  await page.keyboard.insertText("已提交");
  await expect(status).toHaveText("保存中…");
  await expect
    .poll(async () => (await mockState(page)).saved.map((item) => item.content))
    .toEqual([submitted]);
  await page.keyboard.insertText("后续编辑");
  await expect(page.locator(".cm-content")).toContainText("已提交后续编辑");
  await release();
  await expect(status).toHaveText("写入待核对");
  await expect(page.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "加载磁盘版本" }).click();
  await expect(status).toHaveText("已保存");
  await expect(page.locator(".cm-content")).toContainText("已提交");
  await expect(page.locator(".cm-content")).not.toContainText("后续编辑");
  await expect(page.locator(".lore-status-recovery-error")).toContainText("书库恢复");
  const originals = await storedRecoveryLogs(page);
  expect(
    Object.values(originals)
      .map((log) => log.content)
      .toSorted(),
  ).toEqual([submitted, latest]);
  expect((await mockState(page)).saved).toHaveLength(1);
  await page.locator(".cm-line").filter({ hasText: "已提交" }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("已核对后新写");
  await expect(status).toHaveText("未保存");
  await expect(status).toHaveText("已保存");
  await expect.poll(() => storedRecoveryLogs(page)).toEqual(originals);
  expect((await mockState(page)).saved.map((item) => item.content)).toEqual([
    submitted,
    submitted + "已核对后新写",
  ]);
  await page.reload();
  await expect(page.locator(".cm-content")).toContainText("已提交已核对后新写");
  await expect(page.getByRole("dialog", { name: "发现未保存的恢复日志" })).toHaveCount(0);
  const drafts = await reviewDrafts(page);
  expect(drafts.map((entry) => entry.state)).toEqual(["changed", "changed"]);
  expect(drafts.map((entry) => entry.content).toSorted()).toEqual([submitted, latest]);
  await page.getByRole("button", { name: "书库恢复" }).click();
  const dialog = page.getByRole("dialog", { name: "书库恢复" });
  await dialog
    .getByRole("button", { name: /第1章 初入.md.*原稿已变化/ })
    .nth(drafts.findIndex((entry) => entry.content === latest))
    .click();
  expect(await dialog.locator("pre").textContent()).toBe(latest);
  await dialog.getByLabel("新文档名").fill("后续独立稿");
  await dialog.getByRole("button", { name: "另存为新文档" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText("已提交后续编辑");
  expect(await storedRecoveryLogs(page)).toEqual(originals);
  expect((await mockState(page)).saved).toHaveLength(0);
});

test("外部同名重建时拒绝覆盖，加载替代文件后本地修改继续保留为独立稿", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  const status = page.locator(".lore-status-save");
  await page.keyboard.insertText("尚未保存的结尾");
  await expect(status).toHaveText("未保存");
  await externalDelete(page, FIRST_VAULT, CHAPTER_PATHS.first, false);
  await externalEdit(page, FIRST_VAULT, CHAPTER_PATHS.first, "# 新稿\n\n替代正文");
  await expect(page.locator(".lore-status-save-error")).toContainText("文件身份已变化");
  await page.getByRole("button", { name: "覆盖磁盘" }).click();
  await expect(status).toHaveText("保存失败");
  await expect(page.locator(".lore-status-save-error")).toContainText("同一路径的文件身份已变化");
  await expect(page.locator(".lore-status-save-error")).toContainText(
    "覆盖失败：原位置已是另一文件，不能覆盖。请另存或重新打开核对。",
  );
  await expect(page.locator(".cm-content")).toContainText("尚未保存的结尾");
  const local = FIRST_CHAPTER_CONTENT + "尚未保存的结尾";
  const originals = await storedRecoveryLogs(page);
  await page.getByRole("button", { name: "另存为新文档" }).click();
  const saveAs = page.getByRole("dialog", { name: "另存为新文档" });
  await expect(saveAs.getByLabel("文档名")).toHaveValue("第1章 初入");
  await saveAs.getByLabel("文档名").fill("冲突副本");
  await saveAs.getByRole("button", { name: "另存为", exact: true }).click();
  await expect(saveAs).toHaveCount(0);
  await expect(page.locator(".lore-tab")).toHaveCount(2);
  await expect(page.locator(".cm-content")).toContainText("尚未保存的结尾");
  expect(await publishedText(page, "冲突副本.md")).toBe(local);
  const state = await mockState(page);
  expect(state.mutations).toEqual([{ kind: "saveDocumentAs", title: "冲突副本", content: local }]);
  expect(state.saved).toMatchObject([{ mode: { overwrite: FIRST_VERSION } }]);
  expect(await storedRecoveryLogs(page)).toEqual(originals);
  await page.getByRole("button", { name: "关闭 冲突副本" }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(1);
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败");
  await expect(page.locator(".lore-status-save-error")).toContainText("覆盖失败");
  await expect(page.locator(".cm-content")).toContainText("尚未保存的结尾");
  expect(await storedRecoveryLogs(page)).toEqual(originals);
  await page.getByRole("button", { name: "加载磁盘版本" }).click();
  await expect(page.locator(".cm-content")).toContainText("替代正文");
  await expect(page.locator(".lore-status-recovery-error")).toContainText("书库恢复");
  await expect(status).toHaveText("已保存");
  expect((await mockState(page)).saved).toMatchObject([{ mode: { overwrite: FIRST_VERSION } }]);
  await page.reload();
  await expect(page.locator(".cm-content")).toContainText("替代正文");
  await expect(page.getByRole("dialog", { name: "发现未保存的恢复日志" })).toHaveCount(0);
  expect(await reviewDrafts(page)).toMatchObject([
    { state: "changed", content: FIRST_CHAPTER_CONTENT + "尚未保存的结尾" },
  ]);
  expect((await mockState(page)).saved).toHaveLength(0);
});

test("过期恢复日志标注修改时间较早，可丢弃且不改磁盘文件", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: CHAPTER_PATHS.first,
    content: "另一台设备的旧草稿",
    savedAtMs: 1,
    deviceId: "device-other",
    deviceName: "另一台电脑",
  });

  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
  await expect(dialog).toContainText("另一台电脑");
  await expect(dialog).toContainText("早于磁盘文件当前的修改时间");
  await expect(page.locator(".cm-content")).toContainText("正文第一行。");

  await dialog.getByRole("button", { name: "丢弃日志" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".cm-content")).not.toContainText("另一台设备的旧草稿");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  expect(Object.keys(await storedRecoveryLogs(page))).toHaveLength(0);
  expect((await mockState(page)).saved).toHaveLength(0);
});

test("另一次保存后再打开，稍后处理的旧版本只在书库恢复保留", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: CHAPTER_PATHS.first,
    content: "稍后处理的草稿",
    deviceId: "device-other",
    deviceName: "另一台电脑",
  });

  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "稍后处理" }).click();
  await expect(dialog).toHaveCount(0);
  expect(
    Object.values(await storedRecoveryLogs(page)).some((log) => log.content === "稍后处理的草稿"),
  ).toBe(true);

  await page.locator(".cm-content").click();
  await page.keyboard.insertText("稍后继续写");
  await expect.poll(async () => Object.keys(await storedRecoveryLogs(page)).length).toBe(2);
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await expect
    .poll(async () => Object.values(await storedRecoveryLogs(page)).map((log) => log.content))
    .toEqual(["稍后处理的草稿"]);
  // Closing the clean tab must not delete the other device's draft.
  await page.getByRole("button", { name: "关闭 第1章 初入" }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(0);
  expect(
    Object.values(await storedRecoveryLogs(page)).some((log) => log.content === "稍后处理的草稿"),
  ).toBe(true);

  // A different version now occupies the same path. The previous draft remains
  // available in the catalog, but never becomes a candidate for the new file.
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-content")).toContainText("稍后继续写");
  await expect(page.locator(".lore-status-recovery-error")).toContainText("核对");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".cm-content")).not.toContainText("稍后处理的草稿");
  expect(await reviewDrafts(page)).toEqual([
    { state: "changed", deviceName: "另一台电脑", content: "稍后处理的草稿" },
  ]);
  expect(Object.keys(await storedRecoveryLogs(page))).toHaveLength(1);
});

test("两份未决草稿可以分别稍后处理和丢弃，清理失败独立提示", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  for (const [index, content] of ["暂缓的版本", "另一份草稿"].entries()) {
    await seedRecovery(page, {
      vaultPath: FIRST_VAULT,
      relPath: CHAPTER_PATHS.first,
      content,
      savedAtMs: 20 - index,
    });
  }
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
  await expect(dialog).toContainText("暂缓的版本");
  await dialog.getByRole("button", { name: "稍后处理" }).click();
  await expect(dialog).toContainText("另一份草稿");
  await dialog.getByRole("button", { name: "丢弃日志" }).click();
  await expect
    .poll(async () => Object.values(await storedRecoveryLogs(page)).map((log) => log.content))
    .toEqual(["暂缓的版本"]);
  await failNextCommand(page, "clear_recovery");
  await page.locator(".cm-content").click();
  await page.keyboard.insertText("保留新版本");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await expect(page.locator(".lore-status-recovery-error")).toContainText("清理恢复日志失败");
  await expect.poll(async () => Object.keys(await storedRecoveryLogs(page)).length).toBe(2);
  const saved = (await mockState(page)).saved;
  expect(saved).toHaveLength(1);
  expect(saved[0]?.content).toContain("保留新版本");
  await page.reload();
  await expect(page.locator(".cm-content")).toContainText("保留新版本");
  await expect(page.locator(".lore-status-recovery-error")).toContainText("核对");
  await expect(dialog).toHaveCount(0);
  expect(await reviewDrafts(page)).toMatchObject([
    { state: "changed", content: saved[0]!.content },
    { state: "changed", content: "暂缓的版本" },
  ]);
  const state = await mockState(page);
  expect(state.calls).not.toContain("clear_recovery");
  expect(state.saved).toHaveLength(0);
});

test("Escape 关闭恢复提示等同稍后处理并保留日志，重开再次提示", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: CHAPTER_PATHS.first,
    content: "Escape 稍后处理草稿",
    deviceName: "另一台电脑",
  });
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(
    Object.values(await storedRecoveryLogs(page)).some(
      (log) => log.content === "Escape 稍后处理草稿",
    ),
  ).toBe(true);

  await page.getByRole("button", { name: "关闭 第1章 初入" }).click();
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "丢弃日志" }).click();
  await expect(dialog).toHaveCount(0);
});

test("会话恢复多个含恢复日志的标签时只对当前标签弹窗", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(1);
  await page.getByRole("button", { name: "第2章 夜雨", exact: true }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(2);
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: CHAPTER_PATHS.first,
    content: "恢复第一章",
    deviceName: "另一台电脑",
  });
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: CHAPTER_PATHS.second,
    content: "恢复第二章",
    deviceName: "另一台电脑",
  });

  await page.reload();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
  const dialog = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("第2章 夜雨");
  await dialog.getByRole("button", { name: "稍后处理" }).click();
  await expect(dialog).toHaveCount(0);

  // The background tab's recovery prompt waits until that tab is activated.
  await tab(page, "第1章 初入").click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("第1章 初入");
  await dialog.getByRole("button", { name: "丢弃日志" }).click();
});

test("书库注册与启动监听失败时降级打开并提示", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/");
  await failNextCommand(page, "register_vault");
  await failNextCommand(page, "start_watching");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  await expect(page.getByText("示例书", { exact: true })).toBeVisible();
  const banner = page.locator(".lore-error-banner");
  await expect(banner).toContainText("书库注册失败");
  await expect(banner).toContainText("草稿写入、清理和重命名暂停");
  await expect(banner).toContainText("启动文件监听失败");
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-content")).toContainText("正文第一行。");
});

test("恢复日志读取和写入失败在状态栏提示，后续成功后清除", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await failNextCommand(page, "read_recovery");
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  const recoveryError = page.locator(".lore-status-recovery-error");
  await expect(recoveryError).toContainText("读取恢复日志失败");

  await failNextCommand(page, "write_recovery");
  await page.locator(".cm-content").click();
  await page.keyboard.type("写日志失败");
  await expect(recoveryError).toContainText("写入恢复日志失败", { timeout: 1500 });
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存", { timeout: 5000 });
  await expect(recoveryError).toHaveCount(0);
});

test("组字期间遇到外部修改会等提交后保留本地输入并进入冲突", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第3章 输入法测试", exact: true }).click();
  const content = page.locator(".cm-content");
  await expect(content).toBeVisible();
  const targetLine = page.locator(".cm-line").filter({ hasText: "他推开门，屋里没有人。" });
  const lineBox = await targetLine.boundingBox();
  if (!lineBox) {
    throw new Error("target line is not visible");
  }
  await page.mouse.click(lineBox.x + lineBox.width - 16, lineBox.y + lineBox.height / 2);

  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", {
    text: "tai",
    selectionStart: 3,
    selectionEnd: 3,
  });
  await externalEdit(
    page,
    FIRST_VAULT,
    CHAPTER_PATHS.third,
    "# 输入法测试\n\n外部重载不应打断组字",
  );
  await page.waitForTimeout(300);
  // While the IME owns the text, the automatic reload must wait.
  await expect(content).toContainText("他推开门");
  await expect(content).not.toContainText("外部重载不应打断组字");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");

  await client.send("Input.insertText", { text: "叹" });
  await client.detach();
  // The committed input is local unsaved text; pending external change conflicts.
  await expect(content).toContainText("他推开门，屋里没有人。叹");
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败", { timeout: 5000 });
  await expect(page.locator(".lore-status-save-error")).toContainText("外部修改");
  await expect(content).not.toContainText("外部重载不应打断组字");
  await expect
    .poll(async () => {
      const logs = await storedRecoveryLogs(page);
      return Object.values(logs).some((log) => log.content.includes("叹"));
    })
    .toBe(true);
});

test("外部修改：无修改自动重载，有修改保留本地、写恢复日志并可覆盖磁盘", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");

  // Clean document reloads automatically from disk.
  await externalEdit(page, FIRST_VAULT, CHAPTER_PATHS.first, "# 第1章 初入\n\n外部自动重载内容");
  await expect(page.locator(".cm-content")).toContainText("外部自动重载内容");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");

  // Local edits plus an external change keep local content and mark conflict.
  await page.keyboard.type("本地保留内容");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await externalEdit(page, FIRST_VAULT, CHAPTER_PATHS.first, "# 第1章 初入\n\n冲突时的外部版本");
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败");
  await expect(page.locator(".lore-status-save-error")).toContainText("外部修改");
  await expect(page.locator(".cm-content")).toContainText("本地保留内容");
  await expect
    .poll(async () => {
      const logs = await storedRecoveryLogs(page);
      return Object.values(logs).some((log) => log.content.includes("本地保留内容"));
    })
    .toBe(true);

  await page.getByRole("button", { name: "覆盖磁盘" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  const saved = (await mockState(page)).saved.at(-1);
  expect(saved).toMatchObject({
    relPath: CHAPTER_PATHS.first,
    mode: {
      overwrite: { mtimeMs: 1500, hash: "1".padStart(64, "e"), fileKey: FIRST_VERSION.fileKey },
    },
  });
  expect(saved?.content).toContain("本地保留内容");
  await expect.poll(async () => Object.keys(await storedRecoveryLogs(page)).length).toBe(0);
});

test("外部删除按冲突处理：保留本地内容、写恢复日志，覆盖磁盘可重新创建文件", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await page.keyboard.type("删除前本地修改");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");

  await externalDelete(page, FIRST_VAULT, CHAPTER_PATHS.first);
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败");
  await expect(page.locator(".lore-status-save-error")).toContainText("删除");
  await expect(page.locator(".cm-content")).toContainText("删除前本地修改");
  await expect
    .poll(async () => {
      const logs = await storedRecoveryLogs(page);
      return Object.values(logs).some((log) => log.content.includes("删除前本地修改"));
    })
    .toBe(true);

  // Loading from disk fails because the file is gone and keeps local text.
  await page.getByRole("button", { name: "加载磁盘版本" }).click();
  await expect(page.locator(".lore-error-banner")).toContainText("加载磁盘版本失败");
  await expect(page.locator(".cm-content")).toContainText("删除前本地修改");
  await page.locator(".lore-error-banner .lore-link-button").click();

  await page.getByRole("button", { name: "覆盖磁盘" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  const saved = (await mockState(page)).saved.at(-1);
  expect(saved).toMatchObject({
    relPath: CHAPTER_PATHS.first,
    mode: { overwrite: FIRST_VERSION },
  });
  expect(saved?.content).toContain("删除前本地修改");
  await expect.poll(async () => Object.keys(await storedRecoveryLogs(page)).length).toBe(0);
});

test("外部修改冲突时关闭窗口会留在应用内并保留本地内容，解决后可关闭", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await page.keyboard.type("关窗前本地");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await externalEdit(page, FIRST_VAULT, CHAPTER_PATHS.first, "# 第1章 初入\n\n外部冲突");
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败");

  await mockEmit(page, "windowClose");
  await expect(page.locator(".lore-error-banner")).toContainText("第1章 初入");
  await expect(page.locator(".lore-error-banner")).toContainText("外部修改");
  await expect(page.locator(".lore-error-banner")).toContainText("已取消退出");
  let state = await mockState(page);
  expect(state.windowDestroyed).toBe(0);
  expect(state.appExited).toBe(0);
  await expect(page.locator(".cm-content")).toContainText("关窗前本地");

  await page.getByRole("button", { name: "覆盖磁盘" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await mockEmit(page, "windowClose");
  await expect.poll(async () => (await mockState(page)).windowDestroyed).toBe(1);
  state = await mockState(page);
  expect(state.saved.at(-1)).toMatchObject({
    relPath: CHAPTER_PATHS.first,
    mode: { overwrite: FIRST_VERSION },
  });
});

test.describe("移动端前台重扫与恢复提示", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test("前台重扫更新干净的章节，组字时等待提交并保留冲突草稿", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.getByRole("button", { name: "书库更多操作" }).click();
    await expect(page.getByRole("button", { name: "书库恢复" })).toBeVisible();
    await expect(page.getByRole("button", { name: "本机恢复中心" })).toHaveCount(0);
    await mockEmit(page, "backButton");
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
    const content = page.locator(".cm-content");
    await expect(content).toContainText("正文第一行。");
    expect((await mockState(page)).calls).not.toContain("start_watching");

    // Android has no desktop file notifications. Only the visibility event triggers a read.
    const foreground = () =>
      page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await externalEdit(page, FIRST_VAULT, CHAPTER_PATHS.first, "# 第1章 初入\n\n风起。", false);
    await foreground();
    await expect(content).toContainText("风起。");
    const scans = async () =>
      (await mockState(page)).calls.filter((name) => name === "scan_vault").length;
    const before = await scans();
    await enableMobileEditing(page);
    await page.locator(".cm-line").filter({ hasText: "风起。" }).click();
    await page.keyboard.press("End");
    const client = await page.context().newCDPSession(page);
    await client.send("Input.imeSetComposition", {
      text: "yu",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await externalEdit(page, FIRST_VAULT, CHAPTER_PATHS.first, "# 第1章 初入\n\n外部改稿", false);
    await foreground();
    await expect.poll(scans).toBeGreaterThan(before);
    await expect(content).not.toContainText("外部改稿");
    await client.send("Input.insertText", { text: "雨" });
    await client.detach();
    await expect(content).toContainText("风起。雨");
    await expect(page.locator(".lore-mobile-save-error-text")).toContainText("外部修改");
    await expect
      .poll(async () => Object.values(await storedRecoveryLogs(page)).map((log) => log.content))
      .toContain("# 第1章 初入\n\n风起。雨");
  });

  test("移动端底部 sheet 展示恢复日志并可由用户丢弃", async ({ page }) => {
    await installTauriMock(page);
    await page.goto("/");
    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    await expect(page.getByText("示例书", { exact: true })).toBeVisible();
    await seedRecovery(page, {
      vaultPath: FIRST_VAULT,
      relPath: CHAPTER_PATHS.first,
      content: "移动端恢复内容",
      deviceName: "手机",
    });
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
    const dialog = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("手机");
    await dialog.getByRole("button", { name: "丢弃日志" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".cm-content")).not.toContainText("移动端恢复内容");
    expect(Object.keys(await storedRecoveryLogs(page))).toHaveLength(0);
  });

  test("移动端返回键与 Escape 关闭恢复 sheet 等同稍后处理并保留日志", async ({ page }) => {
    await installTauriMock(page);
    await page.goto("/");
    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    await expect(page.getByText("示例书", { exact: true })).toBeVisible();
    await seedRecovery(page, {
      vaultPath: FIRST_VAULT,
      relPath: CHAPTER_PATHS.first,
      content: "移动端稍后处理草稿",
      deviceName: "手机",
    });
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
    const dialog = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("手机");

    await mockEmit(page, "backButton");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".cm-content")).toContainText("正文第一行。");
    expect(
      Object.values(await storedRecoveryLogs(page)).some(
        (log) => log.content === "移动端稍后处理草稿",
      ),
    ).toBe(true);
    let state = await mockState(page);
    expect(state.appExited).toBe(0);

    await page.getByRole("button", { name: "返回书页面" }).click();
    await page.getByRole("button", { name: "打开正文" }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(
      Object.values(await storedRecoveryLogs(page)).some(
        (log) => log.content === "移动端稍后处理草稿",
      ),
    ).toBe(true);
    state = await mockState(page);
    expect(state.appExited).toBe(0);
  });
});
