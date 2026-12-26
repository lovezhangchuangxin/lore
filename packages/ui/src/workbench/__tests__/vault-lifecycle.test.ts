import { effectScope } from "vue";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { VaultTree } from "@loreapp/host";

import { createSessionStore } from "../sessions";
import { createWorkbenchStore, type WorkbenchStoreOptions } from "../workbench-store";
import {
  CHAPTER_A,
  CHAPTER_B,
  TREE,
  createBridge,
  createRuntime,
  flushMicrotasks,
} from "./fixtures/workbench";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function setup(options: Pick<WorkbenchStoreOptions, "beforeInitialize" | "shellKind"> = {}) {
  const host = createBridge();
  host.setPicker("/a");
  const runtime = createRuntime();
  const shell = effectScope();
  const store = shell.run(() =>
    createWorkbenchStore({
      bridge: host.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
      ...options,
    }),
  )!;
  onTestFinished(async () => {
    shell.stop();
    await store.dispose();
    await runtime.kernel.dispose();
  });
  return { host, store, shell, runtime, documents: runtime.kernel.documents };
}

function remember(path: string) {
  localStorage.setItem(
    "lore.sessions",
    JSON.stringify({
      [path]: { tabs: [CHAPTER_A, CHAPTER_B], activeId: CHAPTER_A },
    }),
  );
}

function stored() {
  return createSessionStore().get("/a");
}

function withDocuments(...titles: string[]): VaultTree {
  const documents = titles.map((title) => ({
    title,
    fileName: `${title}.md`,
    relPath: `${title}.md`,
  }));
  return { ...TREE, documents };
}

describe("workbench vault lifecycle", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it.each(["create", "rename"])(
    "keeps external changes when a stale %s result arrives last",
    async (operation) => {
      const { host, store } = setup();
      await store.chooseVault();
      await store.openEntry(CHAPTER_A, "甲");
      const entered = gate();
      const reply = gate();
      const mutate = async () => {
        entered.release();
        await reply.promise;
        return { tree: withDocuments("本地"), relPath: "本地.md" };
      };
      host.bridge.createDocument = mutate;
      host.bridge.renameEntry = mutate;
      const action =
        operation === "create"
          ? store.createDocument(null, "本地")
          : store.renameEntry("原名.md", "本地");
      await entered.promise;
      const latest = withDocuments("本地", "外部");
      const scan = vi.spyOn(host.bridge, "scanVault").mockResolvedValue(latest);
      host.files.set(CHAPTER_A, "同时改写");
      host.emitVaultChanged({
        vaultPath: "/a",
        changes: [{ relPath: CHAPTER_A, kind: "modified" }],
      });
      host.emitVaultChanged({
        vaultPath: "/a",
        changes: [{ relPath: "外部.md", kind: "modified" }],
      });
      await flushMicrotasks();
      expect(scan).not.toHaveBeenCalled();
      reply.release();
      await expect(action).resolves.toBe(true);
      await vi.waitFor(() => expect(store.docFor(CHAPTER_A)).toBe("同时改写"));
      expect(store.tree.value).toEqual(latest);
      expect(scan).toHaveBeenCalledOnce();
      if (operation === "rename")
        expect(store.pathChange.value).toEqual({ from: "原名.md", to: "本地.md" });
      else expect(store.activeId.value).toBe("本地.md");
    },
  );

  it("reconciles a scan already in flight when it finishes inside a mutation", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    const scanning = gate();
    const reply = gate();
    const latest = withDocuments("外部");
    const scan = vi
      .spyOn(host.bridge, "scanVault")
      .mockResolvedValue(latest)
      .mockImplementationOnce(async () => {
        await scanning.promise;
        return latest;
      });
    host.emitVaultChanged({ vaultPath: "/a", changes: [] });
    await flushMicrotasks();
    expect(scan).toHaveBeenCalledOnce();
    host.bridge.createBook = async () => {
      await reply.promise;
      return { tree: TREE, relPath: "示例书" };
    };
    const creating = store.createBook("示例书");
    scanning.release();
    await flushMicrotasks();
    reply.release();
    await expect(creating).resolves.toBe(true);
    await vi.waitFor(() => expect(store.tree.value).toEqual(latest));
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it("merges notifications even if an import fails immediately after they arrive", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    host.bridge.importDocument = async () => {
      host.files.set(CHAPTER_A, "替换后的文件");
      for (const kind of ["deleted", "modified"] as const) {
        host.emitVaultChanged({ vaultPath: "/a", changes: [{ relPath: CHAPTER_A, kind }] });
      }
      throw new Error("import failed");
    };
    await expect(store.importDocument("/source/设定.md", null, null)).resolves.toBe(false);
    await vi.waitFor(() => expect(store.docFor(CHAPTER_A)).toBe("替换后的文件"));
    expect(store.errorMessage.value).toContain("import failed");
    expect(host.calls.scans).toEqual(["/a", "/a"]);
    expect(store.activeTab.value?.conflict).toBe(false);
  });

  it("watches the first scan and replays notifications received before attachment", async () => {
    const { host, store } = setup();
    const latest = withDocuments("外部");
    const scan = vi
      .spyOn(host.bridge, "scanVault")
      .mockResolvedValue(latest)
      .mockImplementationOnce(async () => {
        if (host.calls.started.includes("/a")) {
          host.emitVaultChanged({
            vaultPath: "/a",
            changes: [{ relPath: "外部.md", kind: "modified" }],
          });
        }
        return TREE;
      });
    await store.chooseVault();
    await vi.waitFor(() => expect(store.tree.value).toEqual(latest));
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it("does not start watching before subscription, and releases a late subscription on disposal", async () => {
    const { host, store } = setup();
    const subscription = gate();
    const unsubscribe = vi.fn();
    const listen = vi.spyOn(host.bridge, "onVaultChanged").mockImplementationOnce(async () => {
      await subscription.promise;
      return unsubscribe;
    });
    const opening = store.chooseVault();
    await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce());
    const disposing = store.dispose();
    subscription.release();
    await Promise.all([opening, disposing]);
    expect(host.calls.started).toEqual([]);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(store.tree.value).toBeNull();
  });

  it("stops the watcher after an initial scan error and drops that attachment's batches", async () => {
    const { host, store } = setup();
    vi.spyOn(host.bridge, "scanVault").mockImplementationOnce(async () => {
      host.emitVaultChanged({ vaultPath: "/a", changes: [] });
      throw new Error("scan failed");
    });
    await store.chooseVault();
    expect(store.errorMessage.value).toContain("scan failed");
    expect(host.calls.stopped).toBe(1);
    expect(host.calls.registrations).toEqual([]);
    await store.chooseVault();
    await flushMicrotasks();
    expect(host.calls.scans).toEqual(["/a"]);
    expect(host.calls.started).toEqual(["/a", "/a"]);
  });

  it("rechecks the candidate under the new watcher before restoring its session", async () => {
    const { host, store } = setup();
    localStorage.setItem(
      "lore.sessions",
      JSON.stringify({ "/b": { tabs: ["新文档.md"], activeId: "新文档.md" } }),
    );
    await store.chooseVault();
    expect(host.calls.scans).toEqual(["/a"]);
    host.setPicker("/b");
    const latest = withDocuments("新文档");
    vi.spyOn(host.bridge, "scanVault").mockImplementation(async () =>
      host.calls.started.includes("/b") ? latest : TREE,
    );
    await store.chooseVault();
    expect(store.tree.value).toEqual(latest);
    expect(store.activeId.value).toBe("新文档.md");
  });

  it("replays changes to a restoring tab after its stale read and respects composition", async () => {
    const { host, store, runtime } = setup();
    remember("/a");
    const read = gate();
    const original = host.bridge.openFile;
    vi.spyOn(host.bridge, "openFile").mockImplementationOnce(async (...args) => {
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
    const original = host.bridge.openFile;
    vi.spyOn(host.bridge, "openFile").mockImplementationOnce(async (...args) => {
      await restore.promise;
      return original(...args);
    });
    const opening = store.chooseVault();
    await vi.waitFor(() => expect(store.tabs.value).toHaveLength(1));
    const path = "笔记.md";
    vi.mocked(host.bridge.openFile).mockImplementationOnce(async (...args) => {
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

  it("waits for retired saves and recovery clears and fences deleted paths through host completion", async () => {
    const { host, store, documents } = setup();
    await store.chooseVault();
    const saving = gate();
    const clearing = gate();
    const deleting = gate();
    vi.spyOn(host.bridge, "clearRecovery").mockImplementationOnce(async () => {
      await clearing.promise;
      return true;
    });
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "清理日志");
    await vi.waitFor(() => expect(host.calls.recoveryWrites).toHaveLength(1));
    await documents.close(CHAPTER_A);
    await documents.open(CHAPTER_B);
    documents.updateContent(CHAPTER_B, "保存中");
    const write = vi.spyOn(host.bridge, "saveFile").mockImplementationOnce(async () => {
      await saving.promise;
      return { hash: "saved", mtimeMs: 1 };
    });
    const saved = documents.save(CHAPTER_B);
    await flushMicrotasks();
    expect(write).toHaveBeenCalledOnce();
    documents.closeAll();
    host.bridge.deleteEntry = vi.fn(async () => {
      await deleting.promise;
    });
    const guard = vi.spyOn(documents, "withClosedPaths");
    const action = store.deleteEntry("示例书");
    await vi.waitFor(() => expect(guard).toHaveBeenCalledOnce());
    expect(host.bridge.deleteEntry).not.toHaveBeenCalled();
    await expect(documents.open("示例书")).rejects.toThrow("删除");
    saving.release();
    await saved;
    await flushMicrotasks();
    expect(host.bridge.deleteEntry).not.toHaveBeenCalled();
    clearing.release();
    await vi.waitFor(() => expect(host.bridge.deleteEntry).toHaveBeenCalledOnce());
    await expect(store.openEntry(CHAPTER_A, "甲")).resolves.toBe(false);
    await expect(documents.open(CHAPTER_B)).rejects.toThrow("删除");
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
    host.bridge.deleteEntry = vi.fn(async () => {
      await deleting.promise;
      throw new Error("read only");
    });
    const action = store.deleteEntry(CHAPTER_A);
    await vi.waitFor(() => expect(host.bridge.deleteEntry).toHaveBeenCalledOnce());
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
    const clear = vi.spyOn(host.bridge, "clearRecovery").mockImplementationOnce(async () => {
      await clearing.promise;
      return true;
    });
    host.bridge.deleteEntry = vi.fn(async () => undefined);
    documents.updateContent(CHAPTER_A, "待保存");
    await vi.waitFor(() => expect(host.calls.recoveryWrites).toHaveLength(1));
    const deleting = store.deleteEntry(CHAPTER_A);
    await vi.waitFor(() => expect(clear).toHaveBeenCalledOnce());
    await store.dispose();
    clearing.release();
    await expect(deleting).resolves.toBe(false);
    expect(host.bridge.deleteEntry).not.toHaveBeenCalled();
    expect(store.tree.value).toBeNull();
  });

  it("waits for the previous runtime even for a manual pick and reads the final session once", async () => {
    const previous = gate();
    const { host, store } = setup({ beforeInitialize: previous.promise });
    const opening = store.chooseVault();
    store.initialize();
    await store.chooseVault();
    expect(host.calls.listenerCount).toBe(0);
    expect(host.calls.scans).toEqual([]);
    remember("/a");
    previous.release();
    await opening;
    store.initialize();
    expect(host.calls.listenerCount).toBe(1);
    expect(host.calls.started).toEqual(["/a"]);
    expect(store.activeId.value).toBe(CHAPTER_A);
    expect(store.tabs.value.map(({ id }) => id)).toEqual([CHAPTER_A, CHAPTER_B]);
  });

  it("does not initialize or subscribe after disposal while waiting for the previous runtime", async () => {
    const previous = gate();
    const { host, store } = setup({ beforeInitialize: previous.promise });
    const opening = store.chooseVault();
    const disposing = store.dispose();
    expect(store.dispose()).toBe(disposing);
    previous.release();
    await Promise.all([disposing, opening]);
    store.initialize();
    expect(host.calls.scans).toEqual([]);
    expect(host.calls.listenerCount).toBe(0);
  });

  it("keeps the old vault live if the candidate scan fails", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    host.setPicker("/b");
    vi.spyOn(host.bridge, "scanVault").mockRejectedValueOnce(new Error("offline"));
    await store.chooseVault();
    expect(store.errorMessage.value).toContain("offline");
    expect(store.vaultPath.value).toBe("/a");
    expect(host.calls.stopped).toBe(0);
    expect(host.calls.registrations).toEqual(["/a"]);
    host.files.set(CHAPTER_A, "旧库仍会刷新");
    host.emitVaultChanged({ vaultPath: "/a", changes: [{ relPath: CHAPTER_A, kind: "modified" }] });
    await vi.waitFor(() => expect(store.docFor(CHAPTER_A)).toBe("旧库仍会刷新"));
  });

  it("clears a refresh error raised by the old vault while the picker was open", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    const picker = gate();
    vi.spyOn(host.bridge, "pickVaultFolder").mockImplementationOnce(async () => {
      await picker.promise;
      return "/b";
    });
    const switching = store.chooseVault();
    vi.spyOn(host.bridge, "scanVault").mockRejectedValueOnce(new Error("/a offline"));
    host.emitVaultChanged({ vaultPath: "/a", changes: [] });
    await vi.waitFor(() => expect(store.errorMessage.value).toContain("/a offline"));
    picker.release();
    await switching;
    expect(store.vaultPath.value).toBe("/b");
    expect(store.errorMessage.value).toBeNull();
  });

  it("does not publish a report while an import is opening or after disposal", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    host.bridge.importDocument = async () => ({
      tree: TREE,
      relPath: "设定.md",
      report: {
        sourceEncoding: "UTF-8",
        sourceNewline: "lf",
        sourceBom: false,
        lossy: false,
        chapters: 0,
        volumes: 0,
        isBook: false,
        usedFallback: false,
        warnings: [],
      },
    });
    const read = gate();
    const open = host.bridge.openFile;
    const opening = vi.spyOn(host.bridge, "openFile").mockImplementationOnce(async (...args) => {
      await read.promise;
      return open(...args);
    });
    const importing = store.importDocument("/source/设定.md", null, null);
    await vi.waitFor(() => expect(opening).toHaveBeenCalledOnce());
    expect(store.importReport.value).toBeNull();
    await store.dispose();
    read.release();
    await expect(importing).resolves.toBe(false);
    expect(store.importReport.value).toBeNull();
  });

  it("still opens and watches the vault when access to local storage is blocked", async () => {
    const { host, store } = setup();
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("Storage denied", "SecurityError");
    });
    await store.chooseVault();
    expect(store.errorMessage.value).toBeNull();
    expect(host.calls.started).toEqual(["/a"]);
    await expect(store.openEntry(CHAPTER_A, "甲")).resolves.toBe(true);
    expect(store.activeId.value).toBe(CHAPTER_A);
  });

  it("retries cleanup on disposal if stopping and replacing the desktop watcher both failed", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const stop = vi
      .spyOn(host.bridge, "stopWatching")
      .mockRejectedValueOnce(new Error("stop failed"));
    vi.spyOn(host.bridge, "startWatching").mockRejectedValueOnce(new Error("start failed"));
    host.setPicker("/b");
    await store.chooseVault();
    expect(store.vaultPath.value).toBe("/b");
    expect(store.errorMessage.value).toContain("stop failed");
    expect(store.errorMessage.value).toContain("start failed");
    await store.dispose();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(host.calls.activeListeners).toBe(0);
  });

  it("rescans once after a refused switch, including changes missed during flush", async () => {
    const { host, store, documents } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    await store.openEntry(CHAPTER_B, "乙");
    documents.updateContent(CHAPTER_B, "本地草稿");
    const save = gate();
    const saving = vi.spyOn(host.bridge, "saveFile").mockImplementationOnce(async () => {
      await save.promise;
      throw new Error("disk full");
    });
    host.setPicker("/b");
    const switching = store.chooseVault();
    await vi.waitFor(() => expect(saving).toHaveBeenCalledOnce());
    host.files.set(CHAPTER_A, "外部更新");
    host.emitVaultChanged({ vaultPath: "/a", changes: [{ relPath: CHAPTER_A, kind: "modified" }] });
    save.release();
    await switching;
    await vi.waitFor(() => expect(store.docFor(CHAPTER_A)).toBe("外部更新"));
    expect(store.docFor(CHAPTER_B)).toBe("本地草稿");
    expect(store.errorMessage.value).toContain("已取消切换书库");
    expect(host.calls.scans).toEqual(["/a", "/b", "/a"]);
    expect(host.calls.stopped).toBe(0);
    expect(host.calls.registrations).toEqual(["/a"]);
    expect(localStorage.getItem("lore.vaultPath")).toBe("/a");
  });

  it("drains a running refresh and invalidates queued events before reattaching the same path", async () => {
    const { host, store, documents } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    const applying = vi.spyOn(documents, "applyExternalChanges");
    const refresh = gate();
    const scans = vi.spyOn(host.bridge, "scanVault").mockImplementationOnce(async () => {
      await refresh.promise;
      throw new Error("stale");
    });
    const changes = [{ relPath: CHAPTER_A, kind: "deleted" as const }];
    host.emitVaultChanged({ vaultPath: "/other", changes });
    host.emitVaultChanged({ vaultPath: "/a", changes });
    host.emitVaultChanged({ vaultPath: "/a", changes });
    await flushMicrotasks();
    expect(scans).toHaveBeenCalledTimes(1);
    const reopening = store.chooseVault();
    await vi.waitFor(() => expect(scans).toHaveBeenCalledTimes(2));
    expect(host.calls.stopped).toBe(0);
    refresh.release();
    await reopening;
    // The third scan is the new attachment's baseline under its own watcher.
    expect(scans).toHaveBeenCalledTimes(3);
    expect(applying).not.toHaveBeenCalled();
    expect(store.errorMessage.value).toBeNull();
    expect(store.activeTab.value).toMatchObject({ id: CHAPTER_A, conflict: false });
    expect(host.calls.started).toEqual(["/a", "/a"]);
  });

  it("does not let a late open navigate to another instance of the same document", async () => {
    const { host, store, documents } = setup();
    await store.chooseVault();
    const read = gate();
    const open = host.bridge.openFile;
    vi.spyOn(host.bridge, "openFile").mockImplementationOnce(async (...args) => {
      await read.promise;
      return open(...args);
    });
    const first = store.openEntry(CHAPTER_A, "甲");
    const waiting = vi.spyOn(documents, "waitForPendingOpens");
    host.emitVaultChanged({ vaultPath: "/a", changes: [{ relPath: CHAPTER_A, kind: "deleted" }] });
    await vi.waitFor(() => expect(waiting).toHaveBeenCalledOnce());
    // A pending open can be cancelled by detach. A refresh waiting on that
    // open must not keep the switch from reaching detach in the first place.
    const switching = store.chooseVault();
    await vi.waitFor(() => expect(store.loading.value).toBe(false));
    await switching;
    await expect(store.openEntry(CHAPTER_A, "新甲")).resolves.toBe(true);
    read.release();
    await expect(first).resolves.toBe(false);
    expect(store.activeTab.value?.title).toBe("新甲");
    expect(store.activeTab.value?.conflict).toBe(false);
  });

  it("persists neither an incomplete restore nor a temporary close during rename", async () => {
    const { host, store, documents } = setup();
    remember("/a");
    const original = stored();
    const read = gate();
    const open = host.bridge.openFile;
    vi.spyOn(host.bridge, "openFile").mockImplementationOnce(async (...args) => {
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
    host.bridge.renameEntry = vi.fn(async () => {
      await rename.promise;
      const tree = JSON.parse(JSON.stringify(TREE).replaceAll(CHAPTER_B, relPath)) as VaultTree;
      return { relPath, tree };
    });
    const changing = store.renameEntry(CHAPTER_B, "规范:文件名");
    await vi.waitFor(() => expect(host.bridge.renameEntry).toHaveBeenCalledOnce());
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
    await expect(store.deleteEntry("示例书")).resolves.toBe(false);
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
    host.bridge.renameEntry = vi.fn(async () => {
      await rename.promise;
      return { tree: TREE, relPath: "新路径.md" };
    });
    const changing = store.renameEntry(CHAPTER_A, "新路径");
    await vi.waitFor(() => expect(host.bridge.renameEntry).toHaveBeenCalledOnce());
    await store.dispose();
    rename.release();
    await expect(changing).resolves.toBe(false);
    expect(host.calls.opened).toBe(1);
    expect(store.tree.value).toBeNull();
    expect(store.pathChange.value).toBeNull();
    expect(stored()).toEqual(before);
  });

  it("continues checking file notifications after a failed scan or editor synchronization", async () => {
    const { store, host, runtime } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    const emit = () =>
      host.emitVaultChanged({
        vaultPath: "/a",
        changes: [{ relPath: CHAPTER_A, kind: "modified" }],
      });
    host.files.set(CHAPTER_A, "目录扫描失败时仍可读");
    vi.spyOn(host.bridge, "scanVault").mockRejectedValueOnce(new Error("scan failed"));
    emit();
    await vi.waitFor(() => expect(store.docFor(CHAPTER_A)).toBe("目录扫描失败时仍可读"));
    expect(store.errorMessage.value).toContain("scan failed");
    runtime.editorCore.flushPendingChanges.mockRejectedValueOnce(new Error("flush failed"));
    host.files.set(CHAPTER_A, "下一批");
    emit();
    emit();
    await vi.waitFor(() => expect(store.docFor(CHAPTER_A)).toBe("下一批"));
    expect(store.errorMessage.value).toContain("flush failed");
  });

  it("coalesces mobile foreground checks across a shell remount and checks the newly attached vault", async () => {
    const { host, store, shell } = setup({ shellKind: "mobile" });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    remember("/b");
    await store.chooseVault();
    shell.stop();
    store.initialize();
    expect(host.calls.listenerCount).toBe(0);
    host.setPicker("/b");
    const switching = store.chooseVault();
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("visibilitychange"));
    await switching;
    await flushMicrotasks();
    expect(host.calls.scans).toEqual(["/a", "/b", "/b"]);
    expect(host.calls.started).toEqual([]);
    expect(host.calls.opened).toBe(4);
    await store.dispose();
    visibility.mockClear();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(visibility).not.toHaveBeenCalled();
  });
});
