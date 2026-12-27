import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DocumentRecovery } from "@loreapp/mod-api";
import type { VaultTree } from "@loreapp/host";
import type { DocumentStore } from "@loreapp/kernel";

import { setup, gate, remember, stored } from "./fixtures/setup";
import { CHAPTER_A, CHAPTER_B, TREE, committed, flushMicrotasks } from "./fixtures/workbench";

describe("workbench session restoration and persistence", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("only shows a recovery prompt for the active tab", async () => {
    const { store, documents } = setup();
    const files: Record<string, string> = { [CHAPTER_A]: "磁盘甲", [CHAPTER_B]: "磁盘乙" };
    const logs = new Map<string, DocumentRecovery>([
      [
        CHAPTER_A,
        {
          content: "恢复甲",
          savedAtMs: 1,
          deviceId: "other",
          deviceName: "另一台电脑",
          fromOtherDevice: true,
          stale: false,
        },
      ],
      [
        CHAPTER_B,
        {
          content: "恢复乙",
          savedAtMs: 1,
          deviceId: "other",
          deviceName: "另一台电脑",
          fromOtherDevice: true,
          stale: false,
        },
      ],
    ]);
    const documentStore: DocumentStore = {
      async open(relPath) {
        const content = files[relPath] as string;
        return {
          content,
          kind: "chapter",
          mtimeMs: 1000,
          hash: `hash:${content}`,
          encoding: "UTF-8",
          newline: "lf",
          bom: false,
          lossy: false,
        };
      },
      async save() {
        return { mtimeMs: 2000, hash: "hash:saved" };
      },
      recovery: {
        kind: "records",
        async read(relPath) {
          const draft = logs.get(relPath);
          const baseline = { mtimeMs: 1000, hash: "hash:" + files[relPath] };
          return { records: draft ? [{ token: relPath, draft, baseline }] : [], warnings: [] };
        },
        async write() {
          return "token";
        },
        async clear() {},
      },
    };
    documents.attachVault("/vault", documentStore);
    await documents.open(CHAPTER_A, { title: "第1章 初入" });
    await documents.open(CHAPTER_B, { title: "第2章 雨夜", activate: false });
    expect(store.recoveryPrompt.value?.id).toBe(CHAPTER_A);

    await documents.activate(CHAPTER_B);
    expect(store.recoveryPrompt.value?.id).toBe(CHAPTER_B);
    store.dismissRecovery(CHAPTER_B);
    // A background tab still has a recovery prompt, but must not steal focus.
    expect(store.recoveryPrompt.value).toBeNull();
    await documents.activate(CHAPTER_A);
    expect(store.recoveryPrompt.value?.id).toBe(CHAPTER_A);
    expect(documents.detachIfSettled()).toBe(true);
  });

  it("replays changes to a restoring tab after its stale read and respects composition", async () => {
    const { host, store, runtime } = setup();
    remember("/a");
    const read = gate();
    const original = host.storage.open;
    vi.spyOn(host.storage, "open").mockImplementationOnce(async (...args) => {
      const initial = await original(...args);
      await read.promise;
      return initial;
    });
    const opening = store.chooseVault();
    await vi.waitFor(() => expect(store.tabs.value).toHaveLength(1));
    expect(host.calls.started).toEqual(["/a"]);
    host.files.set(CHAPTER_A, "恢复时更新");
    host.emitVaultChanged({ vaultPath: "/a", changes: [{ relPath: CHAPTER_A, kind: "modified" }] });
    await flushMicrotasks();
    expect(host.calls.scans).toEqual(["/a"]);
    runtime.startComposition();
    read.release();
    await opening;
    await flushMicrotasks();
    expect(store.docFor(CHAPTER_A)).toBe(`内容：${CHAPTER_A}`);
    runtime.endComposition();
    await vi.waitFor(() => expect(store.docFor(CHAPTER_A)).toBe("恢复时更新"));
    expect(host.calls.opened).toBe(3);
  });

  it("checks a manual open still reading when the rest of the session has recovered", async () => {
    const { host, store } = setup();
    remember("/a");
    const restore = gate();
    const manual = gate();
    const original = host.storage.open;
    vi.spyOn(host.storage, "open").mockImplementationOnce(async (...args) => {
      await restore.promise;
      return original(...args);
    });
    const opening = store.chooseVault();
    await vi.waitFor(() => expect(store.tabs.value).toHaveLength(1));
    const path = "笔记.md";
    vi.mocked(host.storage.open).mockImplementationOnce(async (...args) => {
      const initial = await original(...args);
      await manual.promise;
      return initial;
    });
    const reading = store.openEntry(path, "笔记");
    host.files.set(path, "手动打开时改写");
    host.emitVaultChanged({ vaultPath: "/a", changes: [{ relPath: path, kind: "modified" }] });
    restore.release();
    await opening;
    await vi.waitFor(() => expect(host.calls.scans).toEqual(["/a", "/a"]));
    manual.release();
    await reading;
    await vi.waitFor(() => expect(store.docFor(path)).toBe("手动打开时改写"));
    expect(store.activeId.value).toBe(path);
  });

  it("reports corrupt tab data and keeps the original unchanged after new tabs open", async () => {
    const { store } = setup();
    const damaged = JSON.stringify({ "/a": { tabs: [CHAPTER_A], activeId: 3 } });
    localStorage.setItem("lore.sessions", damaged);
    await store.chooseVault();
    expect(store.errorMessage.value).toContain("标签");
    expect(store.tabs.value).toHaveLength(0);
    await store.openEntry(CHAPTER_B, "乙");
    expect(localStorage.getItem("lore.sessions")).toBe(damaged);
  });

  it("does not reopen either end of a pending rename over the recovery barrier", async () => {
    const { host, store } = setup();
    remember("/a");
    const bind = host.bridge.bindVault;
    vi.spyOn(host.bridge, "bindVault").mockImplementation((path, id) => {
      const storage = bind(path, id);
      if (storage.recovery.kind === "records")
        storage.recovery.pendingRename = async () => ({
          from: "旧.md",
          to: CHAPTER_A,
          token: "evidence",
          message: "待核对",
        });
      return storage;
    });
    await store.chooseVault();
    expect(store.pendingRename.value?.to).toBe(CHAPTER_A);
    expect(store.tabs.value.map((t) => t.id)).toEqual([CHAPTER_B]);
    expect(store.activeId.value).toBe(CHAPTER_B);
  });

  it("persists neither an incomplete restore nor a temporary close during rename", async () => {
    const { host, store, documents } = setup();
    remember("/a");
    const original = stored();
    const read = gate();
    const open = host.storage.open;
    vi.spyOn(host.storage, "open").mockImplementationOnce(async (...args) => {
      await read.promise;
      return open(...args);
    });
    const loading = store.chooseVault();
    await vi.waitFor(() => expect(store.tabs.value).toHaveLength(1));
    await store.openEntry(CHAPTER_B, "乙");
    expect(stored()).toEqual(original);
    read.release();
    await loading;
    expect(store.activeId.value).toBe(CHAPTER_B);
    const restored = documents.session();
    expect(stored()).toEqual(restored);

    const rename = gate();
    const relPath = "示例书/正文/规范_文件名.md";
    host.storage.mutate = vi.fn(async () => {
      await rename.promise;
      const tree = JSON.parse(JSON.stringify(TREE).replaceAll(CHAPTER_B, relPath)) as VaultTree;
      host.bridge.scanVault = async () => tree;
      return committed(relPath, { kind: "renamed" });
    });
    const prepared = await store.prepareEntry(CHAPTER_B, "rename");
    expect(prepared).not.toBeNull();
    const changing = prepared!.apply("规范:文件名");
    await vi.waitFor(() => expect(host.storage.mutate).toHaveBeenCalledOnce());
    expect(store.tabs.value).toHaveLength(1);
    expect(stored()).toEqual(restored);
    rename.release();
    await expect(changing).resolves.toBe(true);
    expect(stored()).toEqual({ tabs: [CHAPTER_A, relPath], activeId: relPath });
    expect(store.pathChange.value).toEqual({ from: CHAPTER_B, to: relPath });
  });

  it("resumes session persistence even if closing a tab throws partway through a path change", async () => {
    const { store, documents } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    await store.openEntry(CHAPTER_B, "乙");
    const close = documents.close.bind(documents);
    vi.spyOn(documents, "close")
      .mockImplementationOnce(close)
      .mockRejectedValueOnce(new Error("interrupted"));
    const prepared = await store.prepareEntry("示例书", "delete");
    expect(prepared).not.toBeNull();
    await expect(prepared!.apply()).resolves.toBe(false);
    expect(store.errorMessage.value).toContain("interrupted");
    expect(store.activeId.value).toBe(CHAPTER_B);
    expect(stored()).toEqual(documents.session());
    await documents.close(CHAPTER_B);
    expect(stored()).toEqual({ tabs: [CHAPTER_A], activeId: CHAPTER_A });
  });

  it("does not reopen tabs, apply a result or persist an empty session after disposal during rename", async () => {
    const { store, host } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    const before = stored();
    const rename = gate();
    host.storage.mutate = vi.fn(async () => {
      await rename.promise;
      return committed("新路径.md", { kind: "renamed" });
    });
    const prepared = await store.prepareEntry(CHAPTER_A, "rename");
    expect(prepared).not.toBeNull();
    const changing = prepared!.apply("新路径");
    await vi.waitFor(() => expect(host.storage.mutate).toHaveBeenCalledOnce());
    await store.dispose();
    rename.release();
    await expect(changing).resolves.toBe(false);
    expect(host.calls.opened).toBe(1);
    expect(store.tree.value).toBeNull();
    expect(store.pathChange.value).toBeNull();
    expect(stored()).toEqual(before);
  });
});
