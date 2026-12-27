import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

import { original, start } from "./workbench-ipc";

it("saves input committed before window destroy and locks out input typed during destroy", async () => {
  const { store, bridge, docs, read, close, attach } = await start();
  vi.useFakeTimers();
  expect(await store.openEntry(original, original)).toBe(true);
  let finish!: () => void;
  let signal!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const begun = new Promise<void>((resolve) => {
    signal = resolve;
  });
  bridge.destroyWindow = async () => {
    signal();
    await pending;
    await close();
  };
  docs.updateContent(original, "首次输入");
  docs.updateContent(original, "最后输入");
  const ended = store.closeWindow();
  await begun;
  expect(() => docs.updateContent(original, "销毁中的输入")).toThrow("正在退出");
  finish();
  expect(await ended).toBe(true);
  const fresh = await attach();
  const { entries } = await fresh.store.listDrafts();
  expect(read(original)).toBe("最后输入");
  expect(entries).toEqual([]);
});

it("unlocks editing when destroying the window fails", async () => {
  const { store, bridge, docs } = await start();
  vi.useFakeTimers();
  expect(await store.openEntry(original, original)).toBe(true);
  bridge.destroyWindow = async () => {
    throw new Error("窗口忙");
  };
  expect(await store.closeWindow()).toBe(false);
  expect(store.errorMessage.value).toContain("关闭窗口失败");
  docs.updateContent(original, "失败后继续输入");
  expect(store.docFor(original)).toBe("失败后继续输入");
});

it("removes destructive public API bypasses and keeps a dirty document attached", async () => {
  const { store, docs, read, trace } = await start();
  vi.useFakeTimers();
  expect("renameEntry" in store).toBe(false);
  expect("renameChapterTitle" in store).toBe(false);
  expect("deleteEntry" in store).toBe(false);
  expect("closeAll" in docs).toBe(false);
  expect("detachVault" in docs).toBe(false);
  expect(await store.openEntry(original, original)).toBe(true);
  const before = read(original);
  docs.updateContent(original, "刚输入的内容");
  expect(docs.detachIfSettled()).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(store.docFor(original)).toBe("刚输入的内容");
  expect(read(original)).toBe("刚输入的内容");
  expect(read(original)).not.toBe(before);
  expect(trace).toContain("write_recovery");
  expect(trace).toContain("save_file");
});

it("requires a fresh confirmation when the disk changes after preparing delete", async () => {
  const { store, root, read, trace } = await start();
  const pending = await store.prepareEntry(original, "delete");
  expect(pending).not.toBeNull();
  writeFileSync(join(root, original), "另一稿，应保留");
  expect(await pending!.apply()).toBe(false);
  expect(existsSync(join(root, original))).toBe(true);
  expect(read(original)).toBe("另一稿，应保留");
  expect(trace).toContain("mutate_vault");
  expect(await store.prepareEntry("../越界.md", "delete")).toBeNull();
});
