import { nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { VaultTree } from "@loreapp/host";

import { setup, gate, remember, withDocuments } from "./fixtures/setup";
import {
  CHAPTER_A,
  TREE,
  createBridge,
  committed,
  rejected,
  flushMicrotasks,
} from "./fixtures/workbench";

describe("workbench external changes", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("refreshes both paths of an image when the book is renamed locally", async () => {
    const { store, host, runtime } = setup();
    await store.chooseVault();
    const paths = ["示例书/图.png", "新书/图.png", "资料/图.png"];
    const before = paths.map(store.imageRevision);
    host.storage.mutate = async () => committed("新书", { kind: "renamed" });
    const prepared = await store.prepareEntry("示例书", "rename");
    expect(await prepared!.apply("新书")).toBe(true);
    const after = paths.map(store.imageRevision);
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[2]).toBe(before[2]);
    expect(runtime.editorCore.invalidateDecorations).toHaveBeenCalledOnce();
  });

  it.each(["create", "rename"])(
    "keeps external changes when a stale %s result arrives last",
    async (operation) => {
      const { host, store } = setup();
      const sourceTree = withDocuments("原名");
      host.bridge.scanVault = async () => sourceTree;
      await store.chooseVault();
      await store.openEntry(CHAPTER_A, "甲");
      const entered = gate();
      const reply = gate();
      const mutate = async () => {
        entered.release();
        await reply.promise;
        return committed("本地.md", { kind: operation === "create" ? "created" : "renamed" });
      };
      host.storage.mutate = mutate;
      let action: Promise<boolean>;
      if (operation === "create") action = store.createDocument(null, "本地");
      else {
        const prepared = await store.prepareEntry("原名.md", "rename");
        expect(prepared).not.toBeNull();
        action = prepared!.apply("本地");
      }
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
      expect(scan).toHaveBeenCalledTimes(2); // publication refresh, then the deferred watcher batch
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
    host.storage.mutate = async () => {
      await reply.promise;
      return committed("示例书", { kind: "created" });
    };
    const creating = store.createBook("示例书");
    scanning.release();
    await flushMicrotasks();
    reply.release();
    await expect(creating).resolves.toBe(true);
    await vi.waitFor(() => expect(store.tree.value).toEqual(latest));
    expect(scan).toHaveBeenCalledTimes(3);
  });

  it("merges notifications even if an import fails immediately after they arrive", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    host.storage.mutate = async () => {
      host.files.set(CHAPTER_A, "替换后的文件");
      for (const kind of ["deleted", "modified"] as const) {
        host.emitVaultChanged({ vaultPath: "/a", changes: [{ relPath: CHAPTER_A, kind }] });
      }
      return rejected("import failed");
    };
    await expect(store.importDocument("/source/设定.md", null, null)).resolves.toBe(false);
    await vi.waitFor(() => expect(store.docFor(CHAPTER_A)).toBe("替换后的文件"));
    expect(store.errorMessage.value).toContain("import failed");
    expect(host.calls.scans).toEqual(["/a", "/a"]);
    expect(store.activeTab.value?.conflict).toBe(false);
  });

  it("keeps the returned path and tree when an older scan completes after a rename", async () => {
    const host = createBridge();
    host.setPicker("/vault");
    const { store, documents } = setup({ host });
    await store.chooseVault();
    await documents.open(CHAPTER_A);
    let finishScan!: () => void;
    host.bridge.scanVault = () =>
      new Promise((resolve) => {
        finishScan = () => resolve(TREE);
      });
    host.emitVaultChanged({ vaultPath: "/vault", changes: [] });
    await flushMicrotasks();
    const newPath = "示例书/正文/新_名.md";
    const tree = JSON.parse(JSON.stringify(TREE).replaceAll(CHAPTER_A, newPath)) as VaultTree;
    host.bridge.scanVault = vi.fn(async () => tree);
    host.storage.mutate = vi.fn(async () => committed(newPath, { kind: "renamed" }));
    const prepared = await store.prepareEntry(CHAPTER_A, "rename");
    expect(prepared).not.toBeNull();
    await expect(prepared!.apply("新:名")).resolves.toBe(true);
    finishScan();
    await flushMicrotasks();
    expect(store.tree.value).toEqual(tree);
    expect(documents.session()).toEqual({ tabs: [newPath], activeId: newPath });
  });

  it("re-scans on mobile foreground and retries a check skipped while loading or busy", async () => {
    localStorage.setItem("lore.vaultPath", "/vault");
    localStorage.setItem(
      "lore.sessions",
      JSON.stringify({ "/vault": { tabs: [CHAPTER_A], activeId: CHAPTER_A } }),
    );
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    let resolveFirst!: (tree: VaultTree) => void;
    const firstScan = new Promise<VaultTree>((resolve) => {
      resolveFirst = resolve;
    });
    let scans = 0;
    const context = createBridge({
      async scan() {
        scans += 1;
        return scans === 1 ? firstScan : TREE;
      },
    });
    context.files.set(CHAPTER_A, "初始内容");
    const { store } = setup({ host: context, shellKind: "mobile" });
    store.initialize();
    expect(store.loading.value).toBe(true);

    // Foreground event during the initial load must be remembered and retried.
    document.dispatchEvent(new Event("visibilitychange"));
    await nextTick();
    resolveFirst(TREE);
    await vi.waitFor(() => {
      expect(store.loading.value).toBe(false);
      expect(store.activeTab.value?.id).toBe(CHAPTER_A);
      expect(scans).toBeGreaterThanOrEqual(2);
    });
    expect(context.calls.started).toEqual([]);
    const afterLoadScans = scans;

    // Foreground event while an action holds `busy` retries once idle.
    context.files.set(CHAPTER_A, "外部更新");
    store.busy.value = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await nextTick();
    expect(scans).toBe(afterLoadScans);
    store.busy.value = false;
    await vi.waitFor(() => {
      expect(store.docFor(CHAPTER_A)).toBe("外部更新");
    });
    expect(visibility).toHaveBeenCalled();
  });

  it("waits for IME composition and flushes pending edits before external reload", async () => {
    localStorage.setItem("lore.vaultPath", "/vault");
    localStorage.setItem(
      "lore.sessions",
      JSON.stringify({ "/vault": { tabs: [CHAPTER_A], activeId: CHAPTER_A } }),
    );
    const context = createBridge();
    context.files.set(CHAPTER_A, "初始内容");
    const { store, runtime } = setup({ host: context });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.activeTab.value?.id).toBe(CHAPTER_A);
      expect(store.loading.value).toBe(false);
    });

    runtime.editorCore.flushPendingChanges.mockClear();
    context.files.set(CHAPTER_A, "外部重载");
    runtime.startComposition();
    context.emitVaultChanged({
      vaultPath: "/vault",
      changes: [{ relPath: CHAPTER_A, kind: "modified" }],
    });
    await vi.waitFor(() => {
      expect(context.calls.scans.length).toBeGreaterThanOrEqual(2);
    });
    await flushMicrotasks();
    expect(runtime.editorCore.flushPendingChanges).not.toHaveBeenCalled();
    expect(store.docFor(CHAPTER_A)).toBe("初始内容");

    runtime.endComposition();
    await vi.waitFor(() => {
      expect(store.docFor(CHAPTER_A)).toBe("外部重载");
    });
    expect(runtime.editorCore.flushPendingChanges).toHaveBeenCalled();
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
