import { expect, test, type Page } from "@playwright/test";
import {
  chooseMockVault,
  enableMobileEditing,
  mockEmit,
  mockState,
  seedRecovery,
  failNextCommand,
  setChapterDeleted,
  setOpenDelays,
  setNextVault,
} from "./helpers";
import {
  CHAPTER_PATHS,
  FIRST_VAULT,
  SECOND_VAULT,
  installTauriMock,
  interceptNextReply,
} from "./fixtures/tauri-mock";
import { androidEditor, editorButton, openNote, placeCaret } from "./fixtures/markdown";

const book = "风雪夜",
  volume = book + "/正文/第二卷 雨";
const summary = (title: string, parent: string) => ({
  title,
  fileName: title + ".md",
  relPath: parent + "/" + title + ".md",
});
const a = summary("第40章 灯", book + "/正文"),
  b = summary("第41章 夜", volume),
  c = summary("第42章 风", volume),
  d = summary("第43章 归", volume);
const note = summary("铃声", book),
  folder = summary("器物", "设定");
const draft = "# 第42章 风\n\n𠮷🌒，**铜铃**，挂在门口。\n\n她摇铜铃，后文泄露，铜铃响。";
const pos = draft.indexOf("铜铃，后");
const file = (content: string) => ({
  content,
  encoding: "UTF-8",
  newline: "lf" as const,
  bom: false,
});
async function story(page: Page, mobile = false) {
  await installTauriMock(page, {
    vaultTree: {
      books: [
        {
          name: book,
          relPath: book,
          chapters: [a],
          volumes: [{ name: "第二卷 雨", relPath: volume, chapters: [b, c, d], volumes: [] }],
          documents: [note],
        },
      ],
      directories: [{ name: "设定", relPath: "设定", directories: [], documents: [folder] }],
    },
    chapters: {
      [a.relPath]: file("# " + a.title + "\n\n最初的铜铃。"),
      [b.relPath]: file("# " + b.title + "\n\n第一次铜铃。\n\n第二次铜铃。"),
      [c.relPath]: file(draft),
      [d.relPath]: file("# " + d.title + "\n\n后续铜铃。"),
      [note.relPath]: file("# 设定\n\n资料泄露 [铜铃](隐藏.md)。"),
      [folder.relPath]: file("**铜铃**在库外。"),
    },
  });
  await chooseMockVault(page, book);
  if (mobile) await page.getByText(book, { exact: true }).first().tap();
  await page.getByText(c.title, { exact: true }).first().click();
  await expect(page.locator(".cm-chapter-title")).toHaveText(c.title);
  if (mobile) await enableMobileEditing(page);
  await placeCaret(page, pos + 2, pos);
}
const term = (page: Page) => page.getByRole("textbox", { name: "搜索关键词" });
const status = (page: Page) => page.locator(".lore-search-status");
const hits = (page: Page) => page.locator(".lore-search-result");
const selection = (page: Page) =>
  page.evaluate(() => window.__loreWorkbench.runtime.editorCore.getSelection());
async function earlier(page: Page, mobile = false) {
  await editorButton(page, mobile ? "快速跳转与搜索" : "快速跳转").click();
  await page
    .getByRole("dialog", { name: "快速跳转" })
    .getByRole("button", { name: "查前文" })
    .click();
  await expect(term(page)).toHaveValue("铜铃");
  await expect(status(page)).toHaveText("4 处 · 3 个文件");
}
test("查前文固定起点，展开和计数不泄露后文，查看多章后恢复反向选区", async ({ page }) => {
  await story(page);
  await earlier(page);
  await expect(page.locator(".lore-earlier-anchor")).toContainText("起点在第 5 段");
  await expect(hits(page).first()).toContainText("挂在门口");
  await expect(hits(page).nth(1)).toContainText("第二次");
  await editorButton(page, "展开上下文").first().click();
  await expect(editorButton(page, "收起上下文")).toBeVisible();
  await expect(page.locator(".lore-search-list")).not.toContainText(/后文泄露|后续|资料泄露|库外/);
  await expect(page.getByRole("tab")).toHaveCount(1);
  expect((await mockState(page)).saved).toHaveLength(0);
  await hits(page).nth(1).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText(b.title);
  await expect(page.locator(".cm-lore-current")).toHaveText("铜铃");
  await editorButton(page, "最早提到").click();
  await expect(hits(page).first()).toContainText("最初");
  await hits(page).first().click();
  await expect(page.locator(".cm-chapter-title")).toHaveText(a.title);
  await expect(status(page)).toHaveText("4 处 · 3 个文件");
  await editorButton(page, "回到原稿").click();
  await expect
    .poll(() => selection(page))
    .toMatchObject({ documentId: c.relPath, from: pos, to: pos + 2 });
  await expect(page.locator(".cm-lore-match")).toHaveCount(0);
});

test("本书、正文、卷、资料、全库与目录独立筛选，普通文档隐藏链接地址", async ({ page }) => {
  await story(page);
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(term(page)).toBeFocused();
  await expect(term(page)).toHaveValue("铜铃");
  const scope = page.getByLabel("搜索范围", { exact: true });
  const filter = page.getByLabel("文件类型", { exact: true });
  await expect(scope).toHaveValue(book);
  await expect(status(page)).toHaveText("8 处 · 5 个文件");
  await filter.selectOption("chapter");
  await expect(status(page)).toHaveText("7 处 · 4 个文件");
  await scope.selectOption(volume);
  await expect(status(page)).toHaveText("6 处 · 3 个文件");
  await scope.selectOption("");
  await filter.selectOption("document");
  await expect(status(page)).toHaveText("2 处 · 2 个文件");
  await filter.selectOption("all");
  await expect(status(page)).toHaveText("9 处 · 6 个文件");
  await term(page).fill("隐藏.md");
  await expect(status(page)).toHaveText("没有匹配的内容");
  await scope.selectOption("设定");
  await term(page).fill("铜铃");
  await expect(status(page)).toHaveText("1 处 · 1 个文件");
  await hits(page).first().click();
  await expect
    .poll(() => selection(page))
    .toMatchObject({ documentId: folder.relPath, from: 2, to: 4 });
});

test("编辑稿覆盖旧词，跨标记和扩展汉字定位准确，晚到的查询被丢弃", async ({ page }) => {
  await openNote(page, false, "# 标题\n\n旧稿");
  await placeCaret(page, 6, 8);
  await page.keyboard.insertText("𠮷🌒，**铜铃**，新稿");
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await term(page).fill("旧稿");
  await expect(status(page)).toHaveText("没有匹配的内容");
  const release = await interceptNextReply(page, "search_query", { hold: true });
  const count = (await mockState(page)).calls.filter((cmd) => cmd === "search_query").length;
  await term(page).fill("新稿");
  await expect
    .poll(async () => (await mockState(page)).calls.filter((cmd) => cmd === "search_query").length)
    .toBeGreaterThan(count);
  await term(page).fill("，铜铃，");
  await expect(hits(page).first()).toContainText("𠮷🌒");
  await release();
  await expect(hits(page).locator("mark")).toHaveText("，铜铃，");
  await hits(page).click();
  await expect.poll(() => selection(page)).toMatchObject({ from: 10, to: 18 });
});

test("索引失败显示部分结果，重试成功，外部修改触发重查", async ({ page }) => {
  await story(page);
  await setChapterDeleted(page, b.relPath);
  await editorButton(page, "搜索").click();
  await expect(page.locator(".lore-search-warning")).toContainText("1 个文件未能读取");
  await expect(status(page)).toContainText("部分结果");
  await setChapterDeleted(page, b.relPath, false);
  await page.locator(".lore-search-warning").getByRole("button", { name: "重试" }).click();
  await expect(status(page)).toHaveText("8 处 · 5 个文件");
  await page.evaluate(
    ({ vaultPath, relPath }) =>
      window.__loreMockEmit.externalWrite({ vaultPath, relPath, content: "# 替换\n\n新钟声" }),
    { vaultPath: FIRST_VAULT, relPath: b.relPath },
  );
  await expect(status(page)).toHaveText("6 处 · 4 个文件");
  await term(page).fill("新钟声");
  await expect(hits(page)).toHaveCount(1);
});

test("打开慢响应时改词不激活旧目标，同路径切库清空检索和导航", async ({ page }) => {
  await story(page);
  await setOpenDelays(page, { [b.relPath]: 400 });
  await earlier(page);
  const before = (await mockState(page)).opened;
  await hits(page).nth(1).click();
  await term(page).fill("新关键词");
  await expect.poll(async () => (await mockState(page)).opened).toBeGreaterThan(before);
  await expect.poll(() => selection(page)).toMatchObject({ documentId: c.relPath });
  await expect(page.getByRole("tab")).toHaveCount(1);
  await setNextVault(page, SECOND_VAULT);
  await page.evaluate(() => window.__loreWorkbench.runtime.workbench.chooseVault());
  await expect(term(page)).toHaveCount(0);
  await expect(editorButton(page, "导航后退")).toBeDisabled();
  await editorButton(page, "搜索").click();
  await expect(term(page)).toHaveValue("");
});

test.describe("手机查前文", () => {
  test.use(androidEditor());
  test("横屏键盘保留可点的跳转、替换、前文命中和返回入口", async ({ page }) => {
    await story(page, true);
    await editorButton(page, "快速跳转与搜索").tap();
    const jump = page.getByRole("combobox", { name: "跳转目标" });
    await jump.fill("42");
    // The Redmi test device leaves 80 CSS pixels after insets with its IME open.
    async function rotate(landscape: boolean) {
      await page.evaluate((wide) => {
        const root = document.documentElement;
        root.dataset.imeVisible = "true";
        root.style.setProperty("--lore-inset-top", "36.3px");
        root.style.setProperty("--lore-inset-bottom", "16px");
        root.style.setProperty("--lore-inset-left", wide ? "37px" : "0px");
      }, landscape);
      await page.setViewportSize(
        landscape ? { width: 835, height: 132 } : { width: 376, height: 516 },
      );
    }
    await rotate(true);
    await expect(jump).toBeFocused();
    await expect(page.getByRole("option").first()).toBeInViewport({ ratio: 0.95 });
    await expect(editorButton(page, "篇内查找")).toBeInViewport({ ratio: 0.95 });
    await editorButton(page, "篇内查找").tap();
    await page.getByLabel("查找文字").fill("铜铃");
    await expect(page.locator(".lore-find-count")).toHaveText("1 / 3");
    await editorButton(page, "下一处").tap();
    await expect(page.locator(".lore-find-count")).toHaveText("2 / 3");
    await editorButton(page, "展开替换").tap();
    const insert = page.getByLabel("替换为");
    await insert.fill("新");
    await rotate(false);
    await expect(page.locator(".lore-mobile-topbar")).toBeVisible();
    await expect(page.locator(".cm-lore-current")).toBeInViewport({ ratio: 0.9 });
    await rotate(true);
    await expect(insert).toBeFocused();
    await expect(insert).toBeInViewport({ ratio: 0.95 });
    await expect(editorButton(page, "关闭查找")).toBeInViewport({ ratio: 0.95 });
    await expect(page.locator(".cm-lore-current")).toBeInViewport({ ratio: 0.9 });
    await editorButton(page, "全部替换").tap();
    await expect(page.getByText("将替换 3 处，跳过 0 处")).toBeInViewport({ ratio: 0.95 });
    await editorButton(page, "取消").tap();
    await editorButton(page, "查前文").tap();
    await expect(status(page)).toHaveText("4 处 · 3 个文件");
    await expect(term(page)).toBeInViewport({ ratio: 0.95 });
    await expect(editorButton(page, "退出搜索")).toBeInViewport({ ratio: 0.95 });
    await expect(hits(page).first().locator("mark")).toBeInViewport({ ratio: 0.95 });
    await hits(page).first().tap();
    await rotate(false);
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
    expect((await mockState(page)).saved).toEqual([]);
  });
  test("阅读命中后依次返回保留的结果页和可编辑原稿", async ({ page }) => {
    await story(page, true);
    await page.setViewportSize({ width: 360, height: 510 });
    await earlier(page, true);
    await editorButton(page, "展开上下文").nth(1).tap();
    await expect(editorButton(page, "收起上下文")).toBeVisible();
    const list = page.locator(".lore-search-list");
    await hits(page)
      .nth(1)
      .evaluate((row) => row.scrollIntoView({ block: "center" }));
    const top = await list.evaluate((el) => el.scrollTop);
    expect(top).toBeGreaterThan(0);
    await expect
      .poll(() =>
        page.evaluate(() => window.__loreWorkbench.runtime.workbench.search.content.scroll.value),
      )
      .toBe(top);
    await hits(page).nth(1).tap();
    await expect(term(page)).toHaveCount(0);
    await expect(page.locator(".cm-chapter-title")).toHaveText(b.title);
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
    await mockEmit(page, "backButton");
    await expect(term(page)).toHaveValue("铜铃");
    await expect(term(page)).not.toBeFocused();
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(top);
    await expect(editorButton(page, "收起上下文")).toBeVisible();
    await expect(hits(page).nth(1)).toHaveAttribute("aria-current", "true");
    await mockEmit(page, "backButton");
    await expect(term(page)).toHaveCount(0);
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "true");
    await expect
      .poll(() => selection(page))
      .toMatchObject({ documentId: c.relPath, from: pos, to: pos + 2 });
  });
});

test("Mod 通过公共服务查前文，别名结果可定位，进入原版模式仍然能查正文", async ({ page }) => {
  await story(page);
  await page.evaluate(async () => {
    await window.__loreWorkbench.runtime.kernel.loadMod({
      name: "alias-test",
      inject: ["search", "navigation", "commands"],
      apply(ctx) {
        ctx.search.registerSource({
          id: "alias",
          title: { "zh-CN": "道具别名" },
          async run(input, signal) {
            if (input !== "小铃") return [];
            const result = await ctx.search.query("铜铃", {
              signal,
              scope: "book",
              kind: "chapter",
            });
            return result.groups.map((group) => ({ label: "小铃的原名", match: group.hits[0]! }));
          },
        });
        ctx.commands.register({
          id: "test.earlier",
          async run() {
            const result = await ctx.search.query("铜铃", { scope: "earlier" });
            const at = result.groups[0]?.hits[0];
            return [result.total, at?.after, at && (await ctx.navigation.reveal(at))];
          },
        });
      },
    });
  });
  expect(
    await page.evaluate(() =>
      window.__loreWorkbench.runtime.kernel.ctx.commands.execute("test.earlier"),
    ),
  ).toEqual([4, "，挂在门口。\n\n她摇", true]);
  await expect
    .poll(() => selection(page))
    .toMatchObject({ from: draft.indexOf("铜铃"), to: draft.indexOf("铜铃") + 2 });
  await editorButton(page, "回到原稿").click();
  await editorButton(page, "搜索").click();
  await page.getByLabel("搜索来源").selectOption("alias");
  await term(page).fill("小铃");
  await expect(hits(page)).toHaveCount(4);
  await hits(page).first().click();
  await expect(page.locator(".cm-chapter-title")).toHaveText(a.title);
  await page.evaluate(() => window.__loreWorkbench.runtime.kernel.setVanilla(true));
  await expect(page.getByLabel("搜索来源")).toHaveCount(0);
  await term(page).fill("铜铃");
  await expect(status(page)).toHaveText("8 处 · 5 个文件");
  await page.evaluate(() => window.__loreWorkbench.runtime.kernel.setVanilla(false));
  await expect(page.getByLabel("搜索来源")).toBeVisible();
  await page.evaluate(() => window.__loreWorkbench.runtime.kernel.unloadMod("alias-test"));
  await expect(page.getByLabel("搜索来源")).toHaveCount(0);
});

test("Mod 查询只接受本次挂载、当前文字的原始命中，不重放旧位置", async ({ page }) => {
  await story(page);
  await setNextVault(page, SECOND_VAULT);
  const checked = await page.evaluate(async (path) => {
    const {
      kernel: { ctx },
      workbench,
      editorCore,
    } = window.__loreWorkbench.runtime;
    const result = await ctx.search.query("铜铃", { path });
    const match = result.groups[0]!.hits[0]!;
    const cloned = await ctx.navigation.reveal({ ...match });
    editorCore.dispatch({ changes: { from: 0, insert: "新段落\n" } });
    const edited = await ctx.navigation.reveal(match);
    const fresh = await ctx.search.query("铜铃", { path });
    await workbench.chooseVault();
    return [cloned, edited, await ctx.navigation.reveal(fresh.groups[0]!.hits[0]!)];
  }, c.relPath);
  expect(checked).toEqual([false, false, false]);
});

test("取消搜索不生成返回点，窄窗确认命中后收起面板，再打开保留前文与上下文", async ({ page }) => {
  await page.setViewportSize({ width: 1040, height: 660 });
  await story(page);
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(term(page)).toBeFocused();
  await term(page).press("Escape");
  await expect(term(page)).toHaveCount(0);
  await expect(editorButton(page, "回到原稿")).toHaveCount(0);
  await expect(editorButton(page, "导航后退")).toBeDisabled();
  await earlier(page);
  await editorButton(page, "展开上下文").nth(1).click();
  await expect(editorButton(page, "收起上下文")).toBeVisible();
  await hits(page).nth(1).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText(b.title);
  await expect(page.locator(".lore-right-overlay")).toHaveCount(0);
  await expect(page.locator(".cm-lore-current")).toHaveText("铜铃");
  await editorButton(page, "搜索").click();
  await expect(term(page)).toHaveValue("铜铃");
  await expect(status(page)).toHaveText("4 处 · 3 个文件");
  await expect(editorButton(page, "收起上下文")).toBeVisible();
  await expect(hits(page).nth(1)).toHaveAttribute("aria-current", "true");
  await editorButton(page, "关闭面板").click();
  await editorButton(page, "回到原稿").click();
  await expect
    .poll(() => selection(page))
    .toMatchObject({ documentId: c.relPath, from: pos, to: pos + 2 });
  await expect(page.locator(".cm-lore-match")).toHaveCount(0);
});

test("多页文件与篇内更多命中在其他文件更新后保留，新词重置页码", async ({ page }) => {
  const chapters = Array.from({ length: 53 }, (_, i) =>
    summary("第" + (i + 1) + "章 风", book + "/正文"),
  );
  const text = "🌒".repeat(26) + "铜铃" + "𠮷".repeat(27) + "。\n";
  await installTauriMock(page, {
    vaultTree: { books: [{ name: book, relPath: book, chapters, volumes: [] }] },
    chapters: Object.fromEntries(
      chapters.map((ch, i) => [
        ch.relPath,
        file("# " + ch.title + "\n\n" + text.repeat(i === 49 ? 15 : 1)),
      ]),
    ),
  });
  await chooseMockVault(page, book);
  await editorButton(page, "搜索").click();
  await term(page).fill("铜铃");
  await expect(status(page)).toHaveText("67 处 · 53 个文件");
  const groups = page.locator(".lore-search-group");
  await expect(groups).toHaveCount(24);
  await editorButton(page, "加载更多文件").click();
  await expect(groups).toHaveCount(48);
  await editorButton(page, "加载更多文件").click();
  await expect(groups).toHaveCount(53);
  const group = groups.nth(49);
  await group.getByRole("button", { name: "展开上下文" }).click();
  const found = group.locator(".lore-search-result");
  await expect(found).toHaveCount(10);
  await group.getByRole("button", { name: "更多命中" }).click();
  await expect(found).toHaveCount(15);
  const batches = async () =>
    (await mockState(page)).calls.filter((cmd) => cmd === "search_index").length;
  const before = await batches();
  await page.evaluate(
    ({ vaultPath, relPath }) =>
      window.__loreMockEmit.externalWrite({ vaultPath, relPath, content: "# 改稿\n\n铜铃铜铃" }),
    { vaultPath: FIRST_VAULT, relPath: chapters[0]!.relPath },
  );
  await expect(status(page)).toHaveText("68 处 · 53 个文件");
  expect(await batches()).toBe(before + 1);
  await expect(found).toHaveCount(15);
  await group.getByRole("button", { name: "收起上下文" }).click();
  await expect(found).toHaveCount(2);
  await expect(found.first()).not.toContainText("�");
  await term(page).fill("风");
  await expect(groups).toHaveCount(24);
  await expect(editorButton(page, "收起上下文")).toHaveCount(0);
});

test("等待扩展命中的文件时卸载来源，迟到读取不能切走原稿", async ({ page }) => {
  await story(page);
  await setOpenDelays(page, { [a.relPath]: 450 });
  await page.evaluate(async () => {
    await window.__loreWorkbench.runtime.kernel.loadMod({
      name: "slow-alias",
      inject: ["search"],
      apply(ctx) {
        ctx.search.registerSource({
          id: "slow-alias",
          title: { "zh-CN": "扩展来源" },
          async run(text, signal) {
            const result = await ctx.search.query(text, { signal });
            return [{ label: "别名", match: result.groups[0]!.hits[0]! }];
          },
        });
      },
    });
  });
  await editorButton(page, "搜索").click();
  await page.getByLabel("搜索来源").selectOption("slow-alias");
  await expect(hits(page)).toHaveCount(1);
  const before = (await mockState(page)).opened;
  await hits(page).click();
  await page.evaluate(() => window.__loreWorkbench.runtime.kernel.unloadMod("slow-alias"));
  await expect.poll(async () => (await mockState(page)).opened).toBeGreaterThan(before);
  await expect
    .poll(() =>
      page.evaluate(() => window.__loreWorkbench.runtime.workbench.search.nav.moving.value),
    )
    .toBe(false);
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.locator(".cm-chapter-title")).toHaveText(c.title);
  await expect(status(page)).toHaveText("8 处 · 5 个文件");
});

test("快速跳转无目标时带词搜索全库，不创建文件", async ({ page }) => {
  await story(page);
  await page.keyboard.press("ControlOrMeta+p");
  const box = page.getByRole("combobox", { name: "跳转目标" });
  await box.fill("在库外");
  await box.press("Enter");
  await expect(page.getByRole("option")).toHaveCount(0);
  await editorButton(page, "搜索全库").click();
  await expect(term(page)).toHaveValue("在库外");
  await expect(page.getByLabel("搜索范围")).toHaveValue("");
  await expect(status(page)).toHaveText("1 处 · 1 个文件");
  await expect(page.getByRole("tab")).toHaveCount(1);
  expect((await mockState(page)).saved).toEqual([]);
});

test.describe("授权目录中的搜索", () => {
  test.use(androidEditor());
  test("SAF 读取失败可以重试，未接纳的恢复稿和持久化索引都不参与", async ({ page }) => {
    const vault = "content://provider/tree/search";
    await installTauriMock(page);
    await page.addInitScript(() => Object.assign(window, { __LORE_SAF_RECOVERY__: true }));
    await page.goto("/");
    await setNextVault(page, vault);
    await editorButton(page, "选择书库文件夹").tap();
    await seedRecovery(page, {
      vaultPath: vault,
      relPath: CHAPTER_PATHS.first,
      content: "未确认的紫玉铃",
    });
    await failNextCommand(page, "open_file", "permission");
    await editorButton(page, "快速跳转与搜索").tap();
    await editorButton(page, "搜索内容").tap();
    await term(page).fill("正文第一行");
    await expect(page.locator(".lore-search-warning")).toContainText("1 个文件未能读取");
    await editorButton(page, "重试").tap();
    await expect(status(page)).toHaveText("1 处 · 1 个文件");
    await term(page).fill("紫玉铃");
    await expect(status(page)).toHaveText("没有匹配的内容");
    const state = await mockState(page);
    expect(state.calls).not.toContain("search_index");
    expect(state.saved).toEqual([]);
    expect(Object.values(state.recovery).map((log) => log.content)).toContain("未确认的紫玉铃");
  });
});

test("打开结果前已有同名文件替换，拒绝旧位置，变更后的新内容可查", async ({ page }) => {
  await story(page);
  await earlier(page);
  await page.evaluate(
    ({ vaultPath, relPath }) => {
      window.__loreMockEmit.externalDelete({ vaultPath, relPath, emit: false });
      window.__loreMockEmit.externalWrite({
        vaultPath,
        relPath,
        emit: false,
        content: "# 新文件\n\n银铃。",
      });
    },
    { vaultPath: FIRST_VAULT, relPath: b.relPath },
  );
  await hits(page).nth(1).click();
  await expect(status(page)).toHaveText("2 处 · 2 个文件");
  await expect
    .poll(() => selection(page))
    .toMatchObject({ documentId: c.relPath, from: pos, to: pos + 2 });
  await expect(page.getByRole("tab")).toHaveCount(1);
  await term(page).fill("银铃");
  await expect(status(page)).toHaveText("1 处 · 1 个文件");
  await hits(page).first().click();
  await expect(page.locator(".cm-lore-current")).toHaveText("银铃");
});
