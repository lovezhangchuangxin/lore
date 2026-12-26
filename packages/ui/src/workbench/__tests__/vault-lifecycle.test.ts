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

describe("workbench vault lifecycle", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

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
    expect(scans).toHaveBeenCalledTimes(2);
    expect(applying).not.toHaveBeenCalled();
    expect(store.errorMessage.value).toBeNull();
    expect(store.activeTab.value).toMatchObject({ id: CHAPTER_A, conflict: false });
    expect(host.calls.started).toEqual(["/a", "/a"]);
  });

  it("does not let a late open navigate to another instance of the same document", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    const read = gate();
    const open = host.bridge.openFile;
    vi.spyOn(host.bridge, "openFile").mockImplementationOnce(async (...args) => {
      await read.promise;
      return open(...args);
    });
    const first = store.openEntry(CHAPTER_A, "甲");
    await store.chooseVault();
    await expect(store.openEntry(CHAPTER_A, "新甲")).resolves.toBe(true);
    read.release();
    await expect(first).resolves.toBe(false);
    expect(store.activeTab.value?.title).toBe("新甲");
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
