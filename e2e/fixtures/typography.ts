import { expect, type Page } from "@playwright/test";
import { installTauriMock, type MockChapter, type MockVaultTree } from "./tauri-mock";
import { chooseMockVault, mobileBooks } from "../helpers";

const BOOK = "排版测试";
export const CHAPTER = "第1章 测试";
const CHAPTER_PATH = `${BOOK}/正文/${CHAPTER}.md`;
export const TYPOGRAPHY_KEY = "lore.editor.typography.v1";

const CHAPTER_FILE: MockChapter = {
  content: [
    `# ${CHAPTER}`,
    "第一段。夜色压在山脊上，风从旧城墙的缺口里穿过来。",
    "第二段。他把灯芯拨亮了一些。",
    "",
    "空段后的段落。",
    "最后一段。",
    "",
  ].join("\n"),
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
};

const VAULT_TREE: MockVaultTree = {
  books: [
    {
      name: BOOK,
      relPath: BOOK,
      chapters: [
        {
          title: CHAPTER,
          relPath: CHAPTER_PATH,
          fileName: `${CHAPTER}.md`,
        },
      ],
      volumes: [],
    },
  ],
};

export async function openChapter(
  page: Page,
  mobile = false,
  content = CHAPTER_FILE.content,
): Promise<void> {
  await installTauriMock(page, {
    vaultTree: VAULT_TREE,
    chapters: { [CHAPTER_PATH]: { ...CHAPTER_FILE, content } },
  });
  await chooseMockVault(page, BOOK);
  if (mobile) {
    await mobileBooks(page).click();
    await page.getByRole("button", { name: "打开正文" }).click();
  } else {
    await page.getByRole("button", { name: CHAPTER, exact: true }).click();
  }
  await expect(page.locator(".cm-chapter-title")).toHaveText(content.split("\n")[0]!.slice(2));
}

export function row(page: Page, label: string) {
  return page
    .locator(".lore-typography-row")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${label}$`) }) });
}

export async function setRange(page: Page, label: string, value: number): Promise<void> {
  await row(page, label)
    .locator('input[type="range"]')
    .evaluate((el, next) => {
      (el as HTMLInputElement).value = String(next);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
}
