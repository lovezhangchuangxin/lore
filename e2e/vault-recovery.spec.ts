import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  CHAPTER_PATHS,
  FIRST_VAULT,
  installTauriMock,
  interceptNextReply,
  type MockState,
} from "./fixtures/tauri-mock";
import {
  calledCommands,
  chooseMockVault,
  chooseSidebarMenu,
  failNextCommand,
  mockEmit,
  mockState,
  publishedText,
  seedRecovery,
  setNextVault,
  storedRecoveryLogs,
} from "./helpers";

const reviewKey = "lore.write-review.vault-mock-1";
const intactPlan = {
  from: CHAPTER_PATHS.first,
  to: "示例书/正文/新文件名.md",
  token: "a".repeat(64),
  message: "原名和关联数据完整。确认后保留原名并结束计划。",
};

async function openRecovery(page: Page, trigger = "书库恢复") {
  await page.getByRole("button", { name: trigger, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "书库恢复" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "关闭" })).toBeFocused();
  return dialog;
}

async function submitNewDocument(page: Page, title: string, mobile = false) {
  if (mobile) {
    await expect(page.getByRole("tab", { name: "文档", selected: true })).toBeVisible();
    await page.getByRole("button", { name: "新建文档", exact: true }).click();
  } else await chooseSidebarMenu(page, "新建", "新建文档");
  const dialog = page.getByRole("dialog", { name: "新建文档" });
  await dialog.getByLabel("文档名").fill(title);
  await dialog.getByRole("button", { name: "新建", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

async function reviewHint(page: Page) {
  return page.evaluate((key) => localStorage.getItem(key), reviewKey);
}

async function expectFocusWithin(dialog: Locator) {
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
}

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
      const logs = (window as unknown as { __loreMock: MockState }).__loreMock.recovery;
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

test("重启先只读展示改名计划，确认期间凭据过期需按新证据再次核对", async ({ page }) => {
  await installTauriMock(page, { pendingRename: intactPlan });
  await chooseMockVault(page);
  await page.reload();
  const notice = page.locator(".lore-review-notice");
  await expect(notice).toContainText("有未完成的改名");
  const dialog = await openRecovery(page, "前往核对");
  await expect(dialog).toContainText(intactPlan.from + " → " + intactPlan.to);
  await expect(dialog).toContainText(intactPlan.message);
  expect(await calledCommands(page)).not.toContain("reconcile_rename");
  const resolve = dialog.getByRole("button", { name: "按计划核对并完成恢复" });
  await page.evaluate(() => {
    const mock = (window as unknown as { __loreMock: MockState }).__loreMock;
    mock.pendingRename!.token = "b".repeat(64);
    mock.pendingRename!.message = "原名与草稿已重新核实。";
  });
  const release = await interceptNextReply(page, "reconcile_rename", { hold: true });
  await resolve.click();
  await expect(resolve).toBeDisabled();
  await release();
  await expect(dialog.getByRole("alert")).toContainText("核对凭据已过期");
  await expect(dialog).toContainText("原名与草稿已重新核实");
  await expect(notice).toBeVisible();
  expect((await calledCommands(page)).filter((name) => name === "reconcile_rename")).toHaveLength(
    1,
  );
  await expectFocusWithin(dialog);
  await resolve.click();
  await expect(dialog.getByRole("status")).toContainText("已核对改名结果");
  await expect(notice).toHaveCount(0);
  await expect(resolve).toHaveCount(0);
  const calls = await calledCommands(page);
  expect(calls.filter((name) => name === "reconcile_rename")).toHaveLength(2);
  expect(calls).not.toContain("mutate_vault");
  await page.reload();
  await expect(page.getByRole("button", { name: "第1章 初入", exact: true })).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(await calledCommands(page)).not.toContain("reconcile_rename");
});

test("无法核实的改名计划只能查看，不能强行继续或用普通确认略过", async ({ page }) => {
  await installTauriMock(page, {
    pendingRename: { from: null, to: null, token: null, message: "无法核实改名计划，原件已保留。" },
  });
  await page.goto("/");
  const hint = "1:plan:重命名";
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), {
    key: reviewKey,
    value: hint,
  });
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  const dialog = await openRecovery(page, "前往核对");
  await expect(dialog).toContainText("无法核实改名计划，原件已保留");
  await expect(dialog).toContainText("上次重命名未收到完整回执");
  await expect(dialog.getByRole("button", { name: /按计划核对|我已核对实际文件/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "重新核对列表" }).click();
  await expect(dialog).toContainText("未找到可列出的草稿");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "前往核对" })).toBeFocused();
  expect(await reviewHint(page)).toBe(hint);
  expect(await calledCommands(page)).not.toContain("reconcile_rename");
  expect(await calledCommands(page)).not.toContain("mutate_vault");
});

test("可归属但无法核对的改名计划二次确认后归档证据，解除路径暂停并保留正文", async ({ page }) => {
  const abandon = {
    from: null,
    to: null,
    token: null,
    message: "无法核实改名计划，已暂停本书库写入。",
    abandon: {
      token: "offer-token",
      message: "计划损坏，确认放弃会先把原始字节保留为证据，再结束未决状态。",
    },
  };
  await installTauriMock(page, { pendingRename: abandon });
  await chooseMockVault(page);
  const blocked = await page.evaluate(async () => {
    const { workbench } = (window as unknown as { __loreWorkbench: { runtime: any } })
      .__loreWorkbench.runtime;
    return workbench.createDocument(null, "放弃前新建");
  });
  expect(blocked).toBe(false);
  expect(await publishedText(page, "放弃前新建.md")).toBeUndefined();
  const dialog = await openRecovery(page, "前往核对");
  await expect(dialog).toContainText(abandon.message);
  expect(await calledCommands(page)).not.toContain("abandon_rename");
  const offer = dialog.getByRole("button", { name: "放弃未完成改名" });
  await expect(offer).toBeVisible();
  await offer.click();
  await expect(dialog).toContainText(abandon.abandon.message);
  await expect(dialog).toContainText("原始计划字节会先归档到本机证据目录");
  expect(await calledCommands(page)).not.toContain("abandon_rename");
  await dialog.getByRole("button", { name: "取消放弃" }).click();
  await expect(dialog.getByRole("button", { name: "确认放弃并保存证据" })).toHaveCount(0);
  await offer.click();
  await dialog.getByRole("button", { name: "确认放弃并保存证据" }).click();
  await expect(dialog.getByRole("status")).toContainText("已放弃未完成改名");
  const state = await mockState(page);
  expect(state.pendingRename).toBeNull();
  expect(state.renameAbandons).toHaveLength(1);
  const record = state.renameAbandons[0]!;
  expect(record).toMatchObject({
    source: "preparing.json",
    from: null,
    to: null,
    evidenceSha256: "b".repeat(64),
    evidenceBytes: 0,
  });
  await expect(dialog).toContainText(record.id);
  await expect(dialog).toContainText("已放弃的改名记录");
  await expect(dialog).toContainText(record.evidenceSha256);
  const calls = await calledCommands(page);
  expect(calls.filter((name) => name === "abandon_rename")).toHaveLength(1);
  expect(calls).toContain("list_rename_abandons");
  await dialog.getByRole("button", { name: "关闭" }).click();
  await expect(dialog).toHaveCount(0);
  await submitNewDocument(page, "放弃后新建");
  expect(await publishedText(page, "放弃后新建.md")).toBe("");
  const after = await mockState(page);
  expect(after.mutations).toEqual([
    { kind: "createDocument", parentRelPath: null, title: "放弃前新建" },
    { kind: "createDocument", parentRelPath: null, title: "放弃后新建" },
  ]);
});

test("来源不明或无放弃凭据的改名计划保留原件，不显示放弃入口也不解除路径暂停", async ({ page }) => {
  const plan = {
    from: null,
    to: null,
    token: null,
    message: "改名计划声明属于另一书库，无法确认归属，原件已保留。",
  };
  await installTauriMock(page, { pendingRename: plan });
  await chooseMockVault(page);
  const dialog = await openRecovery(page, "前往核对");
  await expect(dialog).toContainText(plan.message);
  await expect(dialog.getByRole("button", { name: "放弃未完成改名" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "关闭" }).click();
  const blocked = await page.evaluate(async () => {
    const { workbench } = (window as unknown as { __loreWorkbench: { runtime: any } })
      .__loreWorkbench.runtime;
    const ok = await workbench.createDocument(null, "不得新建");
    return { ok, error: workbench.errorMessage.value };
  });
  expect(blocked.ok).toBe(false);
  expect(blocked.error).toContain("无法核实改名计划");
  expect(await publishedText(page, "不得新建.md")).toBeUndefined();
  const state = await mockState(page);
  expect(state.pendingRename).toEqual(plan);
  expect(state.renameAbandons).toEqual([]);
  expect(await calledCommands(page)).not.toContain("abandon_rename");
});

test("新建回执丢失后重启不会重放，扫描或计划读取失败不能解除暂停", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await seedRecovery(page, { vaultPath: FIRST_VAULT, relPath: "旧稿.md", content: "仍能预览" });
  await interceptNextReply(page, "mutate_vault", { drop: true });
  await submitNewDocument(page, "已落盘");
  const notice = page.locator(".lore-review-notice");
  const document = page.locator(".lore-tree-doc").filter({ hasText: "已落盘" });
  await expect(document).toHaveCount(1);
  await expect(notice).toContainText("新建文档结果需要核对");
  await expect(page.getByRole("alert")).toContainText("未重复提交");
  const hint = await reviewHint(page);
  expect(hint).toMatch(/^1:[a-zA-Z0-9-]+:新建文档$/);
  expect((await mockState(page)).mutations).toEqual([
    { kind: "createDocument", parentRelPath: null, title: "已落盘" },
  ]);
  await page.reload();
  await expect(document).toHaveCount(1);
  await expect(notice).toContainText("上次新建文档未收到完整回执");
  await submitNewDocument(page, "禁止重复");
  expect(await calledCommands(page)).not.toContain("mutate_vault");
  const dialog = await openRecovery(page, "前往核对");
  const check = dialog.getByRole("button", { name: "我已核对实际文件" });
  await dialog.getByRole("button", { name: /旧稿.md/ }).click();
  await expect(dialog.locator("pre")).toHaveText("仍能预览");
  await expect(dialog.getByRole("button", { name: "另存为新文档" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  for (const [command, message] of [
    ["scan_vault", "列表刷新失败"],
    ["pending_rename", "读取改名计划失败"],
  ] as const) {
    await failNextCommand(page, command);
    await check.click();
    await expect(dialog.getByRole("alert")).toContainText(message);
    await expect(notice).toBeVisible();
    await expectFocusWithin(dialog);
    expect(await reviewHint(page)).toBe(hint);
    expect(await calledCommands(page)).not.toContain("mutate_vault");
  }
  await check.click();
  await expect(dialog.getByRole("status")).toContainText("未重复执行上次操作");
  await expect(notice).toHaveCount(0);
  await expect(check).toHaveCount(0);
  expect(await reviewHint(page)).toBeNull();
  expect(await calledCommands(page)).not.toContain("mutate_vault");
  await page.keyboard.press("Escape");
  await submitNewDocument(page, "另一个文档");
  await expect(page.locator(".lore-tab-title")).toHaveText("另一个文档");
  expect((await mockState(page)).mutations).toEqual([
    { kind: "createDocument", parentRelPath: null, title: "另一个文档" },
  ]);
  await expect(document).toHaveCount(1);
});

test("未知格式的写入提示重启仍保留，核对也不能覆盖或删除", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  const unknown = "v999:未知字段:请保留";
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), {
    key: reviewKey,
    value: unknown,
  });
  await page.reload();
  await expect(page.locator(".lore-review-notice")).toContainText("无法识别");
  const dialog = await openRecovery(page, "前往核对");
  await dialog.getByRole("button", { name: "我已核对实际文件" }).click();
  await expect(dialog.getByRole("alert")).toContainText("原件已保留");
  await page.keyboard.press("Escape");
  await submitNewDocument(page, "拒绝写入");
  expect(await reviewHint(page)).toBe(unknown);
  expect(await calledCommands(page)).not.toContain("mutate_vault");
});

test("新建提交后在回执返回之前重启，保留未确认提示且始终只有一份文件", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await chooseSidebarMenu(page, "新建", "新建文档");
  const prompt = page.getByRole("dialog", { name: "新建文档" });
  await prompt.getByLabel("文档名").fill("中断前的新稿");
  await interceptNextReply(page, "mutate_vault", { hold: true });
  await prompt.getByRole("button", { name: "新建", exact: true }).click();
  await expect(prompt.getByRole("button", { name: "处理中…" })).toBeDisabled();
  await expect.poll(() => publishedText(page, "中断前的新稿.md")).toBe("");
  const hint = await reviewHint(page);
  expect(hint).toContain("新建文档");
  await page.reload();
  await expect(page.locator(".lore-review-notice")).toContainText("上次新建文档未收到完整回执");
  await expect(page.locator(".lore-tree-doc").filter({ hasText: "中断前的新稿" })).toHaveCount(1);
  expect(await reviewHint(page)).toBe(hint);
  expect(await calledCommands(page)).not.toContain("mutate_vault");
});

test("新建已经提交但目录刷新失败，提示操作完成并只打开一次", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await failNextCommand(page, "scan_vault");
  await submitNewDocument(page, "唯一副本");
  await expect(page.getByRole("alert")).toContainText("新建文档已完成，列表刷新失败");
  await expect(page.locator(".lore-tab-title")).toHaveText("唯一副本");
  await expect(page.locator(".lore-review-notice")).toHaveCount(0);
  expect(await reviewHint(page)).toBeNull();
  expect((await calledCommands(page)).filter((cmd) => cmd === "mutate_vault")).toHaveLength(1);
  expect((await mockState(page)).opened).toBe(1);
  await page.reload();
  await expect(page.locator(".lore-tree-doc").filter({ hasText: "唯一副本" })).toHaveCount(1);
  await expect(page.locator(".lore-tab-title")).toHaveText("唯一副本");
  await expect(page.locator(".lore-review-notice")).toHaveCount(0);
  expect(await calledCommands(page)).not.toContain("mutate_vault");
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
    await page.getByRole("tab", { name: "文档" }).click();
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

test("无法核实的改名计划上仍可核对并完整另存长草稿，不新建或清除原有提示", async ({ page }) => {
  const plan = {
    from: "示例书/正文/旧章.md",
    to: "示例书/正文/新章.md",
    token: null,
    message: "无法核实改名计划，原件已保留。",
  };
  await installTauriMock(page, { pendingRename: plan });
  await page.goto("/");
  const hint = "1:plan:重命名";
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), {
    key: reviewKey,
    value: hint,
  });
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  await expect(page.getByText("示例书", { exact: true })).toBeVisible();
  const content = "字".repeat(8200) + "\n\n尾页必须完整写出。";
  await seedRecovery(page, { vaultPath: FIRST_VAULT, relPath: "长稿.md", content });
  const original = await storedRecoveryLogs(page);
  const dialog = await openRecovery(page, "前往核对");
  await expect(dialog).toContainText("无法核实改名计划，原件已保留");
  await expect(dialog).toContainText("恢复草稿仍可另存到新的名称");
  await dialog.getByRole("button", { name: /长稿.md/ }).click();
  await expect(dialog.getByText(/8192/)).toBeVisible();
  await dialog.getByLabel("新文档名").fill("完整另存");
  await dialog.getByRole("button", { name: "另存为新文档" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await publishedText(page, "完整另存.md")).toBe(content);
  expect(await reviewHint(page)).toBe(hint);
  expect(await storedRecoveryLogs(page)).toEqual(original);
  expect((await mockState(page)).mutations).toEqual([
    { kind: "saveDraftAs", id: expect.stringMatching(/^[0-9a-f]{64}$/), title: "完整另存" },
  ]);
  expect(await calledCommands(page)).not.toContain("clear_recovery");
});

test("已关闭窗口的迟到查询不会重新展示已完成的改名计划", async ({ page }) => {
  await installTauriMock(page, { pendingRename: intactPlan });
  await chooseMockVault(page);
  const release = await interceptNextReply(page, "pending_rename", { hold: true });
  const dialog = await openRecovery(page, "前往核对");
  await expect(dialog.getByRole("status")).toContainText("正在核对草稿");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await openRecovery(page, "前往核对");
  const resolve = dialog.getByRole("button", { name: "按计划核对并完成恢复" });
  await resolve.click();
  await expect(dialog.getByRole("status")).toContainText("已核对改名结果");
  await expect(resolve).toHaveCount(0);
  await release();
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
  await expect(page.locator(".lore-review-notice")).toHaveCount(0);
  await expect(resolve).toHaveCount(0);
  expect(
    (await calledCommands(page)).filter((command) => command === "reconcile_rename"),
  ).toHaveLength(1);
});

test("点击核对前提示已被另一窗口替换，旧确认不能清理新操作", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/");
  const setHint = (value: string) =>
    page.evaluate(({ key, hint }) => localStorage.setItem(key, hint), {
      key: reviewKey,
      hint: value,
    });
  await setHint("1:first:新建章节");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  const dialog = await openRecovery(page, "前往核对");
  await expect(dialog).toContainText("上次新建章节未收到完整回执");
  const later = "1:next:删除";
  await setHint(later);
  const check = dialog.getByRole("button", { name: "我已核对实际文件" });
  await check.click();
  await expect(dialog).toContainText("上次删除未收到完整回执");
  await expect(page.locator(".lore-review-notice")).toContainText("删除");
  expect(await reviewHint(page)).toBe(later);
  expect(await calledCommands(page)).not.toContain("mutate_vault");
  await check.click();
  await expect(dialog.getByRole("status")).toContainText("未重复执行上次操作");
  expect(await reviewHint(page)).toBeNull();
  expect(await calledCommands(page)).not.toContain("mutate_vault");
});
