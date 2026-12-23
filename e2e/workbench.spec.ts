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
    expectedMtimeMs: number | null;
  }>;
  shown: number;
  /** When set, the next save is refused the way Rust refuses a stale mtime. */
  conflictNext: boolean;
  /** Path returned by the next folder picker call; `null` keeps the first vault. */
  nextVaultPath: string | null;
  /** Chapter paths `open_chapter` reports as missing, as if deleted outside the app. */
  deleted: string[];
}

interface MockScriptArgs {
  dialogue: MockChapter;
  long: MockChapter;
  longer: MockChapter;
  secondVault: string;
}

/** A second vault with the very same book layout, so relative paths collide. */
const SECOND_VAULT = "/mock/vault-copy";

const DIALOGUE_CHAPTER = {
  content: "# 第4章 对话\n\n“你来了。”他说，“坐下吧。”\n\n「好。」她答道。\n\n没有引号的一行。",
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
} as const;

const LONG_CHAPTER = {
  content: `# 第5章 长夜\n\n${Array.from(
    { length: 80 },
    (_, index) =>
      `第${index + 1}段。夜色像一层湿布，慢慢压在窗棂上，屋里只剩下笔尖划过纸面的声音。`,
  ).join("\n\n")}`,
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
} as const;

const LONG_CHAPTER_2 = {
  content: `# 第6章 再长\n\n${Array.from(
    { length: 120 },
    (_, index) =>
      `再长第${index + 1}段。窗外的雨没有停，屋里的人也没有再说话，只有灯芯偶尔响一声。`,
  ).join("\n\n")}`,
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
} as const;

async function installTauriMock(page: Page): Promise<void> {
  await page.addInitScript(
    ({ dialogue, long, longer, secondVault }: MockScriptArgs) => {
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
        "示例书/正文/第4章 对话.md": dialogue,
        "示例书/正文/第5章 长夜.md": long,
        "示例书/正文/第6章 再长.md": longer,
      };
      const state: MockState = {
        saved: [],
        shown: 0,
        conflictNext: false,
        nextVaultPath: null,
        deleted: [],
      };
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
              return state.nextVaultPath ?? "/mock/vault";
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
                      {
                        title: "第4章 对话",
                        relPath: "示例书/正文/第4章 对话.md",
                        fileName: "第4章 对话.md",
                      },
                      {
                        title: "第5章 长夜",
                        relPath: "示例书/正文/第5章 长夜.md",
                        fileName: "第5章 长夜.md",
                      },
                      {
                        title: "第6章 再长",
                        relPath: "示例书/正文/第6章 再长.md",
                        fileName: "第6章 再长.md",
                      },
                    ],
                    volumes: [],
                  },
                ],
              };
            case "open_chapter": {
              const chapter = chapters[String(args.relPath)];
              if (!chapter || state.deleted.includes(String(args.relPath))) {
                throw { code: "io", message: "chapter not found" };
              }
              // A slow disk: chapters listed in localStorage answer late, so
              // several opens can overlap. Kept outside `state` to survive a reload.
              const delays = JSON.parse(
                localStorage.getItem("__loreMockOpenDelays") ?? "{}",
              ) as Record<string, number>;
              const delay = delays[String(args.relPath)] ?? 0;
              if (delay > 0) {
                await new Promise((resolve) => setTimeout(resolve, delay));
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
                // The other vault's file under the same path has different text.
                args.vaultPath === secondVault
                  ? chapter.content.replace("正文第一行。", "另一个书库的同一章。")
                  : chapter.content,
              );
            }
            case "save_chapter": {
              const saved = args as unknown as MockState["saved"][number];
              state.saved.push(saved);
              if (state.conflictNext) {
                state.conflictNext = false;
                throw { code: "conflict", message: "file changed on disk" };
              }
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
    },
    {
      dialogue: DIALOGUE_CHAPTER,
      long: LONG_CHAPTER,
      longer: LONG_CHAPTER_2,
      secondVault: SECOND_VAULT,
    } as MockScriptArgs,
  );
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
  // Only word-count was reloaded (so it registers again, after dialogue);
  // neither Mod leaves a duplicate behind.
  expect(owners.status).toEqual(["@loreapp/mod-word-count", "@loreapp/mod-dialogue"]);
  expect(owners.panels).toEqual(["@loreapp/mod-word-count"]);
  expect(owners.mods).toEqual([
    ["@loreapp/mod-dialogue", "active"],
    ["@loreapp/mod-word-count", "active"],
  ]);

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

async function mockState(page: Page): Promise<MockState> {
  return page.evaluate(() => (window as unknown as { __loreMock: MockState }).__loreMock);
}

async function chooseMockVault(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  await expect(page.getByText("示例书", { exact: true })).toBeVisible();
}

function tab(page: Page, title: string) {
  return page.locator(".lore-tab").filter({ hasText: title });
}

function scrollTop(page: Page): Promise<number> {
  return page.locator(".cm-scroller").evaluate((el) => el.scrollTop);
}

function chapterLabel(relPath: string): string {
  return relPath.includes("第1章") ? "ch1" : "ch5";
}

test("注册了坏扩展或坏装饰来源的第三方 Mod 不影响编辑器", async ({ page }) => {
  await installTauriMock(page);
  const brokenScript = `globalThis.__LORE_MOD_LOADER__.register({
    id: "e2e-broken-editor",
    factory: (require) => {
      const { EditorView } = require("@codemirror/view");
      return {
        name: "e2e-broken-editor",
        inject: ["editor"],
        apply(ctx) {
          // Not something CodeMirror can load.
          ctx.editor.registerExtension({ notAnExtension: true });
          ctx.editor.registerExtension(EditorView.contentAttributes.of({ "data-e2e-ok": "1" }));
          // An async provider returns a promise.
          ctx.editor.registerDecoration(async () => []);
        },
      };
    },
  });`;
  await page.route("**/mods/index.json", async (route) => {
    const response = await route.fetch();
    const mods = (await response.json()) as unknown[];
    mods.push({
      id: "e2e-broken-editor",
      version: "1.0.0",
      official: false,
      packageJson: {
        name: "e2e-broken-editor",
        version: "1.0.0",
        lore: {
          mod: {
            displayName: { "zh-CN": "坏编辑器扩展" },
            engines: { lore: "^0.1.0" },
            permissions: ["editor"],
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
  await page.route("**/mods/e2e-broken-editor/1.0.0/dist/index.js", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/javascript; charset=utf-8",
      body: brokenScript,
    });
  });
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入" }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");

  // The unusable extension was dropped and reported for its Mod; the Mod's
  // usable registration still applies.
  await expect(page.locator(".cm-content[data-e2e-ok]")).toBeVisible();
  // Typing rebuilds decorations: the built-in chapter syntax survives the
  // provider that returns a promise.
  await page.keyboard.type("甲");
  await expect(page.locator(".cm-strong")).toHaveText("重要");
  await expect(page.locator(".cm-content")).toContainText("正文第一行。甲");

  const reports = await page.evaluate(() =>
    (
      window as unknown as {
        __loreWorkbench: {
          runtime: {
            errors: Array<{ modId: string | null; event?: string }>;
          };
        };
      }
    ).__loreWorkbench.runtime.errors.map((report) => [report.modId, report.event]),
  );
  expect(reports).toEqual([
    ["e2e-broken-editor", "editor.extension"],
    ["e2e-broken-editor", "editor.decoration"],
  ]);
});

test("对话分色 Mod 通过 ctx.editor 给对话着色，可开关，组字时保持稳定", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第4章 对话" }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第4章 对话");

  // Decorations come from the Mod; narration without quotes stays unmarked.
  const marks = page.locator(".cm-lore-dialogue");
  await expect(marks).toHaveText(["“你来了。”", "“坐下吧。”", "「好。」"]);
  await expect(
    page.locator(".cm-line").filter({ hasText: "没有引号的一行" }).locator(".cm-lore-dialogue"),
  ).toHaveCount(0);

  // The status-bar toggle drives the command, which invalidates the decorations.
  const toggle = page.locator(".lore-mod-dialogue-toggle");
  await expect(toggle).toHaveText("对话分色：开");
  await toggle.click();
  await expect(marks).toHaveCount(0);
  await expect(toggle).toHaveText("对话分色：关");
  await toggle.click();
  await expect(marks).toHaveCount(3);

  // Compose inside coloured dialogue: the Mod's marks are only mapped while
  // the IME composes and rebuilt after commit, so the text stays intact.
  const dialogue = marks.first();
  const box = await dialogue.boundingBox();
  if (!box) {
    throw new Error("dialogue mark is not visible");
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", { text: "t", selectionStart: 1, selectionEnd: 1 });
  await client.send("Input.imeSetComposition", { text: "tan", selectionStart: 3, selectionEnd: 3 });
  // Mid-composition the Mod's marks are only mapped, never dropped or rebuilt.
  await expect(marks).toHaveCount(3);
  await client.send("Input.insertText", { text: "叹" });
  await client.detach();

  await expect.poll(async () => (await mockState(page)).saved.length).toBe(1);
  const saved = (await mockState(page)).saved[0];
  expect(saved?.content.replace("叹", "")).toBe(DIALOGUE_CHAPTER.content);
  expect(saved?.content).toMatch(/“[^”]*叹[^”]*”/);
  await expect(marks.first()).toHaveText(/“[^”]*叹[^”]*”/);
  await expect(marks).toHaveCount(3);

  // Official Mods stay in vanilla mode; a hot reload leaves no duplicate marks or toggles.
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
  await expect(marks).toHaveCount(3);
  await page.evaluate(async () => {
    const runtime = (
      window as unknown as {
        __loreWorkbench: {
          runtime: {
            kernel: {
              setVanilla(enabled: boolean): Promise<unknown>;
              reloadMod(id: string): Promise<unknown>;
            };
          };
        };
      }
    ).__loreWorkbench.runtime;
    await runtime.kernel.setVanilla(false);
    await runtime.kernel.reloadMod("@loreapp/mod-dialogue");
  });
  await expect(marks).toHaveCount(3);
  await expect(toggle).toHaveCount(1);
  await expect(marks.first()).toHaveText(/“[^”]*叹[^”]*”/);
});

test("切换标签后各章保留自己的撤销记录和滚动位置", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";

  await page.getByRole("button", { name: "第1章 初入" }).click();
  await page.keyboard.type("甲");
  await page.getByRole("button", { name: "第5章 长夜" }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第5章 长夜");
  await page.keyboard.type("乙");
  // Let CodeMirror finish its scroll-to-cursor, then park mid-document.
  await page.waitForTimeout(300);
  await page.locator(".cm-scroller").evaluate((el) => {
    el.scrollTop = 1500;
  });
  await page.waitForTimeout(300);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(1000);
  const scrolled = await scrollTop(page);

  // Back in the first chapter, undo reverts only that chapter's edit.
  await tab(page, "第1章 初入").click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await page.keyboard.press(undoKey);
  await expect(page.locator(".cm-content")).not.toContainText("正文第一行。甲");
  await expect(page.locator(".cm-content")).toContainText("正文第一行。");

  // The long chapter kept its scroll position (CodeMirror only renders the
  // visible part, so check the offset first, then jump to the end for the text).
  await tab(page, "第5章 长夜").click();
  // The snapshot is applied on the next measure pass.
  await expect.poll(async () => Math.abs((await scrollTop(page)) - scrolled)).toBeLessThan(4);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
  await expect(page.locator(".cm-content")).toContainText("乙");
  await page.keyboard.press(undoKey);
  await expect(page.locator(".cm-content")).not.toContainText("乙");

  // The first chapter's undo did not touch the long one and vice versa; each
  // chapter was saved once, switching never re-saves.
  await tab(page, "第1章 初入").click();
  await expect(page.locator(".cm-content")).toContainText("正文第一行。");
  await expect(page.locator(".cm-content")).not.toContainText("正文第一行。甲");
  const state = await mockState(page);
  expect(
    state.saved.map((entry) => [chapterLabel(entry.relPath), entry.content.slice(-1)]),
  ).toEqual([
    ["ch1", "甲"],
    ["ch5", "乙"],
    ["ch1", "。"],
    ["ch5", "。"],
  ]);
});

test("保存冲突时可以覆盖磁盘或加载磁盘版本", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入" }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");

  // The file changed on disk after it was opened: autosave is refused and the
  // local text is kept.
  await page.evaluate(() => {
    (window as unknown as { __loreMock: MockState }).__loreMock.conflictNext = true;
  });
  await page.keyboard.type("本地修改");
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败");
  await expect(page.locator(".lore-status-save-error")).toContainText("外部修改");
  await expect(page.locator(".cm-content")).toContainText("本地修改");

  // When the file itself is gone (deleted outside the app), "Load from disk"
  // fails with a message; the local text and the conflict stay.
  await page.evaluate((relPath) => {
    (window as unknown as { __loreMock: MockState }).__loreMock.deleted.push(relPath);
  }, "示例书/正文/第1章 初入.md");
  await page.getByRole("button", { name: "加载磁盘版本" }).click();
  await expect(page.locator(".lore-error-banner")).toContainText("加载磁盘版本失败");
  await expect(page.locator(".cm-content")).toContainText("本地修改");
  await page.locator(".lore-error-banner .lore-link-button").click();
  await page.evaluate(() => {
    (window as unknown as { __loreMock: MockState }).__loreMock.deleted.length = 0;
  });

  // "Load from disk" discards the local edit.
  await page.getByRole("button", { name: "加载磁盘版本" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await expect(page.locator(".cm-content")).not.toContainText("本地修改");
  await expect(page.locator(".lore-status-save-error")).toHaveCount(0);

  // "Keep mine" writes without the on-disk change check.
  await page.evaluate(() => {
    (window as unknown as { __loreMock: MockState }).__loreMock.conflictNext = true;
  });
  await page.keyboard.type("再次修改");
  await expect(page.locator(".lore-status-save")).toHaveText("保存失败");
  await page.getByRole("button", { name: "覆盖磁盘" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await expect(page.locator(".cm-content")).toContainText("再次修改");

  const state = await mockState(page);
  expect(state.saved.map((entry) => [entry.content, entry.expectedMtimeMs])).toEqual([
    ["# 第1章 初入\n\n**重要** 段落。\n\n正文第一行。本地修改", 1000],
    ["# 第1章 初入\n\n**重要** 段落。\n\n正文第一行。再次修改", 1000],
    ["# 第1章 初入\n\n**重要** 段落。\n\n正文第一行。再次修改", null],
  ]);
});

test("重新打开应用后恢复上次的标签", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入" }).click();
  await page.getByRole("button", { name: "第2章 夜雨" }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(2);

  await page.reload();

  await expect(page.locator(".lore-tab")).toHaveCount(2);
  await expect(page.locator(".lore-tab.active")).toContainText("第2章 夜雨");
  await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
});

function setNextVault(page: Page, vaultPath: string): Promise<void> {
  return page.evaluate((path) => {
    (window as unknown as { __loreMock: MockState }).__loreMock.nextVaultPath = path;
  }, vaultPath);
}

/** Make `open_chapter` answer the given chapters `delay` ms late. */
function setOpenDelays(page: Page, delays: Record<string, number>): Promise<void> {
  return page.evaluate((value) => {
    localStorage.setItem("__loreMockOpenDelays", JSON.stringify(value));
  }, delays);
}

test("切换书库后同路径的章节是新书库的文件，切回后恢复原来的标签", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入" }).click();
  await page.getByRole("button", { name: "第5章 长夜" }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(2);

  // The other vault has the same book layout, so the same relative path is a
  // different file there.
  await setNextVault(page, SECOND_VAULT);
  await page.getByRole("button", { name: "切换书库" }).click();
  await expect(page.locator(".lore-topbar-path")).toHaveText(SECOND_VAULT);
  await expect(page.locator(".lore-tab")).toHaveCount(0);
  await page.getByRole("button", { name: "第1章 初入" }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  // What is on screen and what gets saved is the file the kernel just read,
  // not editor state left over from the first vault.
  await expect(page.locator(".cm-content")).toContainText("另一个书库的同一章");
  await page.keyboard.type("新");
  await expect.poll(async () => (await mockState(page)).saved.length).toBe(1);
  expect((await mockState(page)).saved[0]).toMatchObject({
    vaultPath: SECOND_VAULT,
    relPath: "示例书/正文/第1章 初入.md",
    content: "# 第1章 初入\n\n**重要** 段落。\n\n另一个书库的同一章。新",
  });

  // Back in the first vault: its session survived the switch, and the same
  // path shows that vault's own text again.
  await setNextVault(page, "/mock/vault");
  await page.getByRole("button", { name: "切换书库" }).click();
  await expect(page.locator(".lore-topbar-path")).toHaveText("/mock/vault");
  await expect(page.locator(".lore-tab")).toHaveCount(2);
  await expect(page.locator(".lore-tab.active")).toContainText("第5章 长夜");
  await tab(page, "第1章 初入").click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await expect(page.locator(".cm-content")).toContainText("正文第一行。");
  await expect(page.locator(".cm-content")).not.toContainText("另一个书库的同一章");
});

test("首次打开的章节从顶部开始显示", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第5章 长夜" }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第5章 长夜");
  await page.locator(".cm-scroller").evaluate((el) => {
    el.scrollTop = 1500;
  });
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(1000);

  // A chapter shown for the first time starts at its beginning, not where the
  // previous one happened to be scrolled to.
  await page.getByRole("button", { name: "第6章 再长" }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第6章 再长");
  await expect.poll(() => scrollTop(page)).toBe(0);
  await expect(page.locator(".cm-content")).toContainText("再长第1段");
});

test("连续点开几个章节时每个都打开成标签，最后点的是当前标签", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  // The first two files answer late, so the third chapter is on screen while
  // they are still loading.
  await setOpenDelays(page, {
    "示例书/正文/第1章 初入.md": 800,
    "示例书/正文/第3章 输入法测试.md": 800,
  });
  await page.getByRole("button", { name: "第1章 初入" }).click();
  await page.getByRole("button", { name: "第3章 输入法测试" }).click();
  await page.getByRole("button", { name: "第5章 长夜" }).click();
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

test("恢复上次标签期间点开的章节不会被抢走", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入" }).click();
  await page.getByRole("button", { name: "第5章 长夜" }).click();
  await expect(page.locator(".lore-tab")).toHaveCount(2);

  // Both stored tabs answer late after the relaunch, which leaves time to open
  // another chapter while the session is still coming back.
  await setOpenDelays(page, {
    "示例书/正文/第1章 初入.md": 1000,
    "示例书/正文/第5章 长夜.md": 1000,
  });
  await page.reload();
  await page.getByRole("button", { name: "第3章 输入法测试" }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("输入法测试");

  // The stored tabs come back in their stored order, behind the chosen one;
  // the stored active tab (第5章) does not take over when it arrives.
  await expect(page.locator(".lore-tab-title")).toHaveText(
    ["第1章 初入", "第5章 长夜", "第3章 输入法测试"],
    { timeout: 5000 },
  );
  await expect(page.locator(".lore-tab.active")).toContainText("第3章 输入法测试");
  await expect(page.locator(".cm-chapter-title")).toHaveText("输入法测试");
});

test("非 UTF-8 章节修改后可以不保存并关闭", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第2章 夜雨" }).click();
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
  await page.getByRole("button", { name: "第2章 夜雨" }).click();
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

  test("目录 sheet 的“已打开”里可以切换和关闭章节", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await page.locator(".lore-mobile-book-card").click();
    await page.getByRole("button", { name: "继续写作" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");

    await page.getByRole("button", { name: "目录", exact: true }).click();
    await page
      .getByRole("dialog", { name: "章节目录" })
      .getByRole("button", { name: "第2章 夜雨" })
      .click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");

    // Switching chapters keeps both tabs open; they are listed under "已打开".
    await page.getByRole("button", { name: "目录", exact: true }).click();
    await page
      .getByRole("dialog", { name: "章节目录" })
      .getByRole("button", { name: "已打开 2" })
      .click();
    const openList = page.getByRole("list", { name: "已打开章节" });
    await expect(openList.getByRole("button", { name: "第1章 初入", exact: true })).toBeVisible();
    await expect(openList.getByRole("button", { name: "第2章 夜雨", exact: true })).toBeVisible();

    // Closing a background tab leaves the current chapter on screen and closes
    // the sheet; reopening it stays on the "已打开" section.
    await openList.getByRole("button", { name: "关闭 第1章 初入" }).click();
    await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
    await page.getByRole("button", { name: "目录", exact: true }).click();
    const reopened = page.getByRole("dialog", { name: "已打开章节" });
    await expect(reopened.getByRole("button", { name: "第1章 初入", exact: true })).toHaveCount(0);
    await expect(reopened.getByRole("button", { name: "已打开 1" })).toBeVisible();

    // Closing the last tab returns to the library page.
    await reopened.getByRole("button", { name: "关闭 第2章 夜雨" }).click();
    await expect(page.getByRole("heading", { name: "书籍" })).toBeVisible();
    await expect(page.locator(".cm-content")).toHaveCount(0);
  });
});
