import { expect, test, type Page } from "@playwright/test";

import {
  CHAPTER_PATHS,
  DEFAULT_VAULT_TREE,
  FIRST_CHAPTER_CONTENT,
  FIRST_VERSION,
  FIRST_VAULT,
  installTauriMock,
  interceptNextReply,
  type MockEmitter,
  type MockState,
} from "./fixtures/tauri-mock";
import {
  chooseMockVault,
  externalDelete,
  externalEdit,
  failNextCommand,
  mockEmit,
  mockState,
  reviewDrafts,
  seedRecovery,
  setNextVault,
  storedRecoveryLogs,
  tab,
} from "./helpers";

async function publishedText(page: Page, relPath: string) {
  return page.evaluate(
    (path) => JSON.parse(localStorage.getItem("__loreMockDisk") ?? "{}").files?.[path]?.content,
    relPath,
  );
}

async function chooseProvider(page: Page, vault: string): Promise<void> {
  await page.addInitScript(() => {
    Object.assign(window, { __LORE_SAF_RECOVERY__: true });
  });
  await page.goto("/");
  await setNextVault(page, vault);
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
}

async function providerIdentity(page: Page, vault: string, relPath: string) {
  const identity = await page.evaluate(
    ({ path, rel }) => {
      const emitter = (window as unknown as { __loreMockEmit: MockEmitter }).__loreMockEmit;
      return emitter.providerIdentity(path, rel);
    },
    { path: vault, rel: relPath },
  );
  expect(identity).toMatch(/^[0-9a-f]{64}$/);
  return identity;
}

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

  test("SAF 只显示扫描确认的文件操作，书卷章节和导入入口隐藏", async ({ page }) => {
    await installTauriMock(page, {
      vaultTree: {
        ...DEFAULT_VAULT_TREE,
        safActions: { "": ["new-directory"], 示例书: ["new-document"] },
      },
    });
    await page.addInitScript(() => {
      Object.assign(window, { __LORE_SAF_RECOVERY__: true });
    });
    await page.goto("/");
    await setNextVault(page, "content://provider/tree/actions");
    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    await expect(page.locator(".lore-mobile-book-card")).toBeVisible();
    await expect(page.getByText(/新建书|导入|新建文档/)).toHaveCount(0);
    await page.getByRole("button", { name: "新建", exact: true }).click();
    await expect(page.getByRole("button", { name: "新建目录" })).toBeVisible();
    await expect(page.getByText(/导入|新建文档/)).toHaveCount(0);
    await mockEmit(page, "backButton");
    await page.locator(".lore-mobile-book-card").click();
    await expect(page.getByRole("button", { name: /更多操作/ })).toHaveCount(0);
    await page.getByRole("button", { name: "书操作" }).click();
    await expect(page.getByText("新建文档", { exact: true })).toBeVisible();
    await expect(page.getByText(/导入|新建章节|新建卷|删除书|重命名|新建目录/)).toHaveCount(0);
  });

  test("未决操作只允许核对，核对成功后重新扫描才恢复文件菜单", async ({ page }) => {
    await installTauriMock(page, {
      vaultTree: { ...DEFAULT_VAULT_TREE, safActions: {}, safPending: true },
    });
    await page.addInitScript(() => {
      Object.assign(window, { __LORE_SAF_RECOVERY__: true });
    });
    await page.goto("/");
    await setNextVault(page, "content://test/tree/old");
    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    await expect(page.locator(".lore-mobile-book-card")).toBeVisible();
    await page.evaluate(() => {
      const host = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      let attempts = 0;
      const plan = {
        id: "tree/plan",
        tree: "content://test/tree/old",
        kind: "rename",
        from: "旧名.md",
        to: "新名.md",
        protected: ["旧名.md · 编辑草稿"],
        publishing: false,
        rawIds: [],
      };
      host.invoke = async (cmd, args) => {
        if (cmd === "list_local_recovery")
          return {
            operations: attempts < 2 ? [plan] : [],
            totalEntries: 0,
            importedBytes: 0,
            damagedBytes: 0,
            entries: [],
            totalBytes: 0,
            archiveBytes: 0,
            unreadable: 0,
          };
        if (cmd === "check_local_operation" && args.id === plan.id) {
          if (++attempts === 1)
            throw { code: "operation-uncertain", message: "原位置和目标位置同时存在" };
          return "已完成本机迁移";
        }
        const result = await invoke(cmd, args);
        if (cmd === "scan_vault" && attempts === 2)
          return { ...(result as object), safPending: false, safActions: { "": ["new-document"] } };
        return result;
      };
    });
    const create = page.getByRole("button", { name: "新建", exact: true });
    await expect(create).toHaveCount(0);
    const banner = page.getByText(/有文件操作待核对/);
    await banner.click();
    const dialog = page.getByRole("dialog", { name: "本机恢复中心" });
    await dialog.getByText(/受保护的记录/).click();
    await expect(dialog.getByText("旧名.md · 编辑草稿")).toBeVisible();
    const check = dialog.getByRole("button", { name: "重新核对并继续" });
    await check.click();
    await expect(dialog).toContainText("同时存在");
    await check.click();
    await expect(dialog).toContainText("已完成本机迁移");
    await mockEmit(page, "backButton");
    await expect(banner).toHaveCount(0);
    await expect(create).toBeVisible();
  });

  test("恢复列表分页与检索只取摘要，返回后保留筛选条件", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await installTauriMock(page);
    await page.addInitScript(() => {
      Object.assign(window, { __LORE_SAF_RECOVERY__: true });
    });
    await page.goto("/");
    for (let i = 0; i < 32; i++) {
      await seedRecovery(page, {
        vaultPath: "content://provider/tree/revoked",
        relPath: "历史/第" + i + "章.md",
        content: "正文" + i,
      });
    }
    await page.getByRole("button", { name: "本机恢复中心" }).click();
    const dialog = page.getByRole("dialog", { name: "本机恢复中心" });
    await expect(dialog.locator(".recovery-row")).toHaveCount(30);
    await dialog.getByRole("button", { name: "下一页" }).click();
    await expect(dialog.locator(".recovery-row")).toHaveCount(2);
    await expect(dialog.getByText("历史/第31章.md")).toBeVisible();
    await dialog.getByRole("searchbox").fill("第12章");
    await dialog.getByRole("button", { name: "搜索", exact: true }).click();
    await expect(dialog.locator(".recovery-row")).toHaveCount(1);
    expect((await mockState(page)).calls).not.toContain("inspect_local_recovery");
    await dialog.getByText("历史/第12章.md").click();
    await expect(dialog.locator("pre")).toHaveText("正文12");
    await expect(dialog.getByRole("button", { name: "另存此版本" })).toBeDisabled();
    await mockEmit(page, "backButton");
    await expect(dialog.getByRole("searchbox")).toHaveValue("第12章");
    await expect(dialog.locator(".recovery-row")).toBeFocused();
    await dialog.getByRole("button", { name: "清空搜索" }).click();
    await expect(dialog.locator(".recovery-row")).toHaveCount(30);
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const state = await mockState(page);
    expect(state.calls.filter((call) => call === "inspect_local_recovery")).toHaveLength(1);
    expect(state.calls).not.toContain("clear_recovery");
  });

  test("无原库授权时逐版预览，返回释放预览，再次选择可另存并独立保留", async ({ page }) => {
    await installTauriMock(page);
    await page.addInitScript(() => {
      Object.assign(window, { __LORE_SAF_RECOVERY__: true });
    });
    await page.goto("/");
    await page.evaluate(() => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = internals.invoke.bind(internals);
      let kept = false;
      let selected = false;
      const item = {
        id: "preview/hash",
        tree: "content://provider/tree/old",
        relPath: "旧文.md",
        deviceName: "旧设备",
        byteCount: 200,
        savedAtMs: 1234,
        source: "imported",
        integrity: "checksum",
        versions: ["draft", "before", "prior"],
      };
      internals.invoke = async (cmd, args) => {
        if (cmd === "list_local_recovery")
          return {
            entries: kept ? [{ ...item, id: "import/hash" }] : [],
            operations: [],
            totalEntries: kept ? 1 : 0,
            importedBytes: kept ? 200 : 0,
            damagedBytes: 0,
            totalBytes: kept ? 200 : 0,
            archiveBytes: 0,
            unreadable: 0,
          };
        if (cmd === "pick_local_archive") {
          if (selected) throw Error("预览尚未释放");
          selected = true;
          return item;
        }
        if (args?.id === item.id && selected) {
          if (cmd === "release_local_preview") {
            selected = false;
            return;
          }
          if (cmd === "inspect_local_recovery" && item.versions.includes(String(args.version)))
            return {
              version: args.version,
              content: "正文-" + args.version,
              encoding: "UTF-8",
              newline: "LF",
              byteCount: 16 * 1024 ** 2,
              truncated: true,
              bom: false,
              lossy: false,
            };
          if (cmd === "export_local_recovery" && args.version === "prior") return "独立副本.md";
          if (cmd === "keep_local_archive") {
            kept = true;
            return true;
          }
        }
        return invoke(cmd, args);
      };
    });
    await page.getByRole("button", { name: "本机恢复中心" }).click();
    const dialog = page.getByRole("dialog", { name: "本机恢复中心" });
    const pick = dialog.getByRole("button", { name: "选择完整归档备份" });
    await pick.click();
    await expect(dialog).toContainText("全部版本的内附 SHA-256 校验通过");
    await expect(dialog).toContainText("未经认证");
    await expect(dialog).toContainText("仅预览开头");
    await expect(dialog.getByRole("button", { name: "另存此版本" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "返回恢复列表" })).toBeFocused();
    await mockEmit(page, "backButton");
    await expect(pick).toBeFocused();
    await expect(dialog).toContainText("0 份记录");
    await pick.click();
    await dialog.getByRole("button", { name: "较早草稿" }).click();
    await expect(dialog.locator("pre")).toHaveText("正文-prior");
    await dialog.getByRole("button", { name: "另存此版本" }).click();
    await expect(dialog).toContainText("独立副本.md");
    await dialog.getByRole("button", { name: "加入本机恢复中心" }).click();
    await expect(dialog).toContainText("1 份记录");
    await expect(dialog.locator(".recovery-row")).toContainText("导入归档");
  });

  test("完整归档必须经过独立备份和确认，返回只取消移除", async ({ page }) => {
    await installTauriMock(page);
    await page.addInitScript(() => {
      Object.assign(window, { __LORE_SAF_RECOVERY__: true });
    });
    await page.goto("/");
    await page.evaluate(() => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = internals.invoke.bind(internals);
      let removed = false;
      internals.invoke = async (cmd, args) => {
        const backup = {
          tree: "content://target/tree/b",
          name: "完整归档.lore",
          identity: "actual-id",
        };
        if (cmd === "list_local_recovery")
          return {
            entries: removed
              ? []
              : [
                  {
                    id: "entry",
                    source: "archive",
                    versions: ["draft"],
                    integrity: "structure",
                    tree: "content://source/tree/a",
                    deviceName: "手机",
                    relPath: "手稿.md",
                    savedAtMs: 1234,
                    byteCount: 234,
                  },
                ],
            unreadable: 0,
            totalBytes: removed ? 0 : 234,
            operations: [],
            totalEntries: removed ? 0 : 1,
            importedBytes: 0,
            damagedBytes: 0,
            archiveBytes: removed ? 0 : 234,
          };
        if (cmd === "inspect_local_recovery" && args.version === "draft")
          return {
            version: "draft",
            truncated: false,
            bom: false,
            lossy: false,
            content: "未写入正文",
            encoding: "UTF-8",
            newline: "LF",
            byteCount: 15,
          };
        if (cmd === "backup_local_archive" && args.id === "entry") return backup;
        if (
          cmd === "remove_local_archive" &&
          args.id === "entry" &&
          (args.backup as typeof backup).identity === backup.identity &&
          (args.backup as typeof backup).name === backup.name
        ) {
          removed = true;
          return;
        }
        return invoke(cmd, args);
      };
    });
    await page.getByRole("button", { name: "本机恢复中心" }).click();
    const dialog = page.getByRole("dialog", { name: "本机恢复中心" });
    await dialog.getByRole("button", { name: /手稿/ }).click();
    const backup = dialog.getByRole("button", { name: "备份完整归档" });
    const remove = dialog.getByRole("button", { name: "确认移除本机归档" });
    await expect(remove).toHaveCount(0);
    await backup.click();
    await expect(dialog.getByRole("button", { name: "保留本机归档" })).toBeFocused();
    await mockEmit(page, "backButton");
    await expect(dialog.locator("pre")).toHaveText("未写入正文");
    await backup.click();
    await remove.click();
    await expect(dialog).toContainText("0 份记录");
    await expect(dialog).toContainText("已核对完整备份");
  });

  test("未选库时可从本机恢复中心另存草稿，分层返回后可正常选库", async ({ page }) => {
    await installTauriMock(page);
    await page.addInitScript(() => {
      Object.assign(window, { __LORE_SAF_RECOVERY__: true });
    });
    await page.goto("/");
    await seedRecovery(page, {
      vaultPath: "content://provider/tree/revoked",
      relPath: "失联的文档.md",
      content: "保留下来的草稿",
    });
    const open = page.getByRole("button", { name: "本机恢复中心", exact: true });
    const dialog = page.getByRole("dialog", { name: "本机恢复中心" });
    await open.click();
    await dialog.getByRole("button", { name: /失联的文档/ }).click();
    await expect(dialog.locator("pre")).toHaveText("保留下来的草稿");
    const save = dialog.getByRole("button", { name: "另存此版本" });
    await expect(save).toBeDisabled();
    await dialog.getByRole("button", { name: "编辑草稿" }).click();
    await failNextCommand(page, "export_local_recovery");
    await save.click();
    await expect(dialog.getByRole("alert")).toContainText("本次另存未清理记录");
    await save.click();
    await expect(dialog.getByRole("status")).toContainText("草稿副本.md");
    await mockEmit(page, "backButton");
    await expect(dialog.locator("pre")).toHaveCount(0);
    await expect(dialog).toContainText("失联的文档");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const state = await mockState(page);
    expect(state.appExited).toBe(0);
    expect(state.calls).not.toContain("scan_vault");
    expect(state.calls).not.toContain("save_file");
    expect(state.calls).not.toContain("clear_recovery");
    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    await expect(page.getByText("示例书", { exact: true })).toBeVisible();
    await open.click();
    await expect(dialog).toContainText("失联的文档");
    await mockEmit(page, "backButton");
    await expect(dialog).toHaveCount(0);
    expect((await mockState(page)).appExited).toBe(0);
  });

  test("SAF 选择丢弃时新增未完成写入，旧凭据无法清理任意一份记录", async ({ page }) => {
    const vault = "content://provider/tree/new-pending";
    const scope = { vaultPath: vault, relPath: CHAPTER_PATHS.first };
    await installTauriMock(page);
    await chooseProvider(page, vault);
    await seedRecovery(page, { ...scope, content: "待处理草稿" });
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    const prompt = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
    await expect(prompt).toContainText("只有选择“覆盖磁盘”");
    await seedRecovery(page, { ...scope, slot: "pending", content: "后来写入的另一份正文" });
    const originals = await storedRecoveryLogs(page);
    expect(Object.values(originals).map((log) => log.content)).toEqual([
      "待处理草稿",
      "后来写入的另一份正文",
    ]);
    await prompt.getByRole("button", { name: "丢弃日志" }).click();
    await expect(prompt).toHaveCount(0);
    await expect(page.locator(".lore-mobile-save-error-text")).toContainText("恢复记录已变化");
    await expect(page.locator(".cm-content")).toContainText("正文第一行。");
    expect(await storedRecoveryLogs(page)).toEqual(originals);
    const state = await mockState(page);
    expect(state.calls.filter((name) => name === "clear_recovery")).toHaveLength(1);
    expect(state.saved).toHaveLength(0);
  });

  test("SAF 写草稿不能接管新出现的未完成写入，显式覆盖后仍留有原件", async ({ page }) => {
    const vault = "content://provider/tree/interleaved-pending";
    await installTauriMock(page);
    await chooseProvider(page, vault);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    await page.locator(".cm-line").filter({ hasText: "正文第一行。" }).click();
    await page.keyboard.press("End");
    await seedRecovery(page, {
      vaultPath: vault,
      relPath: CHAPTER_PATHS.first,
      slot: "pending",
      content: "另一份未完成写入",
    });
    const pending = Object.values(await storedRecoveryLogs(page))[0]!;
    await page.keyboard.insertText("本次编辑");
    const status = page.locator(".lore-status-save");
    await expect(status).toHaveText("未保存");
    await expect(status).toHaveText("保存失败");
    const edited = FIRST_CHAPTER_CONTENT + "本次编辑";
    await expect
      .poll(async () =>
        Object.values(await storedRecoveryLogs(page))
          .map((log) => log.content)
          .toSorted(),
      )
      .toEqual([edited, pending.content].toSorted());
    const before = await mockState(page);
    expect(before.calls).not.toContain("clear_recovery");
    expect(before.saved).toMatchObject([
      { content: edited, mode: { checked: { mtimeMs: 0, hash: FIRST_VERSION.hash } } },
    ]);
    await page.getByRole("button", { name: "用当前内容替换磁盘上的文件" }).click();
    await expect(status).toHaveText("已保存");
    await expect.poll(async () => Object.values(await storedRecoveryLogs(page))).toEqual([pending]);
    const after = await mockState(page);
    expect(after.saved).toHaveLength(2);
    expect(after.saved[1]).toMatchObject({
      content: edited,
      mode: { overwrite: { mtimeMs: 0, hash: FIRST_VERSION.hash } },
    });
  });

  test("SAF 旧稿与现文件字节相同但身份不同，保留旧稿且新编辑可独立保存", async ({ page }) => {
    const vault = "content://provider/tree/old-checkpoint";
    const path = CHAPTER_PATHS.first;
    await installTauriMock(page);
    await chooseProvider(page, vault);
    await seedRecovery(page, { vaultPath: vault, relPath: path, content: "旧文件草稿" });
    const original = Object.values(await storedRecoveryLogs(page))[0]!;
    await externalDelete(page, vault, path, false);
    await externalEdit(page, vault, path, FIRST_CHAPTER_CONTENT, false);
    const replacement = await providerIdentity(page, vault, path);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    await expect(page.locator(".lore-mobile-save-error-text")).toContainText("本机恢复中心");
    await expect(page.getByRole("dialog", { name: "发现未保存的恢复日志" })).toHaveCount(0);
    await expect(page.locator(".cm-content")).not.toContainText("旧文件草稿");
    expect((await mockState(page)).calls).not.toContain("clear_recovery");
    await page.locator(".cm-line").filter({ hasText: "正文第一行。" }).click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("新文件编辑");
    await expect(page.locator(".lore-status-save")).toHaveText("未保存");
    await expect.poll(async () => Object.values(await storedRecoveryLogs(page))).toHaveLength(2);
    await expect(page.locator(".lore-status-save")).toHaveText("已保存");
    await expect
      .poll(async () => Object.values(await storedRecoveryLogs(page)))
      .toEqual([original]);
    expect((await mockState(page)).saved).toMatchObject([
      {
        expectedIdentity: replacement,
        mode: { checked: { mtimeMs: 0, hash: FIRST_VERSION.hash } },
        content: FIRST_CHAPTER_CONTENT + "新文件编辑",
      },
    ]);
  });

  test("SAF 输出流尚未打开即拒绝时显示保存失败并可重试，不丢草稿", async ({ page }) => {
    const vault = "content://provider/tree/prewrite";
    await installTauriMock(page);
    await chooseProvider(page, vault);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    await expect(page.locator(".cm-content")).toContainText("正文第一行。");
    await page.locator(".cm-line").filter({ hasText: "正文第一行。" }).click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("尚未写入");
    const status = page.locator(".lore-status-save");
    await expect(status).toHaveText("未保存");
    await page.evaluate(() => {
      const mock = (window as unknown as { __loreMock: MockState }).__loreMock;
      mock.failNext.save_file = {
        code: "write-not-started",
        message: "尚未开始写入：无法打开提供方输出流。",
      };
    });
    await expect(status).toHaveText("保存失败", { timeout: 5000 });
    await expect(status).not.toHaveText("写入待核对");
    await expect(page.locator(".lore-mobile-save-error-text")).toContainText(
      "尚未开始写入：无法打开提供方输出流。",
    );
    await expect(page.locator(".cm-content")).toContainText("尚未写入");
    await expect
      .poll(async () =>
        Object.values(await storedRecoveryLogs(page)).some((log) =>
          log.content.includes("尚未写入"),
        ),
      )
      .toBe(true);
    expect(await page.getByRole("button", { name: "另存为新文档" }).count()).toBe(0);
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect(status).toHaveText("已保存");
    expect((await mockState(page)).saved.at(-1)).toMatchObject({
      content: FIRST_CHAPTER_CONTENT + "尚未写入",
    });
  });

  test("SAF 同路径重建即使正文相同也保留冲突，显式覆盖仍核对原文件身份", async ({ page }) => {
    const vault = "content://provider/tree/replaced";
    await installTauriMock(page);
    await chooseProvider(page, vault);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    const line = page.locator(".cm-line").filter({ hasText: "正文第一行。" });
    await line.click();
    const original = await providerIdentity(page, vault, CHAPTER_PATHS.first);
    await page.keyboard.press("End");
    await page.keyboard.insertText("改稿");
    const edited = FIRST_CHAPTER_CONTENT + "改稿";
    await externalDelete(page, vault, CHAPTER_PATHS.first, false);
    await externalEdit(page, vault, CHAPTER_PATHS.first, edited, false);
    const replacement = await providerIdentity(page, vault, CHAPTER_PATHS.first);
    expect(replacement).not.toBe(original);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(page.locator(".lore-mobile-save-error-text")).toContainText("文件身份已变化");
    expect((await mockState(page)).saved).toHaveLength(0);
    await expect(page.getByRole("button", { name: "另存为新文档" })).toHaveCount(0);
    await page.getByRole("button", { name: "用当前内容替换磁盘上的文件" }).click();
    await expect(page.locator(".lore-status-save")).toHaveText("保存失败");
    expect((await mockState(page)).saved).toMatchObject([
      {
        expectedIdentity: original,
        mode: { overwrite: { mtimeMs: 0, hash: FIRST_VERSION.hash } },
      },
    ]);
    expect(Object.values(await storedRecoveryLogs(page)).map((log) => log.content)).toContain(
      edited,
    );
    await page.getByRole("button", { name: "放弃本地修改，重新读取磁盘上的文件" }).click();
    await expect(page.locator(".lore-status-save")).toHaveText("已保存");
    await line.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("新稿");
    await expect(page.locator(".lore-status-save")).toHaveText("未保存");
    await expect(page.locator(".lore-status-save")).toHaveText("已保存");
    expect((await mockState(page)).saved.at(-1)).toMatchObject({
      expectedIdentity: replacement,
      mode: { checked: { mtimeMs: 0, hash: "1".padStart(64, "e") } },
      content: edited + "新稿",
    });
  });

  test("SAF 改名分别迁移草稿和未完成写入，归档仍保留原位置与身份", async ({ page }) => {
    const vault = "content://provider/tree/rename-checkpoints";
    const relPath = "笔记.md";
    const nextPath = "手记.md";
    const content = "正文保留。";
    await installTauriMock(page, {
      vaultTree: {
        books: [],
        documents: [{ title: "笔记", fileName: relPath, relPath }],
        safActions: { [relPath]: ["rename"] },
      },
      chapters: { [relPath]: { content, encoding: "UTF-8", newline: "lf", bom: false } },
    });
    await chooseProvider(page, vault);
    for (const slot of ["archive", "pending", "draft"] as const) {
      await seedRecovery(page, { vaultPath: vault, relPath, slot, content: "版本 " + slot });
    }
    const original = await storedRecoveryLogs(page);
    expect(Object.keys(original)).toHaveLength(3);
    const oldIdentity = await providerIdentity(page, vault, relPath);
    const oldKey = vault + "\u0000" + relPath;
    const nextKey = vault + "\u0000" + nextPath;
    const archived = Object.keys(original).find((key) =>
      key.startsWith(oldKey + "\u0000archive-"),
    )!;
    const pending = "\u0000pending";
    await page.getByRole("button", { name: "笔记", exact: true }).click();
    const recovery = page.getByRole("dialog", { name: "发现未保存的恢复日志" });
    await recovery.getByRole("button", { name: "稍后处理" }).click();
    await page.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("button", { name: "重命名文档" }).click();
    const rename = page.getByRole("dialog", { name: "重命名", exact: true });
    await rename.getByLabel("文件名").fill("手记");
    await rename.getByRole("button", { name: "保存" }).click();
    await expect(rename).toHaveCount(0);
    const identity = await providerIdentity(page, vault, nextPath);
    expect(identity).not.toBe(oldIdentity);
    const rebound = { relPath: nextPath, providerIdentity: identity };
    expect(await storedRecoveryLogs(page)).toStrictEqual({
      [archived]: original[archived],
      [nextKey]: { ...original[oldKey], ...rebound },
      [nextKey + pending]: { ...original[oldKey + pending], ...rebound },
    });
    await expect(recovery).toBeVisible();
    await recovery.getByRole("button", { name: "稍后处理" }).click();
    await expect(page.locator(".lore-mobile-topbar-title")).toHaveText("手记");
    await expect(page.locator(".cm-content")).toContainText(content);
    const state = await mockState(page);
    expect(state.mutations).toHaveLength(1);
    expect(state.saved).toHaveLength(0);
    expect(state.calls).not.toContain("clear_recovery");
  });

  for (const phase of ["弹窗前", "确认期间"]) {
    test("SAF 普通文档" + phase + "被同名同内容替换，禁止将新文件改名", async ({ page }) => {
      const vault = "content://provider/tree/replaced-document";
      const relPath = "笔记.md";
      const content = "正文仍然相同。";
      await installTauriMock(page, {
        vaultTree: {
          books: [],
          documents: [{ title: "笔记", fileName: relPath, relPath }],
          safActions: { [relPath]: ["rename"] },
        },
        chapters: { [relPath]: { content, encoding: "UTF-8", newline: "lf", bom: false } },
      });
      await chooseProvider(page, vault);
      await page.getByRole("button", { name: "笔记", exact: true }).click();
      await expect(page.locator(".cm-content")).toContainText(content);
      const replace = async () => {
        await externalDelete(page, vault, relPath, false);
        await externalEdit(page, vault, relPath, content, false);
      };
      if (phase === "弹窗前") await replace();
      await page.getByRole("button", { name: "更多操作" }).click();
      await expect(page.getByRole("button", { name: "删除文档" })).toHaveCount(0);
      await page.getByRole("button", { name: "重命名文档" }).click();
      const dialog = page.getByRole("dialog", { name: "重命名", exact: true });
      if (phase === "确认期间") {
        await expect(dialog).toBeVisible();
        await replace();
        await dialog.getByLabel("文件名").fill("新名字");
        await dialog.getByRole("button", { name: "保存" }).click();
      }
      await expect(page.locator(".lore-error-banner")).toContainText("核对");
      await expect(dialog).toHaveCount(phase === "弹窗前" ? 0 : 1);
      if (phase === "确认期间") await dialog.getByRole("button", { name: "取消" }).click();
      await expect(page.locator(".lore-mobile-topbar-title")).toHaveText("笔记");
      await expect(page.locator(".cm-content")).toContainText(content);
      const state = await mockState(page);
      expect(state.calls).toContain("source_token");
      expect(state.mutations).toHaveLength(phase === "弹窗前" ? 0 : 1);
      expect(state.saved).toHaveLength(0);
    });
  }

  test("前台重扫更新干净的章节，组字时等待提交并保留冲突草稿", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await expect(page.getByRole("button", { name: "本机恢复中心" })).toHaveCount(0);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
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
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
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
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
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
    await page.getByRole("button", { name: "继续写作" }).click();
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
