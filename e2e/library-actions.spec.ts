import { expect, test, type Page } from "@playwright/test";

import {
  CHAPTER_PATHS,
  DEFAULT_VAULT_TREE,
  FIRST_VAULT,
  SECOND_VAULT,
  installTauriMock,
  interceptNextReply,
  type MockBookSummary,
  type MockState,
  type MockVaultTree,
} from "./fixtures/tauri-mock";
import {
  calledCommands,
  chooseMockVault,
  chooseRowAction,
  externalDelete,
  externalEdit,
  fillPrompt,
  mockEmit,
  mockState,
  queueDialogPaths,
  setNextVault,
} from "./helpers";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const files = (page: Page) => page.getByRole("tab", { name: "文件", exact: true });

function longBook(): MockBookSummary {
  const volumes = Array.from({ length: 4 }, (_, index) => {
    const name = "第" + (index + 1) + "卷";
    const relPath = "示例书/正文/" + name;
    const chapters = Array.from({ length: 24 }, (_chapter, i) => {
      const title = "第" + (index * 24 + i + 1) + "章";
      return { title, fileName: title + ".md", relPath: relPath + "/" + title + ".md" };
    });
    return { name, relPath, chapters, volumes: [] };
  });
  return { name: "示例书", relPath: "示例书", chapters: [], volumes };
}

/** Keep the old tree on screen until the second vault's preflight completes. */
async function switchDuringScan(page: Page, to: string) {
  const scans = async () =>
    (await calledCommands(page)).filter((cmd) => cmd === "scan_vault").length;
  const before = await scans();
  await setNextVault(page, to);
  const release = await interceptNextReply(page, "scan_vault", { hold: true });
  await button(page, "切换书库").click();
  await expect.poll(scans).toBe(before + 1);
  return async () => {
    await release();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("lore.vaultPath"))).toBe(to);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await calledCommands(page)).not.toContain("mutate_vault");
  };
}

test("桌面切库预扫期间禁用旧书行，切换完成后只能从新库发起创建", async ({ page }) => {
  await installTauriMock(page, {
    vaultTree: { books: [{ name: "示例书", relPath: "示例书", chapters: [], volumes: [] }] },
  });
  await chooseMockVault(page);
  const create = button(page, "新建第一章");
  await expect(create).toBeEnabled();
  const finish = await switchDuringScan(page, SECOND_VAULT);
  await expect(create).toBeDisabled();
  await expect(button(page, "正文操作：示例书")).toBeDisabled();
  await expect(button(page, "更多操作：示例书")).toBeDisabled();
  await create.dispatchEvent("click");
  await finish();
  await create.click();
  await fillPrompt(page, "新建章节", "章节标题", "新库首章");
  await expect(page.locator(".cm-chapter-title")).toHaveText("新库首章");
  expect((await mockState(page)).mutations).toEqual([
    { kind: "createChapter", bookRelPath: "示例书", volume: null, title: "新库首章" },
  ]);
});

test("桌面外部更新保留无关菜单焦点，原文件被同名替换后关闭菜单", async ({ page }) => {
  await installTauriMock(page);
  await chooseMockVault(page);
  const more = button(page, "更多操作：第1章 初入");
  await more.press("ArrowDown");
  const item = page.getByRole("menuitem", { name: "修改章节标题" });
  await expect(item).toBeFocused();
  await externalEdit(page, FIRST_VAULT, CHAPTER_PATHS.second, "# 另一章的改动\n");
  await expect(button(page, "另一章的改动")).toBeVisible();
  await expect(item).toBeFocused();
  await externalDelete(page, FIRST_VAULT, CHAPTER_PATHS.first, false);
  await externalEdit(page, FIRST_VAULT, CHAPTER_PATHS.first, "# 第1章 初入\n\n替换后的内容");
  await expect(item).toHaveCount(0);
  await expect(more).toBeFocused();
  expect(await calledCommands(page)).not.toContain("mutate_vault");
});

test("桌面文件移除后菜单跟随原行，目标消失后焦点移到相邻行或新建按钮", async ({ page }) => {
  const documents = ["大纲", "设定", "随笔"].map((title) => ({
    title,
    relPath: title + ".md",
    fileName: title + ".md",
  }));
  await installTauriMock(page, { vaultTree: { books: [], documents } });
  await chooseMockVault(page, "设定");
  // The mock tracks external deletions separately from its static scan result.
  await page.evaluate(() => {
    const { __TAURI_INTERNALS__: host, __loreMock: disk } = window as unknown as {
      __TAURI_INTERNALS__: { invoke(cmd: string, args: Record<string, unknown>): Promise<unknown> };
      __loreMock: MockState;
    };
    const invoke = host.invoke.bind(host);
    host.invoke = async (cmd, args) => {
      const reply = await invoke(cmd, args);
      if (cmd !== "scan_vault") return reply;
      const tree = reply as MockVaultTree;
      return {
        ...tree,
        documents: tree.documents?.filter((d) => !disk.deleted.includes(d.relPath)),
      };
    };
  });

  const more = button(page, "更多操作：设定");
  await more.press("ArrowDown");
  const menu = page.getByRole("menu");
  const item = page.getByRole("menuitem", { name: "重命名文档" });
  await expect(item).toBeFocused();
  const offset = async () => (await menu.boundingBox())!.y - (await more.boundingBox())!.y;
  const initial = await offset();
  await externalDelete(page, FIRST_VAULT, "大纲.md");
  await expect(button(page, "大纲")).toHaveCount(0);
  await expect(item).toBeFocused();
  await expect.poll(offset).toBeCloseTo(initial, 0);

  await externalDelete(page, FIRST_VAULT, "设定.md");
  await expect(menu).toHaveCount(0);
  await expect(button(page, "随笔")).toBeFocused();
  await button(page, "更多操作：随笔").press("ArrowDown");
  await expect(item).toBeFocused();
  await externalDelete(page, FIRST_VAULT, "随笔.md");
  await expect(menu).toHaveCount(0);
  await expect(button(page, "新建")).toBeFocused();
  expect(await calledCommands(page)).not.toContain("mutate_vault");
});

test("桌面长卷新建章节后侧栏显示新章，焦点留在编辑区", async ({ page }) => {
  await installTauriMock(page, { vaultTree: { books: [longBook()] } });
  await chooseMockVault(page);
  await chooseRowAction(page, button(page, "第1卷").locator(".."), "在此卷新建章节");
  await fillPrompt(page, "新建章节", "章节标题", "第25章 尾声");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".cm-chapter-title")).toHaveText("第25章 尾声");
  await expect(page.locator(".cm-content")).toBeFocused();
  await expect(button(page, "第25章 尾声")).toBeInViewport({ ratio: 1 });
});

test("桌面深层普通文档只展开并标记界面中的上级书籍", async ({ page }) => {
  const relPath = "示例书/正文/第1卷/参考/设定笔记.md";
  const document = { relPath, fileName: "设定笔记.md", title: "设定笔记" };
  await installTauriMock(page, {
    chapters: {
      [relPath]: { content: "# 设定笔记\n", encoding: "UTF-8", newline: "lf", bom: false },
    },
    vaultTree: {
      books: [{ ...longBook(), documents: [document] }],
      notices: [{ code: "deep-document", relPath, message: "已按普通文档列出。" }],
    },
  });
  await chooseMockVault(page);
  const text = button(page, "正文");
  await expect(text).toHaveAttribute("aria-expanded", "false");
  await button(page, "设定笔记").click();
  await expect(page.locator(".cm-content")).toContainText("设定笔记");
  await expect(text).toHaveAttribute("aria-expanded", "false");
  await expect(text).not.toHaveClass(/has-current/);
  await text.click();
  await button(page, "第1卷").click();
  await expect(button(page, "第1卷")).not.toHaveClass(/has-current/);
  const book = page.getByRole("button", { name: /^示例书/ });
  await book.click();
  await expect(book).toHaveClass(/has-current/);
});

test.describe("移动端书库操作", () => {
  test.use({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 393, height: 852 },
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });

  test("切换 SAF 树时禁用旧文件页的书行操作，重新选择后才允许创建", async ({ page }) => {
    await installTauriMock(page, {
      vaultTree: {
        ...DEFAULT_VAULT_TREE,
        safActions: { "": ["new-document"], 示例书: ["new-document"] },
      },
    });
    await page.addInitScript(() => {
      Object.assign(window, { __LORE_SAF_RECOVERY__: true });
    });
    await page.goto("/");
    await setNextVault(page, "content://provider/tree/A");
    await button(page, "选择书库文件夹").tap();
    await files(page).tap();
    const more = button(page, "更多操作：示例书");
    await expect(more).toBeEnabled();
    await button(page, "书库更多操作").tap();
    const finish = await switchDuringScan(page, "content://provider/tree/B");
    await expect(more).toBeDisabled();
    await more.dispatchEvent("click");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await finish();
    await files(page).tap();
    await more.tap();
    await button(page, "新建文档").tap();
    await fillPrompt(page, "新建文档", "文档名", "新库资料");
    await expect(page.locator(".cm-content")).toBeVisible();
    expect((await mockState(page)).mutations).toEqual([
      { kind: "createDocument", parentRelPath: "示例书", title: "新库资料" },
    ]);
  });

  test("从文件页为长篇小说新建卷后显示卷标题，返回原文件页", async ({ page }) => {
    await installTauriMock(page, { vaultTree: { books: [longBook()] } });
    await chooseMockVault(page);
    await page.evaluate(() =>
      document.documentElement.style.setProperty("--lore-inset-bottom", "24px"),
    );
    await files(page).tap();
    await button(page, "更多操作：示例书").tap();
    await button(page, "新建卷").tap();
    await fillPrompt(page, "新建卷", "卷名", "第5卷");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "第5卷" })).toBeInViewport({ ratio: 1 });
    const more = button(page, "更多操作：第5卷");
    await expect(more).toBeInViewport({ ratio: 1 });
    expect(
      await more.evaluate((el) => innerHeight - el.getBoundingClientRect().bottom),
    ).toBeGreaterThanOrEqual(24);
    await mockEmit(page, "backButton");
    await expect(files(page)).toHaveAttribute("aria-selected", "true");
  });

  test("非空书架导入书后按 Enter 只关闭导入报告", async ({ page }) => {
    await installTauriMock(page);
    await chooseMockVault(page);
    await queueDialogPaths(page, ["content://provider/document/123"]);
    const add = button(page, "新建或导入");
    await add.tap();
    await button(page, "导入 TXT 为书").tap();
    await fillPrompt(page, "导入 TXT 为书", "书名", "归航记");
    await expect(page.getByRole("dialog", { name: "导入 TXT 为书" })).toHaveCount(0);
    await expect(button(page, "知道了")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(add).toBeFocused();
    await expect(page.getByText("归航记", { exact: true })).toBeVisible();
    expect((await mockState(page)).mutations).toHaveLength(1);
  });
});
