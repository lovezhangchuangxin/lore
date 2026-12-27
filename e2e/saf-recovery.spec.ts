import { expect, test, type Page } from "@playwright/test";

import {
  CHAPTER_PATHS,
  FIRST_CHAPTER_CONTENT,
  FIRST_VERSION,
  installTauriMock,
  type MockEmitter,
  type MockState,
} from "./fixtures/tauri-mock";
import {
  externalDelete,
  externalEdit,
  mockState,
  seedRecovery,
  setNextVault,
  storedRecoveryLogs,
} from "./helpers";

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

test.describe("SAF 检查点与文件操作", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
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
});
