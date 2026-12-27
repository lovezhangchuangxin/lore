import { expect, test } from "@playwright/test";

import { DEFAULT_VAULT_TREE, installTauriMock } from "./fixtures/tauri-mock";
import {
  failNextCommand,
  mockEmit,
  mockState,
  seedRecovery,
  setNextVault,
  mobileBooks,
} from "./helpers";

test.describe("移动端本机恢复中心", () => {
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
    await expect(mobileBooks(page)).toBeVisible();
    await expect(page.getByText(/新建书|导入|新建文档/)).toHaveCount(0);
    await page.getByRole("button", { name: "新建", exact: true }).click();
    await expect(page.getByRole("button", { name: "新建目录" })).toBeVisible();
    await expect(page.getByText(/导入|新建文档/)).toHaveCount(0);
    await mockEmit(page, "backButton");
    await page.getByRole("tab", { name: "文件" }).click();
    await expect(page.getByRole("button", { name: "示例书", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "新建", exact: true }).click();
    await expect(page.getByRole("button", { name: "新建目录" })).toBeVisible();
    await expect(page.getByText(/导入|新建文档|新建书/)).toHaveCount(0);
    await mockEmit(page, "backButton");
    await page.getByRole("tab", { name: "书架" }).click();
    await mobileBooks(page).click();
    await expect(page.getByRole("button", { name: /更多操作/ })).toHaveCount(0);
    await page.getByRole("button", { name: "书操作" }).click();
    await expect(page.getByText("新建文档", { exact: true })).toBeVisible();
    await expect(page.getByText(/导入|新建章节|新建卷|删除书|重命名|新建目录/)).toHaveCount(0);
    await mockEmit(page, "backButton");
    await page.getByRole("tab", { name: "资料" }).click();
    await expect(page.getByRole("button", { name: "新建文档", exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /导入|删除|重命名|新建目录|书操作/ }),
    ).toHaveCount(0);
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
    await expect(mobileBooks(page)).toBeVisible();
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
    const more = page.getByRole("button", { name: "书库更多操作" });
    await more.click();
    await expect(open).toBeInViewport({ ratio: 1 });
    await open.click();
    await expect(dialog).toContainText("失联的文档");
    await mockEmit(page, "backButton");
    await expect(dialog).toHaveCount(0);
    await expect(more).toBeFocused();
    expect((await mockState(page)).appExited).toBe(0);
  });
});
