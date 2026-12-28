import { expect, type Page } from "@playwright/test";

import type { SlotName } from "../packages/ui-slots/src/index";
import { DEFAULT_BOOK_NAME, type MockState } from "./fixtures/tauri-mock";

export const REDO_KEY = process.platform === "darwin" ? "Meta+Shift+z" : "Control+y";
export const UNDO_KEY = process.platform === "darwin" ? "Meta+z" : "Control+z";
export const DOCUMENT_END_KEY = process.platform === "darwin" ? "Meta+End" : "Control+End";

export function copyText(page: Page) {
  return page.locator(".cm-content").evaluate((el) => {
    const data = new DataTransfer();
    el.dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }),
    );
    return data.getData("text/plain");
  });
}

/** Existing files open with the phone's editing lock on. */
export async function enableMobileEditing(page: Page) {
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  await page.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
  await expect(page.getByLabel("正文编辑区", { exact: true })).toBeFocused();
}

// Assert the entire published file, including bytes outside CodeMirror's viewport.
export async function publishedText(page: Page, relPath: string) {
  return page.evaluate(
    (path) => JSON.parse(localStorage.getItem("__loreMockDisk") ?? "{}").files?.[path]?.content,
    relPath,
  );
}

export function mockState(page: Page): Promise<MockState> {
  return page.evaluate(() => window.__loreMock);
}

export function mockEmit(
  page: Page,
  event: "windowClose" | "appQuit" | "backButton",
  times = 1,
): Promise<void> {
  return page.evaluate(
    ({ event: name, times: count }) => {
      const emitter = window.__loreMockEmit;
      emitter[name](count);
    },
    { event, times },
  );
}

export async function setConflictNext(page: Page, value = true): Promise<void> {
  await page.evaluate((next) => {
    window.__loreMock.conflictNext = next;
  }, value);
}

export async function setChapterDeleted(
  page: Page,
  relPath: string,
  deleted = true,
): Promise<void> {
  await page.evaluate(
    ({ relPath: path, deleted: nextDeleted }) => {
      const state = window.__loreMock;
      const index = state.deleted.indexOf(path);
      if (nextDeleted && index === -1) {
        state.deleted.push(path);
      } else if (!nextDeleted && index !== -1) {
        state.deleted.splice(index, 1);
      }
    },
    { relPath, deleted },
  );
}

export function setNextVault(page: Page, vaultPath: string): Promise<void> {
  return page.evaluate((path) => {
    window.__loreMock.nextVaultPath = path;
  }, vaultPath);
}

/** Make `open_file` answer the given chapters `delay` ms late. */
export function setOpenDelays(page: Page, delays: Record<string, number>): Promise<void> {
  return page.evaluate((value) => {
    localStorage.setItem("__loreMockOpenDelays", JSON.stringify(value));
  }, delays);
}

/** Open the app, pick the mock vault, and wait for its book name to appear. */
export async function chooseMockVault(
  page: Page,
  bookName: string = DEFAULT_BOOK_NAME,
): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "选择书库文件夹" }).click();
  await expect(page.getByText(bookName, { exact: true })).toBeVisible();
}

export async function fillPrompt(
  page: Page,
  dialogName: string,
  label: string,
  value: string,
): Promise<void> {
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(label).fill(value);
  await dialog.getByRole("button", { name: /新建|导入|保存|修改/ }).click();
}

export function mobileBooks(page: Page) {
  return page.getByRole("list", { name: "书籍", exact: true }).getByRole("button");
}

export function tab(page: Page, title: string) {
  return page.locator(".lore-tab").filter({ hasText: title });
}

/** Open a desktop sidebar create/import menu and pick one item. */
export async function chooseSidebarMenu(
  page: Page,
  trigger: "新建" | "导入",
  item: string,
): Promise<void> {
  await page.locator(".lore-sidebar-toolbar").getByRole("button", { name: trigger }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: item, exact: true }).click();
}

/** Open a row's "更多操作" anchored menu and choose one action. */
export async function chooseRowAction(
  page: Page,
  scope: ReturnType<Page["locator"]>,
  item: string,
): Promise<void> {
  await scope.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: item, exact: true }).click();
}

/** Absolute scrollTop changes when CodeMirror re-estimates virtual lines.
 * Compare the passage and its actual screen offset across remounts. */
export function visiblePassage(page: Page) {
  return page.locator(".cm-scroller").evaluate((el) => {
    const box = el.getBoundingClientRect();
    const line = Array.from(
      el.querySelectorAll('.cm-chapter-body, [data-lore-kind="document"] .cm-line'),
    ).find((item) => {
      const rect = item.getBoundingClientRect();
      return !!item.textContent?.trim() && rect.top >= box.top + 4 && rect.top < box.bottom;
    });
    return line
      ? { text: line.textContent, offset: line.getBoundingClientRect().top - box.top }
      : null;
  });
}

export async function expectRestoredPassage(
  page: Page,
  saved: Awaited<ReturnType<typeof visiblePassage>>,
) {
  expect(saved?.text).toBeTruthy();
  await expect
    .poll(async () => {
      const current = await visiblePassage(page);
      return current && saved && current.text === saved.text
        ? Math.abs(current.offset - saved.offset)
        : Infinity;
    })
    .toBeLessThan(4);
}

export function scrollTop(page: Page): Promise<number> {
  return page.locator(".cm-scroller").evaluate((el) => el.scrollTop);
}

export async function setVanilla(page: Page, enabled: boolean): Promise<void> {
  await page.evaluate(async (value) => {
    const runtime = window.__loreWorkbench.runtime;
    await runtime.kernel.setVanilla(value);
  }, enabled);
}

export async function reloadMod(page: Page, modId: string): Promise<void> {
  await page.evaluate(async (id) => {
    const runtime = window.__loreWorkbench.runtime;
    await runtime.kernel.reloadMod(id);
  }, modId);
}

export function runtimeErrors(
  page: Page,
): Promise<Array<{ modId: string | null; event?: string }>> {
  return page.evaluate(() => {
    const runtime = window.__loreWorkbench.runtime;
    return runtime.errors.map((report) => ({ modId: report.modId, event: report.event }));
  });
}

export function slotOwners(page: Page, slotName: SlotName): Promise<Array<string | null>> {
  return page.evaluate((name) => {
    const runtime = window.__loreWorkbench.runtime;
    return runtime.kernel.ctx.slots.snapshot(name).map((entry) => entry.owner);
  }, slotName);
}

export function listedMods(page: Page): Promise<Array<[string, string]>> {
  return page.evaluate(() => {
    const runtime = window.__loreWorkbench.runtime;
    return runtime.kernel.listMods().map((mod) => [mod.id, mod.status]);
  });
}

/** Queue results for `pickImportFile`; `null` simulates cancelling the picker. */
export function queueDialogPaths(page: Page, paths: Array<string | null>): Promise<void> {
  return page.evaluate((values) => {
    window.__loreMock.dialogPaths.push(...values);
  }, paths);
}

export function failNextCommand(page: Page, command: string, code = "io"): Promise<void> {
  return page.evaluate(
    ({ name, errorCode }) => {
      window.__loreMock.failNext[name] = {
        code: errorCode,
        message: "forced failure",
      };
    },
    { name: command, errorCode: code },
  );
}

export async function externalEdit(
  page: Page,
  vaultPath: string,
  relPath: string,
  content: string,
  emit = true,
): Promise<void> {
  await page.evaluate(
    (input) => {
      window.__loreMockEmit.externalWrite(input);
    },
    { vaultPath, relPath, content, emit },
  );
}

export async function externalDelete(
  page: Page,
  vaultPath: string,
  relPath: string,
  emit = true,
): Promise<void> {
  await page.evaluate(
    (input) => {
      window.__loreMockEmit.externalDelete(input);
    },
    { vaultPath, relPath, emit },
  );
}

export function storedRecoveryLogs(
  page: Page,
): Promise<Record<string, { content: string; deviceName: string; savedAtMs: number }>> {
  return page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem("__loreMockRecovery") ?? "{}");
    } catch {
      return {};
    }
  });
}

/** Read through the attached workbench so the browser exercises the real storage adapter. */
export function reviewDrafts(page: Page) {
  return page.evaluate(async () => {
    const { workbench } = window.__loreWorkbench.runtime;
    const { entries } = await workbench.listDrafts();
    return Promise.all(
      entries.map(async ({ id, state, deviceName }) => {
        const { content } = await workbench.inspectDraft(id);
        return { state, deviceName, content };
      }),
    );
  });
}

export async function seedRecovery(
  page: Page,
  input: import("./fixtures/tauri-mock").MockRecoverySeed,
): Promise<void> {
  await page.evaluate((value) => {
    window.__loreMockEmit.seedRecovery(value);
  }, input);
}

export function calledCommands(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__loreMock.calls);
}

/** Let a mode change restore its snapshot before scrolling, then wait for
 * CodeMirror to measure and place the newly visible lines. */
export async function scrollAfterLayout(page: Page, offset: number) {
  await page.locator(".cm-scroller").evaluate(async (el, y) => {
    const frame = () =>
      new Promise((resolve) => el.ownerDocument.defaultView!.requestAnimationFrame(resolve));
    await frame();
    await frame();
    el.scrollTop = y;
    await frame();
    await frame();
  }, offset);
}
