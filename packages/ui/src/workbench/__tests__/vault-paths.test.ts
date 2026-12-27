import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setup, gate, stored } from "./fixtures/setup";
import {
  CHAPTER_A,
  CHAPTER_B,
  createBridge,
  committed,
  rejected,
  sourceToken,
  flushMicrotasks,
} from "./fixtures/workbench";

describe("workbench path reservations", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("prevents SAF from adopting live destination tabs after an external deletion", async () => {
    const host = createBridge();
    host.setPicker("content://provider/tree/1");
    const tree = {
      books: [],
      directories: [
        {
          entryKey: "1".repeat(64),
          name: "资料",
          relPath: "资料",
          directories: [],
          documents: [
            {
              entryKey: "2".repeat(64),
              title: "原稿",
              relPath: "资料/原稿.md",
              fileName: "原稿.md",
            },
            {
              entryKey: "3".repeat(64),
              title: "副本",
              relPath: "资料/副本.md",
              fileName: "副本.md",
            },
          ],
        },
        { entryKey: "4".repeat(64), name: "笔记", relPath: "笔记", directories: [], documents: [] },
      ],
      documents: [],
      notices: [],
    };
    host.bridge.scanVault = async () => tree;
    host.storage.mutate = vi.fn();
    const { store, documents } = setup({ host, shellKind: "mobile" });
    await store.chooseVault();
    await documents.open("资料/原稿.md");
    const rename1 = await store.prepareEntry("笔记", "rename");
    expect(rename1).not.toBeNull();
    expect(await rename1!.apply("资料")).toBe(false);
    const rename2 = await store.prepareEntry("资料/副本.md", "rename");
    expect(rename2).not.toBeNull();
    expect(await rename2!.apply("原稿.MD")).toBe(false);
    expect(await store.createDocument("资料", "原稿")).toBe(false);
    expect(await store.createDirectory(null, "资料")).toBe(false);
    expect(host.storage.mutate).not.toHaveBeenCalled();
    expect(documents.getText("资料/原稿.md")).toContain("资料/原稿.md");
    expect(store.errorMessage.value).toContain("文档状态已变化");
  });

  it("fences both SAF paths while renaming without locking siblings", async () => {
    const host = createBridge();
    host.setPicker("content://provider/tree/1");
    let finish!: () => void;
    host.storage.mutate = vi.fn(
      () =>
        new Promise<ReturnType<typeof committed>>((resolve) => {
          finish = () => resolve(committed("新书", { kind: "renamed" }));
        }),
    );
    const { store, documents } = setup({ host, shellKind: "mobile" });
    await store.chooseVault();
    const prepared = await store.prepareEntry("示例书", "rename");
    expect(prepared).not.toBeNull();
    const change = prepared!.apply("新书");
    await vi.waitFor(() => expect(host.storage.mutate).toHaveBeenCalledOnce());
    await expect(documents.open("新书/稿.md")).rejects.toThrow("正在重命名");
    await expect(documents.open("示例书/稿.md")).rejects.toThrow("正在重命名");
    await documents.open("示例书外/稿.md");
    finish();
    expect(await change).toBe(true);
    await documents.open("新书/稿.md");
    expect(documents.session().tabs).toEqual(["示例书外/稿.md", "新书/稿.md"]);
  });

  it("drains a just-closed tab's recovery queue and fences late opens until rename completes", async () => {
    const host = createBridge();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    host.setPicker("/vault");
    const { store, documents } = setup({ host });
    let clear!: () => void;
    host.storage.clear = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          clear = () => resolve(true);
        }),
    );
    let finish!: () => void;
    const rename = vi.fn(
      () =>
        new Promise<ReturnType<typeof committed>>((resolve) => {
          finish = () => resolve(committed("新书", { kind: "renamed" }));
        }),
    );
    host.storage.mutate = rename;
    await store.chooseVault();
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "待保存");
    await vi.waitFor(() => expect(host.calls.recoveryWrites).toHaveLength(1));
    await documents.close(CHAPTER_A);
    expect(host.storage.clear).toHaveBeenCalledOnce();
    const preparing = store.prepareEntry("示例书", "rename");
    await flushMicrotasks();
    expect(rename).not.toHaveBeenCalled();
    clear();
    const prepared = await preparing;
    expect(prepared).not.toBeNull();
    const changing = prepared!.apply("新书");
    await flushMicrotasks();
    await vi.waitFor(() =>
      expect(rename).toHaveBeenCalledExactlyOnceWith(
        { kind: "rename", relPath: "示例书", newName: "新书", expected: sourceToken },
        [],
      ),
    );
    await expect(documents.open(CHAPTER_B)).rejects.toThrow("正在重命名");
    await documents.open("示例书外/笔记.md");
    finish();
    await expect(changing).resolves.toBe(true);
    expect(documents.session().tabs).toEqual(["示例书外/笔记.md"]);
  });

  it("waits for retired saves and recovery clears and fences deleted paths through host completion", async () => {
    const { host, store, documents } = setup();
    await store.chooseVault();
    const saving = gate();
    const clearing = gate();
    const deleting = gate();
    vi.spyOn(host.storage, "clear").mockImplementationOnce(async () => {
      await clearing.promise;
      return true;
    });
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "清理日志");
    await vi.waitFor(() => expect(host.calls.recoveryWrites).toHaveLength(1));
    await documents.close(CHAPTER_A);
    await documents.open(CHAPTER_B);
    documents.updateContent(CHAPTER_B, "保存中");
    const write = vi.spyOn(host.storage, "save").mockImplementationOnce(async () => {
      await saving.promise;
      return { version: { hash: "saved", mtimeMs: 1 }, warning: null };
    });
    const saved = documents.save(CHAPTER_B);
    await flushMicrotasks();
    expect(write).toHaveBeenCalledOnce();
    host.storage.mutate = vi.fn(async () => {
      await deleting.promise;
      return committed("示例书", { kind: "deleted" });
    });
    const guard = vi.spyOn(documents, "withClosedPaths");
    const preparing = store.prepareEntry("示例书", "delete");
    await flushMicrotasks();
    expect(guard).not.toHaveBeenCalled();
    expect(host.storage.mutate).not.toHaveBeenCalled();
    saving.release();
    await saved;
    await flushMicrotasks();
    expect(guard).not.toHaveBeenCalled();
    clearing.release();
    const prepared = await preparing;
    expect(prepared).not.toBeNull();
    const action = prepared!.apply();
    await vi.waitFor(() => expect(host.storage.mutate).toHaveBeenCalledOnce());
    expect(guard).toHaveBeenCalledOnce();
    await expect(documents.open("示例书")).rejects.toThrow("删除");
    await expect(store.openEntry(CHAPTER_A, "甲")).resolves.toBe(false);
    await expect(documents.open(CHAPTER_A)).rejects.toThrow("删除");
    await documents.open("示例书外/笔记.md");
    deleting.release();
    await expect(action).resolves.toBe(true);
    expect(documents.session().tabs).toEqual(["示例书外/笔记.md"]);
    expect(store.pathChange.value).toEqual({ from: "示例书", to: null });
  });

  it("releases the path before restoring the active tab after a failed deletion", async () => {
    const { host, store, documents } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    const before = stored();
    const deleting = gate();
    host.storage.mutate = vi.fn(async () => {
      await deleting.promise;
      return rejected("read only");
    });
    const prepared = await store.prepareEntry(CHAPTER_A, "delete");
    expect(prepared).not.toBeNull();
    const action = prepared!.apply();
    await vi.waitFor(() => expect(host.storage.mutate).toHaveBeenCalledOnce());
    await expect(documents.open(CHAPTER_A)).rejects.toThrow("删除");
    deleting.release();
    await expect(action).resolves.toBe(false);
    expect(store.errorMessage.value).toContain("read only");
    expect(store.activeId.value).toBe(CHAPTER_A);
    expect(stored()).toEqual(before);
  });

  it("cancels a deletion on disposal while waiting for the closed tab's recovery clear", async () => {
    const { host, store, documents } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    const clearing = gate();
    const clear = vi.spyOn(host.storage, "clear").mockImplementationOnce(async () => {
      await clearing.promise;
      return true;
    });
    host.storage.mutate = vi.fn(async () => committed(CHAPTER_A, { kind: "deleted" }));
    documents.updateContent(CHAPTER_A, "待保存");
    await vi.waitFor(() => expect(host.calls.recoveryWrites).toHaveLength(1));
    const preparing = store.prepareEntry(CHAPTER_A, "delete");
    await vi.waitFor(() => expect(clear).toHaveBeenCalledOnce());
    await store.dispose();
    clearing.release();
    await expect(preparing).resolves.toBeNull();
    expect(host.storage.mutate).not.toHaveBeenCalled();
    expect(store.tree.value).toBeNull();
  });
});
