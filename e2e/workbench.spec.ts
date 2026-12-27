import { expect, test } from "@playwright/test";

import {
  CHAPTER_PATHS,
  FIRST_CHAPTER_CONTENT,
  FIRST_VERSION,
  FIRST_VAULT,
  SECOND_CHAPTER_CONTENT,
  installTauriMock,
  type MockBookSummary,
  type MockVaultTree,
} from "./fixtures/tauri-mock";
import { chooseMockVault, mockState } from "./helpers";

test("打开书库、编辑章节、自动保存与编码转换提示", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/");

  // Welcome screen → choose vault → book and chapters appear.
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  await expect(page.getByText("示例书", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "第1章 初入", exact: true })).toBeVisible();

  // Open the first chapter: WYSIWYG decorations hide markers and style text.
  await page.getByRole("button", { name: "第1章 初入", exact: true }).click();
  const content = page.locator(".cm-content");
  await expect(content).toBeVisible();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第1章 初入");
  await expect(page.locator(".cm-strong")).toHaveText("重要");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");

  // Type at the end; word count updates after the 150 ms debounce and the
  // chapter is saved two seconds after typing stops.
  await page.keyboard.type("新内容");
  await expect(page.locator(".lore-status-save")).toHaveText("未保存");
  await expect(page.locator(".lore-status-save")).toHaveText("已保存", { timeout: 5000 });

  let saved = (await mockState(page)).saved;
  expect(saved).toHaveLength(1);
  expect(saved[0]).toEqual({
    vaultPath: FIRST_VAULT,
    vaultId: "vault-mock-1",
    relPath: CHAPTER_PATHS.first,
    content: `${FIRST_CHAPTER_CONTENT}新内容`,
    mode: { checked: FIRST_VERSION },
  });

  // Second chapter is GBK + CRLF: first save asks before converting to UTF-8/LF.
  await page.getByRole("button", { name: "第2章 夜雨", exact: true }).click();
  await expect(page.locator(".cm-chapter-title")).toHaveText("第2章 夜雨");
  await expect(page.locator(".lore-status-badge")).toContainText("GBK / CRLF");

  await page.keyboard.type("改");
  await expect(page.getByRole("heading", { name: "保存前转换文件格式？" })).toBeVisible({
    timeout: 5000,
  });
  await page.getByRole("button", { name: "转换并保存" }).click();
  await expect(page.locator(".lore-status-save")).toHaveText("已保存");
  await expect(page.locator(".lore-status-badge")).toHaveCount(0);

  saved = (await mockState(page)).saved;
  expect(saved).toHaveLength(2);
  expect(saved[1]?.relPath).toBe(CHAPTER_PATHS.second);
  expect(saved[1]?.content).toBe(`${SECOND_CHAPTER_CONTENT}改`);
  expect(saved[1]?.mode).toMatchObject({ checked: { mtimeMs: 1000 } });
});

test("超大书默认折叠，侧栏其他书不会被挤出视野", async ({ page }) => {
  const largeVault: MockVaultTree = {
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
  await installTauriMock(page, { vaultTree: largeVault });
  await chooseMockVault(page, "两千章目录");

  const largeBook = page.getByRole("button", { name: /^两千章目录/ });
  await expect(largeBook).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "第1章 故事", exact: true })).toHaveCount(0);
  await expect(page.getByText("示例书", { exact: true })).toBeVisible();

  await largeBook.click();
  await expect(largeBook).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".lore-chapter-item")).toHaveCount(120);
});

function mockVolume(book: string, volume: string): MockBookSummary {
  return {
    name: volume,
    relPath: `${book}/正文/${volume}`,
    chapters: Array.from({ length: 60 }, (_, index) => ({
      title: `第${index + 1}章 ${volume}`,
      relPath: `${book}/正文/${volume}/第${index + 1}章 ${volume}.md`,
      fileName: `第${index + 1}章 ${volume}.md`,
    })),
    volumes: [],
  };
}

test("大书展开后卷仍默认折叠，点开一卷只显示该卷章节", async ({ page }) => {
  const largeVault: MockVaultTree = {
    books: [
      {
        name: "分卷目录",
        relPath: "分卷目录",
        chapters: [],
        volumes: [mockVolume("分卷目录", "第一卷 起势"), mockVolume("分卷目录", "第二卷 风起")],
      },
      { name: "示例书", relPath: "示例书", chapters: [], volumes: [] },
    ],
  };
  await installTauriMock(page, { vaultTree: largeVault });
  await chooseMockVault(page, "分卷目录");
  await page.getByRole("button", { name: /^分卷目录/ }).click();

  const firstVolume = page.getByRole("button", { name: "第一卷 起势", exact: true });
  const secondVolume = page.getByRole("button", { name: "第二卷 风起", exact: true });
  await expect(firstVolume).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".lore-chapter-item")).toHaveCount(0);

  await firstVolume.click();
  await expect(firstVolume).toHaveAttribute("aria-expanded", "true");
  await expect(secondVolume).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".lore-chapter-item")).toHaveCount(60);
  await expect(page.getByRole("button", { name: "第1章 第一卷 起势", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "第1章 第二卷 风起", exact: true })).toHaveCount(0);

  await firstVolume.click();
  await expect(firstVolume).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".lore-chapter-item")).toHaveCount(0);
});
