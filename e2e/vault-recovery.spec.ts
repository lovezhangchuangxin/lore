import { expect, test, type Locator } from "@playwright/test";

import {
  CHAPTER_PATHS,
  FIRST_VAULT,
  installTauriMock,
  interceptNextReply,
} from "./fixtures/tauri-mock";
import {
  expectFocusWithin,
  openRecovery,
  reviewHint,
  submitNewDocument,
} from "./fixtures/vault-recovery";
import {
  calledCommands,
  chooseMockVault,
  failNextCommand,
  mockEmit,
  mockState,
  publishedText,
  seedRecovery,
  setNextVault,
  storedRecoveryLogs,
} from "./helpers";

async function expectSheetWithinViewport(dialog: Locator) {
  await expect
    .poll(() =>
      dialog.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return (
          box.left >= 0 &&
          box.right <= innerWidth &&
          box.bottom <= innerHeight + 1 &&
          box.height <= Math.ceil(innerHeight * 0.74) &&
          el.scrollWidth <= el.clientWidth
        );
      }),
    )
    .toBe(true);
}

test("孤立草稿按字符截断预览，另存完整正文并保留原稿和其他设备的草稿", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  const prefix = "字".repeat(8191) + "🪶";
  const content = prefix + "\n\n尾页，不能截断。\n";
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: "原目录/遗稿.md",
    content,
    deviceName: "旧手机",
  });
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: CHAPTER_PATHS.first,
    content: "保留另一份",
  });
  const originals = await storedRecoveryLogs(page);
  const dialog = await openRecovery(page);
  await expect(dialog.getByRole("listitem")).toHaveCount(2);
  await expect(dialog.getByText("原稿版本一致")).toBeVisible();
  const search = dialog.getByRole("searchbox");
  await search.fill("旧手机");
  await expect(dialog.getByRole("listitem")).toHaveCount(1);
  expect(await calledCommands(page)).not.toContain("inspect_draft");
  const row = dialog.getByRole("button", { name: /遗稿.md.*找不到原稿/ });
  await row.click();
  const back = dialog.getByRole("button", { name: "返回列表" });
  await expect(back).toBeFocused();
  await expect(dialog.getByText(/8192/)).toBeVisible();
  expect(await dialog.locator("pre").textContent()).toBe(prefix);
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await expect(search).toHaveValue("旧手机");
  await row.click();
  const title = dialog.getByLabel("新文档名");
  await expect(title).toHaveValue("遗稿（恢复）");
  await title.fill("核对副本");
  const submit = dialog.getByRole("button", { name: "另存为新文档" });
  await title.dispatchEvent("compositionstart");
  await title.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await expect(submit).toBeDisabled();
  await expect(title).toBeFocused();
  expect(await calledCommands(page)).not.toContain("mutate_vault");
  await title.dispatchEvent("compositionend", { data: "本" });
  await submit.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".lore-tab-title")).toHaveText("核对副本");
  expect(await publishedText(page, "核对副本.md")).toBe(content);
  expect(await storedRecoveryLogs(page)).toEqual(originals);
  const state = await mockState(page);
  expect(state.mutations).toEqual([
    { kind: "saveDraftAs", id: expect.stringMatching(/^[0-9a-f]{64}$/), title: "核对副本" },
  ]);
  expect(state.calls).not.toContain("clear_recovery");
  expect(state.saved).toHaveLength(0);
});

test("列表和预览中的选择都绑定原件，同路径草稿被改写后须重新核对", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await seedRecovery(page, { vaultPath: FIRST_VAULT, relPath: "外稿.md", content: "首版" });
  const replace = (content: string) =>
    page.evaluate((next) => {
      const logs = window.__loreMock.recovery;
      Object.values(logs)[0]!.content = next;
      localStorage.setItem("__loreMockRecovery", JSON.stringify(logs));
    }, content);
  const dialog = await openRecovery(page);
  const row = dialog.getByRole("button", { name: /外稿.md/ });
  await expect(row).toBeVisible();
  await replace("第二版");
  await row.click();
  await expect(dialog.getByRole("alert")).toContainText("恢复记录已变化");
  await expect(dialog.locator("pre")).toHaveCount(0);
  const reload = async () => {
    await dialog.getByRole("button", { name: "返回列表" }).click();
    await dialog.getByRole("button", { name: "重新核对列表" }).click();
    await row.click();
  };
  await reload();
  await expect(dialog.locator("pre")).toHaveText("第二版");
  await replace("第三版");
  const submit = dialog.getByRole("button", { name: "另存为新文档" });
  const release = await interceptNextReply(page, "mutate_vault", { hold: true });
  await submit.click();
  await expect(submit).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog.locator("pre")).toHaveText("第二版");
  await release();
  await expect(dialog.getByRole("alert")).toContainText("恢复记录已变化");
  await expectFocusWithin(dialog);
  expect(await publishedText(page, "外稿（恢复）.md")).toBeUndefined();
  expect(await reviewHint(page)).toBeNull();
  await reload();
  await expect(dialog.locator("pre")).toHaveText("第三版");
  await submit.click();
  await expect(dialog).toHaveCount(0);
  expect(await publishedText(page, "外稿（恢复）.md")).toBe("第三版");
  expect(Object.values(await storedRecoveryLogs(page)).map((log) => log.content)).toEqual([
    "第三版",
  ]);
});

test("只有失效或找不到原稿的草稿可确认删除，删除不动原稿和其他草稿", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: "原目录/旧稿.md",
    content: "旧的孤立草稿",
  });
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: CHAPTER_PATHS.first,
    content: "当前草稿",
  });
  const before = await storedRecoveryLogs(page);
  const dialog = await openRecovery(page);
  await dialog.getByRole("button", { name: /第1章 初入/ }).click();
  await expect(dialog.locator("pre")).toHaveText("当前草稿");
  await expect(dialog.getByRole("button", { name: "删除这份草稿" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "返回列表" }).click();

  await dialog.getByRole("button", { name: /旧稿.md/ }).click();
  await expect(dialog.locator("pre")).toHaveText("旧的孤立草稿");
  const danger = dialog.getByRole("button", { name: "删除这份草稿" });
  await danger.click();
  await expect(dialog.getByRole("alert")).toContainText("无法恢复");
  await dialog.getByRole("button", { name: "取消删除" }).click();
  await expect(danger).toBeVisible();
  await expect(dialog.locator("pre")).toHaveText("旧的孤立草稿");

  await danger.click();
  await dialog.getByRole("button", { name: "确认删除草稿" }).click();
  await expect(dialog.getByRole("status")).toContainText("已删除这份草稿");
  await expect(dialog.getByRole("listitem")).toHaveCount(1);
  const after = await storedRecoveryLogs(page);
  expect(Object.keys(after)).toEqual(
    Object.keys(before).filter((key) => key.includes(CHAPTER_PATHS.first)),
  );
  const state = await mockState(page);
  expect(state.mutations).toEqual([
    {
      kind: "discardDraft",
      id: expect.stringMatching(/^[0-9a-f]{64}$/),
      draftRelPath: "原目录/旧稿.md",
    },
  ]);
  expect(state.calls).not.toContain("clear_recovery");
  expect(await publishedText(page, "原目录/旧稿.md")).toBeUndefined();
});

test("迟到的预览不会替换新选择，另存仅提交当前记录", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  for (const name of ["甲", "乙"]) {
    await seedRecovery(page, {
      vaultPath: FIRST_VAULT,
      relPath: name + ".md",
      content: name + "的内容",
    });
  }
  const dialog = await openRecovery(page);
  const release = await interceptNextReply(page, "inspect_draft", { hold: true });
  await dialog.getByRole("button", { name: /甲.md/ }).click();
  await expect(dialog.getByRole("status")).toContainText("正在读取草稿");
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: /乙.md/ }).click();
  await expect(dialog.locator("pre")).toHaveText("乙的内容");
  await release();
  await expect(dialog.getByLabel("新文档名")).toHaveValue("乙（恢复）");
  await dialog.getByRole("button", { name: "另存为新文档" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await publishedText(page, "乙（恢复）.md")).toBe("乙的内容");
  expect((await mockState(page)).mutations).toHaveLength(1);
});

test("未知格式只显示位置，不读取正文、不另存、不清理，损坏草稿不妨碍正常记录", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await seedRecovery(page, {
    vaultPath: FIRST_VAULT,
    relPath: CHAPTER_PATHS.first,
    version: 999,
    content: "不应当作正文解析",
  });
  await seedRecovery(page, { vaultPath: FIRST_VAULT, relPath: "旁稿.md", content: "正常草稿" });
  const originals = await storedRecoveryLogs(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".lore-status-recovery-error")).toContainText("原件已保留");
  await expect(page.getByRole("dialog", { name: "发现未保存的恢复日志" })).toHaveCount(0);
  const dialog = await openRecovery(page);
  const unknown = dialog.getByRole("button", { name: /无法识别/ });
  await expect(unknown).toContainText(".json");
  await unknown.click();
  await expect(dialog.getByRole("alert")).toContainText("原件已保留");
  await expect(dialog).toContainText(".json");
  await expect(dialog).not.toContainText("不应当作正文解析");
  await expect(dialog.locator("pre, form")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(unknown).toBeFocused();
  await dialog.getByRole("button", { name: /旁稿/ }).click();
  await expect(dialog.locator("pre")).toHaveText("正常草稿");
  await dialog.getByRole("button", { name: "关闭" }).click();
  await expect(page.getByRole("button", { name: "书库恢复" })).toBeFocused();
  expect(await storedRecoveryLogs(page)).toEqual(originals);
  expect(await calledCommands(page)).not.toContain("mutate_vault");
  expect(await calledCommands(page)).not.toContain("clear_recovery");
});

test.describe("手机恢复入口", () => {
  test.use({
    viewport: { width: 320, height: 640 },
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test("书库恢复窄屏列表按需展开，筛选和返回恢复焦点，长稿可直接另存", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    const path = "原目录/" + "long-document-".repeat(9) + "结尾.md";
    const content = "段落正文\n".repeat(1800) + "最后一行";
    for (let i = 0; i < 40; ++i) {
      await seedRecovery(page, {
        vaultPath: FIRST_VAULT,
        relPath: "草稿" + i + ".md",
        content: "摘要" + i,
      });
    }
    await seedRecovery(page, { vaultPath: FIRST_VAULT, relPath: path, content, savedAtMs: 1 });
    const trigger = page.getByRole("button", { name: "书库更多操作", exact: true });
    await expect(trigger).toBeInViewport({ ratio: 1 });
    await trigger.click();
    await expect(page.getByRole("button", { name: "书库恢复", exact: true })).toBeInViewport({
      ratio: 1,
    });
    const dialog = await openRecovery(page);
    const rows = dialog.getByRole("listitem");
    await expect(rows).toHaveCount(40);
    const more = dialog.getByRole("button", { name: "显示更多草稿" });
    await more.click();
    await expect(rows).toHaveCount(41);
    expect(await calledCommands(page)).not.toContain("inspect_draft");
    const search = dialog.getByRole("searchbox");
    await search.fill("结尾");
    await expect(rows).toHaveCount(1);
    const row = dialog.getByRole("button", { name: /结尾.md/ });
    await expectSheetWithinViewport(dialog);
    await row.click();
    await expect(dialog.getByRole("button", { name: "返回列表" })).toBeFocused();
    const submit = dialog.getByRole("button", { name: "另存为新文档" });
    await expect(submit).toBeEnabled();
    await expectSheetWithinViewport(dialog);
    await page.keyboard.press("Shift+Tab");
    await expect(submit).toBeFocused();
    await expect(submit).toBeInViewport();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "返回列表" })).toBeFocused();
    await mockEmit(page, "backButton");
    await expect(dialog.locator("pre")).toHaveCount(0);
    await expect(search).toHaveValue("结尾");
    await expect(row).toBeFocused();
    await mockEmit(page, "backButton");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect((await mockState(page)).appExited).toBe(0);
    await trigger.click();
    await openRecovery(page);
    await search.fill("结尾");
    await row.click();
    await dialog.getByLabel("新文档名").fill("手机副本");
    await submit.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".lore-mobile-topbar-title")).toHaveText("手机副本");
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
    expect(await publishedText(page, "手机副本.md")).toBe(content);
    expect(Object.values(await storedRecoveryLogs(page))).toHaveLength(41);
    await mockEmit(page, "backButton");
    await expect(page.locator(".lore-mobile-row").filter({ hasText: "手机副本" })).toHaveCount(1);
    const state = await mockState(page);
    expect(state.appExited).toBe(0);
    expect(state.mutations).toHaveLength(1);
    expect(state.calls).not.toContain("clear_recovery");
  });

  test("另存丢失回执后退回列表暂停提交，重启后核对一次即可解除", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await seedRecovery(page, {
      vaultPath: FIRST_VAULT,
      relPath: "失联.md",
      content: "仍可核对原件",
    });
    const original = await storedRecoveryLogs(page);
    await page.getByRole("button", { name: "书库更多操作" }).click();
    const dialog = await openRecovery(page);
    await dialog.getByRole("button", { name: /失联.md/ }).click();
    await dialog.getByLabel("新文档名").fill("独立副本");
    const release = await interceptNextReply(page, "mutate_vault", { hold: true, drop: true });
    const submit = dialog.getByRole("button", { name: "另存为新文档" });
    await submit.click();
    await expect(submit).toBeDisabled();
    await mockEmit(page, "backButton");
    await expect(dialog.locator("pre")).toHaveText("仍可核对原件");
    expect(await publishedText(page, "独立副本.md")).toBe("仍可核对原件");
    await release();
    await expect(dialog).toContainText("草稿另存结果需要核对");
    await expect(dialog.locator("pre")).toHaveCount(0);
    await expectFocusWithin(dialog);
    expect(await publishedText(page, "独立副本.md")).toBe("仍可核对原件");
    expect((await mockState(page)).mutations).toHaveLength(1);
    const notice = page.locator(".lore-review-notice");
    await mockEmit(page, "backButton");
    await expect(dialog).toHaveCount(0);
    await expect(notice).toContainText("草稿另存结果需要核对");
    await expect(notice.getByRole("button", { name: "前往核对" })).toBeInViewport({ ratio: 1 });
    await page.reload();
    await expect(notice).toContainText("上次草稿另存未收到完整回执");
    await page.getByRole("tab", { name: "文件" }).click();
    await expect(page.locator(".lore-mobile-row").filter({ hasText: "独立副本" })).toHaveCount(1);
    await openRecovery(page, "前往核对");
    await expectSheetWithinViewport(dialog);
    await dialog.getByRole("button", { name: "我已核对实际文件" }).click();
    await expect(dialog.getByRole("status")).toContainText("未重复执行");
    await expect(notice).toHaveCount(0);
    await mockEmit(page, "backButton");
    await expect(dialog).toHaveCount(0);
    expect(await storedRecoveryLogs(page)).toEqual(original);
    expect(await calledCommands(page)).not.toContain("mutate_vault");
    expect((await mockState(page)).appExited).toBe(0);
  });

  test("SAF 未收到新建回执时可进入本机恢复中心，核对失败仍暂停，返回不退出", async ({ page }) => {
    await installTauriMock(page, {
      vaultTree: { books: [], safActions: { "": ["new-document"] } },
    });
    await page.addInitScript(() => {
      Object.assign(window, { __LORE_SAF_RECOVERY__: true });
    });
    await page.goto("/");
    await setNextVault(page, "content://provider/tree/review");
    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    await interceptNextReply(page, "mutate_vault", { drop: true });
    await submitNewDocument(page, "SAF 副本", true);
    const notice = page.locator(".lore-review-notice");
    await expect(notice).toContainText("新建文档结果需要核对");
    await page.getByRole("button", { name: "书库更多操作" }).click();
    await expect(page.getByRole("button", { name: "本机恢复中心", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "书库恢复", exact: true })).toHaveCount(0);
    await mockEmit(page, "backButton");
    const open = notice.getByRole("button", { name: "查看本机记录" });
    const check = notice.getByRole("button", { name: "我已核对实际文件" });
    await expect(open).toBeInViewport({ ratio: 1 });
    await expect(check).toBeInViewport({ ratio: 1 });
    expect(await notice.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await open.click();
    const recovery = page.getByRole("dialog", { name: "本机恢复中心" });
    await expect(recovery).toBeVisible();
    await mockEmit(page, "backButton");
    await expect(recovery).toHaveCount(0);
    await expect(open).toBeFocused();
    await failNextCommand(page, "scan_vault");
    await check.click();
    await expect(page.getByRole("alert")).toContainText("列表刷新失败");
    await expect(notice).toBeVisible();
    await check.click();
    await expect(notice).toHaveCount(0);
    await expect(page.locator(".lore-mobile-row").filter({ hasText: "SAF 副本" })).toHaveCount(1);
    const state = await mockState(page);
    expect(state.mutations).toHaveLength(1);
    expect(state.calls).not.toContain("list_drafts");
    expect(state.calls).not.toContain("pending_rename");
    expect(state.appExited).toBe(0);
  });
});
