import { expect, test, type Page } from "@playwright/test";

/**
 * Browser end-to-end test of the workbench with a mocked Tauri internals
 * object. The Rust side is covered by `cargo test`; here we exercise the UI,
 * HostBridge frame decoding, editor-kernel decorations and autosave flow in a
 * real Chromium engine.
 */

interface MockChapter {
  content: string;
  encoding: string;
  newline: "lf" | "crlf" | "cr";
  bom: boolean;
}

interface MockState {
  saved: Array<{
    vaultPath: string;
    relPath: string;
    content: string;
    expectedMtimeMs: number;
  }>;
  shown: number;
}

async function installTauriMock(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const chapters: Record<string, MockChapter> = {
      "示例书/正文/第1章 初入.md": {
        content: "# 第1章 初入\n\n**重要** 段落。\n\n正文第一行。",
        encoding: "UTF-8",
        newline: "lf",
        bom: false,
      },
      "示例书/正文/第2章 夜雨.md": {
        content: "# 第2章 夜雨\n\n旧编码的章节。",
        encoding: "GBK",
        newline: "crlf",
        bom: false,
      },
      "示例书/正文/第3章 输入法测试.md": {
        content: "# 输入法测试\n\n他推开门，屋里没有人。\n\n## 小节 一\n\n夜雨敲窗。",
        encoding: "UTF-8",
        newline: "lf",
        bom: false,
      },
    };
    const state: MockState = { saved: [], shown: 0 };
    (window as unknown as { __loreMock: MockState }).__loreMock = state;

    const encoder = new TextEncoder();
    const frame = (meta: Record<string, unknown>, content: string): ArrayBuffer => {
      const header = encoder.encode(JSON.stringify(meta));
      const body = encoder.encode(content);
      const out = new Uint8Array(4 + header.length + body.length);
      new DataView(out.buffer).setUint32(0, header.length, true);
      out.set(header, 4);
      out.set(body, 4 + header.length);
      return out.buffer;
    };

    const internals = {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: () => 0,
      unregisterCallback: () => undefined,
      convertFileSrc: (path: string) => path,
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        switch (cmd) {
          case "plugin:dialog|open":
            return "/mock/vault";
          case "plugin:window|show":
            state.shown += 1;
            return undefined;
          case "plugin:window|set_focus":
            return undefined;
          case "scan_vault":
            return {
              books: [
                {
                  name: "示例书",
                  relPath: "示例书",
                  chapters: [
                    {
                      title: "第1章 初入",
                      relPath: "示例书/正文/第1章 初入.md",
                      fileName: "第1章 初入.md",
                    },
                    {
                      title: "第2章 夜雨",
                      relPath: "示例书/正文/第2章 夜雨.md",
                      fileName: "第2章 夜雨.md",
                    },
                    {
                      title: "第3章 输入法测试",
                      relPath: "示例书/正文/第3章 输入法测试.md",
                      fileName: "第3章 输入法测试.md",
                    },
                  ],
                  volumes: [],
                },
              ],
            };
          case "open_chapter": {
            const chapter = chapters[String(args.relPath)];
            if (!chapter) {
              throw { code: "io", message: "chapter not found" };
            }
            return frame(
              {
                relPath: args.relPath,
                encoding: chapter.encoding,
                newline: chapter.newline,
                bom: chapter.bom,
                lossy: false,
                mtimeMs: 1000,
                hash: "hash-1",
              },
              chapter.content,
            );
          }
          case "save_chapter": {
            const saved = args as unknown as MockState["saved"][number];
            state.saved.push(saved);
            return { mtimeMs: 1000 + state.saved.length, hash: `hash-${state.saved.length + 1}` };
          }
          case "list_mods": {
            const response = await fetch("/mods/index.json");
            if (!response.ok) {
              throw { code: "io", message: "mods index not found" };
            }
            return await response.json();
          }
          case "read_mod_file": {
            const modId = String(args.modId);
            const version = String(args.version);
            const relativePath = String(args.relativePath);
            const response = await fetch(`/mods/${modId}/${version}/${relativePath}`);
            const contentType = response.headers.get("content-type") ?? "";
            if (!response.ok || !contentType.includes("javascript")) {
              throw { code: "io", message: `mod file not found: ${relativePath}` };
            }
            return await response.text();
          }
          default:
            throw new Error(`unhandled mock command: ${cmd}`);
        }
      },
    };
    (window as unknown as { __TAURI_INTERNALS__: typeof internals }).__TAURI_INTERNALS__ =
      internals;
  });
}

test("打开书库、编辑章节、自动保存与编码转换提示", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/");

  // Welcome screen → choose vault → book and chapters appear.
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  await expect(page.getByText("示例书", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "第1章 初入" })).toBeVisible();

  // Open the first chapter: WYSIWYG decorations hide markers and style text.
  await page.getByRole("button", { name: "第1章 初入" }).click();
  const content = page.locator(".cm-content");
  await expect(content).toBeVisible();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await expect(page.locator(".cm-strong")).toHaveText("重要");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");

  const firstRelPath = "示例书/正文/第1章 初入.md";
  const initial = "# 第1章 初入\n\n**重要** 段落。\n\n正文第一行。";

  // Type at the end; word count updates after the 150 ms debounce and the
  // chapter is saved two seconds after typing stops.
  await page.keyboard.type("新内容");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存", { timeout: 5000 });

  let saved = await page.evaluate(
    () => (window as unknown as { __loreMock: MockState }).__loreMock.saved,
  );
  expect(saved).toHaveLength(1);
  expect(saved[0]).toEqual({
    vaultPath: "/mock/vault",
    relPath: firstRelPath,
    content: `${initial}新内容`,
    expectedMtimeMs: 1000,
  });

  // Second chapter is GBK + CRLF: first save asks before converting to UTF-8/LF.
  await page.getByRole("button", { name: "第2章 夜雨" }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
  await expect(page.locator(".lore-status-badge")).toContainText("GBK / CRLF");

  await page.keyboard.type("改");
  await expect(page.getByRole("heading", { name: "保存前转换文件格式？" })).toBeVisible({
    timeout: 5000,
  });
  await page.getByRole("button", { name: "转换并保存" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await expect(page.locator(".lore-status-badge")).toHaveCount(0);

  saved = await page.evaluate(
    () => (window as unknown as { __loreMock: MockState }).__loreMock.saved,
  );
  expect(saved).toHaveLength(2);
  expect(saved[1]?.relPath).toBe("示例书/正文/第2章 夜雨.md");
  expect(saved[1]?.content).toBe("# 第2章 夜雨\n\n旧编码的章节。改");
  expect(saved[1]?.expectedMtimeMs).toBe(1000);
});

test("超大书默认折叠，侧栏其他书不会被挤出视野", async ({ page }) => {
  await page.addInitScript(() => {
    const internals = {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: () => 0,
      unregisterCallback: () => undefined,
      convertFileSrc: (path: string) => path,
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        switch (cmd) {
          case "plugin:dialog|open":
            return "/mock/vault";
          case "plugin:window|show":
          case "plugin:window|set_focus":
            return undefined;
          case "scan_vault":
            return {
              books: [
                {
                  name: "两千章目录",
                  relPath: "两千章目录",
                  chapters: Array.from({ length: 120 }, (_, index) => ({
                    title: `第${index + 1}章 故事`,
                    relPath: `两千章目录/正文/第${index + 1}章 故事.md`,
                    fileName: `第${index + 1}章 故事.md`,
                  })),
                  volumes: [],
                },
                { name: "示例书", relPath: "示例书", chapters: [], volumes: [] },
              ],
            };
          case "list_mods": {
            const response = await fetch("/mods/index.json");
            if (!response.ok) {
              throw { code: "io", message: "mods index not found" };
            }
            return await response.json();
          }
          case "read_mod_file": {
            const modId = String(args.modId);
            const version = String(args.version);
            const relativePath = String(args.relativePath);
            const response = await fetch(`/mods/${modId}/${version}/${relativePath}`);
            const contentType = response.headers.get("content-type") ?? "";
            if (!response.ok || !contentType.includes("javascript")) {
              throw { code: "io", message: `mod file not found: ${relativePath}` };
            }
            return await response.text();
          }
          default:
            throw new Error(`unhandled mock command: ${cmd}`);
        }
      },
    };
    (window as unknown as { __TAURI_INTERNALS__: typeof internals }).__TAURI_INTERNALS__ =
      internals;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();

  const largeBook = page.getByRole("button", { name: /两千章目录/ });
  await expect(largeBook).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "第1章 故事" })).toHaveCount(0);
  await expect(page.getByText("示例书", { exact: true })).toBeVisible();

  await largeBook.click();
  await expect(largeBook).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".lore-chapter-item")).toHaveCount(120);
});

test("输入法组字不会破坏章节装饰后的正文", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  await page.getByRole("button", { name: "第3章 输入法测试" }).click();

  const content = page.locator(".cm-content");
  await expect(content).toBeVisible();
  const targetLine = page.locator(".cm-line").filter({ hasText: "他推开门，屋里没有人。" });
  const lineBox = await targetLine.boundingBox();
  if (!lineBox) {
    throw new Error("target line is not visible");
  }
  await page.mouse.click(lineBox.x + lineBox.width - 16, lineBox.y + lineBox.height / 2);

  // Drive Chromium's real IME composition pipeline through CDP: preedit text
  // is replaced twice, then committed as a Chinese character. The cursor sits
  // before a `## ` heading and inline markers, where stale decoration offsets
  // used to corrupt the composed document.
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", {
    text: "t",
    selectionStart: 1,
    selectionEnd: 1,
  });
  await client.send("Input.imeSetComposition", {
    text: "tai",
    selectionStart: 3,
    selectionEnd: 3,
  });
  await client.send("Input.insertText", { text: "叹" });
  await client.detach();

  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as { __loreMock: MockState }).__loreMock.saved.length,
        ),
      { timeout: 5000 },
    )
    .toBe(1);

  const saved = await page.evaluate(
    () => (window as unknown as { __loreMock: MockState }).__loreMock.saved,
  );
  expect(saved[0]?.content).toBe(
    "# 输入法测试\n\n他推开门，屋里没有人。叹\n\n## 小节 一\n\n夜雨敲窗。",
  );
});

test("官方 Mod 通过 slot 注册状态栏与右侧面板，字数随编辑更新", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  await page.getByRole("button", { name: "第1章 初入" }).click();

  const modStatus = page.locator(".lore-mod-word-count-status");
  await expect(modStatus).toContainText("目标 ·");
  await page.getByRole("button", { name: "字数" }).click();
  const panel = page.getByRole("region", { name: "字数" });
  await expect(panel).toContainText("当前章节字数");
  const value = panel.locator(".lore-mod-word-count-value");
  const before = await value.textContent();

  await page.keyboard.type("新内容");
  await expect(value).not.toHaveText(before ?? "");
  await expect(modStatus).toContainText("目标 ·");
});

test("Mod 热重载清理旧注册且无重复", async ({ page }) => {
  await installTauriMock(page);
  let modReads = 0;
  await page.route("**/mods/@loreapp/mod-word-count/0.1.0/dist/index.js", async (route) => {
    modReads += 1;
    if (modReads <= 1) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const source = await response.text();
    await route.fulfill({
      response,
      body: source.replaceAll("目标 · ", "目标v2 · ").replaceAll("当前章节字数", "当前章节字数 v2"),
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  await page.getByRole("button", { name: "第1章 初入" }).click();
  const modStatus = page.locator(".lore-mod-word-count-status");
  await expect(modStatus).toContainText("目标 ·");

  await page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __loreWorkbench: { runtime: { kernel: { reloadMod(id: string): Promise<unknown> } } };
      }
    ).__loreWorkbench.runtime;
    return runtime.kernel.reloadMod("@loreapp/mod-word-count");
  });

  await expect(modStatus).toHaveCount(1);
  await expect(modStatus).toContainText("目标v2 ·");
  const owners = await page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __loreWorkbench: {
          runtime: {
            kernel: {
              ctx: {
                slots: { snapshot(name: string): Array<{ owner?: string }> };
              };
            };
          };
        };
      }
    ).__loreWorkbench.runtime;
    return {
      status: runtime.kernel.ctx.slots.snapshot("statusbar.items").map((entry) => entry.owner),
      panels: runtime.kernel.ctx.slots.snapshot("app.panels").map((entry) => entry.owner),
      mods: runtime.kernel
        .listMods()
        .map((mod: { id: string; status: string }) => [mod.id, mod.status]),
    };
  });
  expect(owners.status).toEqual(["@loreapp/mod-word-count"]);
  expect(owners.panels).toEqual(["@loreapp/mod-word-count"]);
  expect(owners.mods).toEqual([["@loreapp/mod-word-count", "active"]]);

  await page.getByRole("button", { name: "字数" }).click();
  await expect(page.getByRole("region", { name: "字数" })).toContainText("当前章节字数 v2");
});

test("原版模式保留官方 Mod，挂起并恢复第三方 Mod", async ({ page }) => {
  await installTauriMock(page);
  const communityScript = `globalThis.__LORE_MOD_LOADER__.register({
    id: "e2e-community",
    factory: (require) => {
      const { defineComponent, h } = require("vue");
      const Item = defineComponent({
        name: "CommunityStatus",
        setup: () => () => h("span", { class: "lore-e2e-community" }, "社区项"),
      });
      return {
        name: "e2e-community",
        inject: ["slots"],
        apply(ctx) {
          ctx.slots.register({
            name: "statusbar.items",
            id: "e2e-community",
            meta: { title: { "zh-CN": "社区" } },
            value: Item,
          });
        },
      };
    },
  });`;
  // Simulate a third-party Mod installed under appdata `mods/`: same catalog
  // and file-read path as official Mods, only `official: false` differs.
  await page.route("**/mods/index.json", async (route) => {
    const response = await route.fetch();
    const mods = (await response.json()) as unknown[];
    mods.push({
      id: "e2e-community",
      version: "1.0.0",
      official: false,
      packageJson: {
        name: "e2e-community",
        version: "1.0.0",
        lore: {
          mod: {
            displayName: { "zh-CN": "社区项" },
            engines: { lore: "^0.1.0" },
          },
        },
      },
    });
    await route.fulfill({
      status: response.status(),
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(mods),
    });
  });
  await page.route("**/mods/e2e-community/1.0.0/dist/index.js", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/javascript; charset=utf-8",
      body: communityScript,
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  await expect(page.locator(".lore-mod-word-count-status")).toContainText("目标 ·");
  await expect(page.locator(".lore-e2e-community")).toBeVisible();

  await page.evaluate(async () => {
    const runtime = (
      window as unknown as {
        __loreWorkbench: {
          runtime: { kernel: { setVanilla(enabled: boolean): Promise<unknown> } };
        };
      }
    ).__loreWorkbench.runtime;
    await runtime.kernel.setVanilla(true);
  });
  await expect(page.locator(".lore-e2e-community")).toHaveCount(0);
  await expect(page.locator(".lore-mod-word-count-status")).toContainText("目标 ·");

  await page.evaluate(async () => {
    const runtime = (
      window as unknown as {
        __loreWorkbench: {
          runtime: { kernel: { setVanilla(enabled: boolean): Promise<unknown> } };
        };
      }
    ).__loreWorkbench.runtime;
    await runtime.kernel.setVanilla(false);
  });
  await expect(page.locator(".lore-e2e-community")).toHaveCount(1);
  await expect(page.locator(".lore-mod-word-count-status")).toContainText("目标 ·");
});

test.describe("移动端外壳", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test("书架 → 书页面 → 章节页（阅读 / 写作切换与目录 sheet）", async ({ page }) => {
    await installTauriMock(page);
    await page.goto("/");
    await expect(page.locator(".lore-mobile")).toBeVisible();

    await page.getByRole("button", { name: "选择书库文件夹" }).click();
    await expect(page.getByRole("heading", { name: "书籍" })).toBeVisible();
    await expect(page.locator(".lore-mobile-book-card")).toHaveCount(1);

    await page.locator(".lore-mobile-book-card").click();
    await expect(page.getByRole("heading", { name: "目录" })).toBeVisible();
    await page.getByRole("button", { name: "继续写作" }).click();

    await expect(page.locator(".cm-content")).toBeVisible();
    await page.keyboard.type("新段落");
    await page.getByRole("button", { name: "切换到阅读模式" }).click();
    const reading = page.getByLabel("阅读模式");
    await expect(reading).toContainText("第1章 初入");
    await expect(reading).toContainText("新段落");
    await page.getByRole("button", { name: "切换到写作模式" }).click();
    await expect(page.locator(".cm-content")).toBeVisible();
    // Read/write toggle keeps the same EditorView, so undo history survives.
    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
    await expect(page.locator(".cm-content")).not.toContainText("新段落");

    await expect(page.locator(".lore-mod-word-count-status")).toContainText("目标 ·");
    await page.getByRole("button", { name: "辅助面板" }).click();
    const panelDialog = page.getByRole("dialog", { name: "辅助面板" });
    await expect(panelDialog).toContainText("当前章节字数");
    await panelDialog.getByRole("button", { name: "关闭辅助面板" }).click();
    await expect(panelDialog).toHaveCount(0);

    // Reading mode is remembered when switching chapters from the TOC.
    await page.getByRole("button", { name: "切换到阅读模式" }).click();
    await page.getByRole("button", { name: "目录" }).click();
    const sheet = page.getByRole("dialog", { name: "章节目录" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "第2章 夜雨" }).click();
    await expect(reading).toContainText("第2章 夜雨");
    await expect(page.getByRole("button", { name: "切换到写作模式" })).toBeVisible();
    await page.getByRole("button", { name: "切换到写作模式" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");

    await page.getByRole("button", { name: "返回书页面" }).click();
    await expect(page.getByRole("heading", { name: "目录" })).toBeVisible();
    await page.getByRole("button", { name: "返回书库" }).click();
    await expect(page.getByRole("heading", { name: "书籍" })).toBeVisible();
  });
});
