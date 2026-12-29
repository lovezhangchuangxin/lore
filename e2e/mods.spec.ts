import { expect, test, type Page } from "@playwright/test";

import {
  DIALOGUE_CHAPTER,
  FIRST_CHAPTER_CONTENT,
  FIRST_VAULT,
  installTauriMock,
} from "./fixtures/tauri-mock";
import {
  chooseMockVault,
  listedMods,
  mobileBooks,
  mockEmit,
  mockState,
  reloadMod,
  runtimeErrors,
  setVanilla,
  slotOwners,
} from "./helpers";

interface TestMod {
  readonly id: string;
  readonly version: string;
  readonly packageJson: Record<string, unknown>;
  readonly script: string;
}

const installedMods = new WeakMap<Page, TestMod[]>();

/** Add a third-party Mod to the dev server catalog and serve its entry script. */
async function installTestMod(page: Page, mod: TestMod): Promise<void> {
  let catalog = installedMods.get(page);
  if (catalog === undefined) {
    catalog = [];
    installedMods.set(page, catalog);
    const mods = catalog;
    await page.route("**/mods/index.json", async (route) => {
      const response = await route.fetch();
      const list = (await response.json()) as unknown[];
      for (const entry of mods) {
        list.push({
          id: entry.id,
          version: entry.version,
          official: false,
          packageJson: entry.packageJson,
        });
      }
      await route.fulfill({
        status: response.status(),
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify(list),
      });
    });
  }
  catalog.push(mod);
  const { id, version, script } = mod;
  await page.route(`**/mods/${id}/${version}/dist/index.js`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/javascript; charset=utf-8",
      body: script,
    });
  });
}

test("官方 Mod 通过 slot 注册状态栏与右侧面板，字数随编辑更新", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();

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
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  const modStatus = page.locator(".lore-mod-word-count-status");
  await expect(modStatus).toContainText("目标 ·");

  await reloadMod(page, "@loreapp/mod-word-count");

  await expect(modStatus).toHaveCount(1);
  await expect(modStatus).toContainText("目标v2 ·");
  // Only word-count was reloaded (so it registers again, after dialogue);
  // neither Mod leaves a duplicate behind.
  expect(await slotOwners(page, "statusbar.items")).toEqual([
    "@loreapp/mod-word-count",
    "@loreapp/mod-dialogue",
  ]);
  expect(await slotOwners(page, "app.panels")).toEqual([
    null,
    "@loreapp/mod-word-count",
    "@loreapp/mod-preview",
  ]);
  expect(await listedMods(page)).toEqual([
    ["@loreapp/mod-dialogue", "active"],
    ["@loreapp/mod-preview", "active"],
    ["@loreapp/mod-word-count", "active"],
  ]);

  await page.getByRole("button", { name: "字数" }).click();
  await expect(page.getByRole("region", { name: "字数" })).toContainText("当前章节字数 v2");
});

test("原版模式保留官方 Mod，挂起并恢复第三方 Mod", async ({ page }) => {
  await installTauriMock(page);
  await installTestMod(page, {
    id: "e2e-community",
    version: "1.0.0",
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
    script: `globalThis.__LORE_MOD_LOADER__.register({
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
    });`,
  });
  // Simulate a third-party Mod installed under appdata `mods/`: same catalog
  // and file-read path as official Mods, only `official: false` differs.
  await chooseMockVault(page);
  await expect(page.locator(".lore-mod-word-count-status")).toContainText("目标 ·");
  await expect(page.locator(".lore-e2e-community")).toBeVisible();

  await setVanilla(page, true);
  await expect(page.locator(".lore-e2e-community")).toHaveCount(0);
  await expect(page.locator(".lore-mod-word-count-status")).toContainText("目标 ·");

  await setVanilla(page, false);
  await expect(page.locator(".lore-e2e-community")).toHaveCount(1);
  await expect(page.locator(".lore-mod-word-count-status")).toContainText("目标 ·");
});

test.describe("移动端书库 Mod", () => {
  test.use({
    userAgent: "Android 14",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 360, height: 740 },
  });

  test("两栏共享书库区块，更多操作保留顶栏扩展与辅助面板", async ({ page }) => {
    await installTauriMock(page);
    await installTestMod(page, {
      id: "e2e-library",
      version: "1.0.0",
      packageJson: {
        name: "e2e-library",
        version: "1.0.0",
        lore: { mod: { displayName: { "zh-CN": "书库扩展" }, engines: { lore: "^0.1.0" } } },
      },
      script: `globalThis.__LORE_MOD_LOADER__.register({
        id: "e2e-library",
        factory: (require) => {
          const { h, ref } = require("vue");
          const count = ref(0);
          return {
            name: "e2e-library", inject: ["slots"],
            apply(ctx) {
              ctx.slots.register({ name: "library.page.sections", id: "library-section",
                value: ({ vaultPath }) => h("p", { class: "test-library" }, vaultPath + " · " + count.value) });
              ctx.slots.register({ name: "book.page.sections", id: "book-section",
                value: ({ bookRelPath, bookName }) => h("p", { class: "test-book" }, bookRelPath + " · " + bookName) });
              ctx.slots.register({ name: "shell.topbar.actions", id: "library-action",
                value: ({ shell }) => h("button", { onClick: () => count.value++ }, "书库扩展 " + shell) });
            },
          };
        },
      });`,
    });
    await chooseMockVault(page);
    const section = page.locator("main .test-library");
    await expect(section).toHaveText(FIRST_VAULT + " · 0");
    await page.getByRole("tab", { name: "文件" }).tap();
    const more = page.getByRole("button", { name: "书库更多操作" });
    await more.tap();
    const action = page.getByRole("dialog").getByRole("button", { name: "书库扩展 mobile" });
    await action.tap();
    await expect(section).toHaveText(FIRST_VAULT + " · 1");
    await setVanilla(page, true);
    await expect(section).toHaveCount(0);
    await expect(action).toHaveCount(0);
    await setVanilla(page, false);
    await expect(section).toHaveCount(1);
    await expect(action).toHaveCount(1);
    await page.getByRole("button", { name: "辅助面板" }).tap();
    await expect(page.getByRole("dialog", { name: "辅助面板" })).toContainText("当前章节字数");
    await mockEmit(page, "backButton");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(more).toBeFocused();
    await page.getByRole("button", { name: "示例书", exact: true }).tap();
    const bookSection = page.locator("main .test-book");
    await expect(page.getByRole("tab", { name: "资料", selected: true })).toBeVisible();
    await expect(bookSection).toHaveText("示例书 · 示例书");
    await page.getByRole("tab", { name: "正文" }).tap();
    await expect(bookSection).toHaveCount(1);
    await setVanilla(page, true);
    await expect(bookSection).toHaveCount(0);
    await setVanilla(page, false);
    await expect(bookSection).toHaveCount(1);
    expect(await runtimeErrors(page)).toEqual([]);
  });
});

test.describe("Android EditContext", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test("停用只读 Mod 后自动保存末次选词，重新启用时丢弃未确认的拼音", async ({ page }) => {
    await installTauriMock(page);
    await installTestMod(page, {
      id: "e2e-readonly",
      version: "1.0.0",
      packageJson: {
        name: "e2e-readonly",
        version: "1.0.0",
        lore: {
          mod: {
            displayName: { "zh-CN": "只读" },
            engines: { lore: "^0.1.0" },
            permissions: ["editor"],
          },
        },
      },
      script: `globalThis.__LORE_MOD_LOADER__.register({
        id: "e2e-readonly",
        factory: (require) => ({
          name: "e2e-readonly",
          inject: ["editor"],
          apply(ctx) {
            const { EditorView } = require("@codemirror/view");
            ctx.editor.registerExtension(EditorView.editable.of(false));
          },
        }),
      });`,
    });
    await chooseMockVault(page);
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
    await page.getByRole("button", { name: "切换到编辑模式" }).click();
    const content = page.locator(".cm-content");
    await expect(content).toHaveAttribute("contenteditable", "false");
    await expect(content).toHaveJSProperty("editContext", null);
    const original = await content.elementHandle();
    await setVanilla(page, true);
    await expect(content).toHaveAttribute("contenteditable", "true");
    expect(
      await original.evaluate((el) => el.isConnected && !!Reflect.get(el, "editContext")),
    ).toBe(true);

    await content.focus();
    const client = await page.context().newCDPSession(page);
    await client.send("Input.imeSetComposition", {
      text: "xue",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await expect(content).toContainText("正文第一行。xue");
    // Keep the candidate open past the autosave interval.
    await page.waitForTimeout(2200);
    expect((await mockState(page)).saved).toEqual([]);
    await client.send("Input.insertText", { text: "雪" });
    await expect(content).toContainText("正文第一行。雪");
    await expect
      .poll(async () => (await mockState(page)).saved.map((save) => save.content))
      .toEqual([FIRST_CHAPTER_CONTENT + "雪"]);

    // Detaching EditContext can synchronously commit an open candidate.
    await client.send("Input.imeSetComposition", {
      text: "zhong",
      selectionStart: 5,
      selectionEnd: 5,
    });
    await expect(content).toContainText("雪zhong");
    await setVanilla(page, false);
    await client.detach();
    await expect(content).toHaveAttribute("contenteditable", "false");
    await expect(content).not.toContainText("zhong");
    await expect(content).toContainText("正文第一行。雪");
    await page.waitForTimeout(2200);
    expect((await mockState(page)).saved.map((save) => save.content)).toEqual([
      FIRST_CHAPTER_CONTENT + "雪",
    ]);
  });
});

test("注册了坏扩展或坏装饰来源的第三方 Mod 不影响编辑器", async ({ page }) => {
  await installTauriMock(page);
  await installTestMod(page, {
    id: "e2e-broken-editor",
    version: "1.0.0",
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
    script: `globalThis.__LORE_MOD_LOADER__.register({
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
    });`,
  });
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");

  // The unusable extension was dropped and reported for its Mod; the Mod's
  // usable registration still applies.
  await expect(page.locator(".cm-content[data-e2e-ok]")).toBeVisible();
  // Typing rebuilds decorations: the built-in chapter syntax survives the
  // provider that returns a promise.
  await page.keyboard.type("甲");
  await expect(page.locator(".cm-strong")).toHaveText("重要");
  await expect(page.locator(".cm-content")).toContainText("正文第一行。甲");

  expect(await runtimeErrors(page)).toEqual([
    { modId: "e2e-broken-editor", event: "editor.extension" },
    { modId: "e2e-broken-editor", event: "editor.decoration" },
  ]);
});

test("对话分色 Mod 通过 ctx.editor 给对话着色，可开关，组字时保持稳定", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  await page.getByRole("button", { name: "第4章 对话", exact: true }).click();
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
  await setVanilla(page, true);
  await expect(marks).toHaveCount(3);
  await setVanilla(page, false);
  await reloadMod(page, "@loreapp/mod-dialogue");
  await expect(marks).toHaveCount(3);
  await expect(toggle).toHaveCount(1);
  await expect(marks.first()).toHaveText(/“[^”]*叹[^”]*”/);
});

for (const mobile of [false, true]) {
  test.describe(mobile ? "移动端" : "桌面端", () => {
    if (mobile) test.use({ userAgent: "Android 14" });
    test("提示旧 Mod 目录已保留且仍加载官方包", async ({ page }) => {
      if (mobile) await page.setViewportSize({ width: 390, height: 844 });
      const message = "旧 Mod 目录已保留，未自动加载。请核对 installed-mods/。";
      await installTauriMock(page, { modWarnings: [message] });
      await page.goto("/");
      if (mobile) await expect(page.locator(".lore-mobile")).toBeVisible();
      const banner = page.locator(".lore-error-banner");
      await expect(banner).toContainText(message);
      await expect
        .poll(() => listedMods(page))
        .toContainEqual(["@loreapp/mod-word-count", "active"]);
      await banner.getByRole("button", { name: "关闭" }).click();
      await expect(banner).toHaveCount(0);
    });
  });
}
