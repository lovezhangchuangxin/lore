import { expect, test } from "@playwright/test";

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
  reviewKey,
  submitNewDocument,
} from "./fixtures/vault-recovery";
import {
  calledCommands,
  chooseMockVault,
  chooseSidebarMenu,
  failNextCommand,
  mockState,
  publishedText,
  seedRecovery,
  storedRecoveryLogs,
} from "./helpers";

const intactPlan = {
  from: CHAPTER_PATHS.first,
  to: "示例书/正文/新文件名.md",
  token: "a".repeat(64),
  message: "原名和关联数据完整。确认后保留原名并结束计划。",
};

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
    const mock = window.__loreMock;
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
    const { workbench } = window.__loreWorkbench.runtime;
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
    const { workbench } = window.__loreWorkbench.runtime;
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
