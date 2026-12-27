import { nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DocumentRecovery } from "@loreapp/mod-api";
import type { BookSummary, VaultTree } from "@loreapp/host";
import { Kernel, type DocumentStore } from "@loreapp/kernel";

import { fallbackVaultId } from "../document-store";
import { createWorkbenchStore } from "../workbench-store";
import {
  CHAPTER_A,
  CHAPTER_B,
  TREE,
  createRuntime,
  createBridge,
  committed,
  sourceToken,
  flushMicrotasks,
} from "./fixtures/workbench";

function treeChapter(volume: string, index: number) {
  const name = `第${index + 1}章 故事`;
  return {
    entryKey: (index + 10).toString(16).padStart(64, "0"),
    title: name,
    relPath: `示例书/正文/${volume}/${name}.md`,
    fileName: `${name}.md`,
  };
}

function treeVolume(book: BookSummary, index: number) {
  const found = book.volumes[index];
  if (!found) {
    throw new Error("卷不存在");
  }
  return found;
}

/** A book whose `count` chapters are spread evenly over two volumes. */
function treeWithVolumes(count: number): VaultTree {
  const half = count / 2;
  const volume = (name: string) => ({
    entryKey: "f".repeat(64),
    name,
    relPath: `示例书/正文/${name}`,
    chapters: Array.from({ length: half }, (_, index) => treeChapter(name, index)),
  });
  return {
    ...TREE,
    books: [
      {
        ...TREE.books[0],
        chapters: [],
        volumes: [volume("第一卷 起势"), volume("第二卷 风起")],
      },
    ],
  } as unknown as VaultTree;
}

/** The same book with one more chapter at the end of `volume`. */
function treeWithNewChapter(base: VaultTree, volume: string, title: string): VaultTree {
  const book = base.books[0];
  if (!book) {
    throw new Error("书不存在");
  }
  const created = {
    entryKey: "e".repeat(64),
    title,
    relPath: `示例书/正文/${volume}/${title}.md`,
    fileName: `${title}.md`,
  };
  return {
    ...base,
    books: [
      {
        ...book,
        volumes: book.volumes.map((entry) =>
          entry.name === volume ? { ...entry, chapters: [...entry.chapters, created] } : entry,
        ),
      },
    ],
  } as unknown as VaultTree;
}

const kernels: Kernel[] = [];
const workbenches: ReturnType<typeof createWorkbenchStore>[] = [];

function createTrackedWorkbench(options: Parameters<typeof createWorkbenchStore>[0]) {
  const workbench = createWorkbenchStore(options);
  workbenches.push(workbench);
  return workbench;
}

describe("useWorkbench store", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(async () => {
    for (const workbench of workbenches.splice(0)) await workbench.dispose();
    for (const kernel of kernels.splice(0)) {
      await kernel.dispose();
    }
    vi.restoreAllMocks();
  });

  it("prevents SAF from adopting live destination tabs after an external deletion", async () => {
    const { kernel, runtime } = createRuntime();
    kernels.push(kernel);
    const host = createBridge();
    host.setPicker("content://provider/tree/1");
    const { bridge } = host;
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
    const store = createTrackedWorkbench({ bridge, runtime, shellKind: "mobile" });
    await store.chooseVault();
    await kernel.documents.open("资料/原稿.md");
    const rename1 = await store.prepareEntry("笔记", "rename");
    expect(rename1).not.toBeNull();
    expect(await rename1!.apply("资料")).toBe(false);
    const rename2 = await store.prepareEntry("资料/副本.md", "rename");
    expect(rename2).not.toBeNull();
    expect(await rename2!.apply("原稿.MD")).toBe(false);
    expect(await store.createDocument("资料", "原稿")).toBe(false);
    expect(await store.createDirectory(null, "资料")).toBe(false);
    expect(host.storage.mutate).not.toHaveBeenCalled();
    expect(kernel.documents.getText("资料/原稿.md")).toContain("资料/原稿.md");
    expect(store.errorMessage.value).toContain("文档状态已变化");
  });

  it("fences both SAF paths while renaming without locking siblings", async () => {
    const { kernel, runtime } = createRuntime();
    kernels.push(kernel);
    const host = createBridge();
    host.setPicker("content://provider/tree/1");
    const { bridge } = host;
    let finish!: () => void;
    host.storage.mutate = vi.fn(
      () =>
        new Promise<ReturnType<typeof committed>>((resolve) => {
          finish = () => resolve(committed("新书", { kind: "renamed" }));
        }),
    );
    const store = createTrackedWorkbench({ bridge, runtime, shellKind: "mobile" });
    await store.chooseVault();
    const prepared = await store.prepareEntry("示例书", "rename");
    expect(prepared).not.toBeNull();
    const change = prepared!.apply("新书");
    await vi.waitFor(() => expect(host.storage.mutate).toHaveBeenCalledOnce());
    await expect(kernel.documents.open("新书/稿.md")).rejects.toThrow("正在重命名");
    await expect(kernel.documents.open("示例书/稿.md")).rejects.toThrow("正在重命名");
    await kernel.documents.open("示例书外/稿.md");
    finish();
    expect(await change).toBe(true);
    await kernel.documents.open("新书/稿.md");
    expect(kernel.documents.session().tabs).toEqual(["示例书外/稿.md", "新书/稿.md"]);
  });

  it("drains a just-closed tab's recovery queue and fences late opens until rename completes", async () => {
    const { runtime, kernel } = createRuntime();
    kernels.push(kernel);
    const host = createBridge();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    host.setPicker("/vault");
    const store = createTrackedWorkbench({ bridge: host.bridge, runtime, shellKind: "desktop" });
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
    await kernel.documents.open(CHAPTER_A);
    kernel.documents.updateContent(CHAPTER_A, "待保存");
    await vi.waitFor(() => expect(host.calls.recoveryWrites).toHaveLength(1));
    await kernel.documents.close(CHAPTER_A);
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
    await expect(kernel.documents.open(CHAPTER_B)).rejects.toThrow("正在重命名");
    await kernel.documents.open("示例书外/笔记.md");
    finish();
    await expect(changing).resolves.toBe(true);
    expect(kernel.documents.session().tabs).toEqual(["示例书外/笔记.md"]);
  });

  it("keeps the returned path and tree when an older scan completes after a rename", async () => {
    const { runtime, kernel } = createRuntime();
    kernels.push(kernel);
    const host = createBridge();
    host.setPicker("/vault");
    const store = createTrackedWorkbench({ bridge: host.bridge, runtime, shellKind: "desktop" });
    await store.chooseVault();
    await kernel.documents.open(CHAPTER_A);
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
    expect(kernel.documents.session()).toEqual({ tabs: [newPath], activeId: newPath });
  });

  it("releases subscriptions and ignores a vault scan completing after disposal", async () => {
    const { runtime, kernel } = createRuntime();
    kernels.push(kernel);
    let release!: () => void;
    const scan = new Promise<VaultTree>((resolve) => {
      release = () => resolve(TREE);
    });
    const host = createBridge({ scan: () => scan });
    host.setPicker("/old");
    const store = createTrackedWorkbench({ bridge: host.bridge, runtime, shellKind: "desktop" });
    const choosing = store.chooseVault();
    await vi.waitFor(() => expect(host.calls.scans).toEqual(["/old"]));
    expect(host.calls.started).toEqual(["/old"]);
    await Promise.all([store.dispose(), store.dispose()]);
    release();
    await choosing;
    expect(kernel.documents.getVaultPath()).toBeNull();
    expect(host.calls.registrations).toEqual([]);
    expect(host.calls.stopped).toBe(1);
    expect(host.calls.activeListeners).toBe(0);
    expect(localStorage.getItem("lore.vaultPath")).toBeNull();
    expect(store.contentRevision.value).toBe(0);
  });

  it("waits for the active file watcher to stop during async disposal", async () => {
    let releaseStop!: () => void;
    let stopStarted!: () => void;
    const stopReady = new Promise<void>((resolve) => {
      stopStarted = resolve;
    });
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    const context = createBridge();
    context.bridge.stopWatching = async () => {
      context.calls.stopped += 1;
      stopStarted();
      await stopGate;
    };
    localStorage.setItem("lore.vaultPath", "/vault");
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge: context.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
    store.initialize();
    await vi.waitFor(() => expect(context.calls.started).toEqual(["/vault"]));

    const disposing = store.dispose();
    await stopReady;
    let finished = false;
    void disposing.then(() => {
      finished = true;
    });
    await flushMicrotasks();
    expect(finished).toBe(false);
    releaseStop();
    await disposing;
    expect(context.calls.stopped).toBe(1);
  });

  it("stops a watcher after an in-flight start completes during disposal", async () => {
    let releaseStart!: () => void;
    let startStarted!: () => void;
    const startReady = new Promise<void>((resolve) => {
      startStarted = resolve;
    });
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const order: string[] = [];
    const context = createBridge();
    context.bridge.startWatching = async () => {
      order.push("start");
      startStarted();
      await startGate;
      order.push("started");
    };
    context.bridge.stopWatching = async () => {
      order.push("stop");
    };
    localStorage.setItem("lore.vaultPath", "/vault");
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge: context.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
    store.initialize();
    await vi.waitFor(() => expect(order).toContain("start"));
    await startReady;

    const disposing = store.dispose();
    releaseStart();
    await disposing;
    expect(order).toEqual(["start", "started", "stop"]);
  });

  it("only shows a recovery prompt for the active tab", async () => {
    const { bridge } = createBridge();
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
    const documents = runtime.kernel.documents;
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

  it("degrades when vault registration fails and still reports watcher failures", async () => {
    localStorage.setItem("lore.vaultPath", "/vault");
    const { bridge, calls } = createBridge({
      registerError: new Error("config is read-only"),
      startWatchingError: new Error("watcher denied"),
    });
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.vaultPath.value).toBe("/vault");
      expect(store.loading.value).toBe(false);
    });
    expect(calls.registrations).toEqual(["/vault"]);
    expect(calls.started).toEqual(["/vault"]);
    expect(store.errorMessage.value).toContain("书库注册失败");
    expect(store.errorMessage.value).toContain("已使用本地标识继续打开");
    expect(store.errorMessage.value).toContain("草稿写入、清理和重命名暂停");
    expect(store.errorMessage.value).toContain("启动文件监听失败");
    expect(store.tree.value?.books[0]?.name).toBe("示例书");
    expect(await store.openEntry(CHAPTER_A, "第1章 初入")).toBe(true);
    expect(store.activeTab.value?.id).toBe(CHAPTER_A);
    runtime.kernel.documents.updateContent(CHAPTER_A, "本地修改");
    await vi.waitFor(() => {
      expect(calls.recoveryWrites).toHaveLength(1);
      expect(store.activeTab.value?.recoveryError).toContain("config is read-only");
    });
    expect(calls.recoveryWrites[0]).toMatchObject({
      vaultPath: "/vault",
      vaultId: fallbackVaultId("/vault"),
      relPath: CHAPTER_A,
    });
  });

  it("stops the old desktop watcher before starting the next vault", async () => {
    localStorage.setItem("lore.vaultPath", "/vault-a");
    const context = createBridge();
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge: context.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.vaultPath.value).toBe("/vault-a");
      expect(store.loading.value).toBe(false);
    });
    expect(context.calls.started).toEqual(["/vault-a"]);
    expect(context.calls.stopped).toBe(0);
    expect(context.calls.listenerCount).toBe(1);

    context.setPicker("/vault-b");
    await store.chooseVault();
    expect(context.calls.started).toEqual(["/vault-a", "/vault-b"]);
    expect(context.calls.stopped).toBe(1);
    expect(context.calls.registrations).toEqual(["/vault-a", "/vault-b"]);
    expect(store.vaultPath.value).toBe("/vault-b");
  });

  it("stops the old watcher before starting the next vault and reports stop failures", async () => {
    localStorage.setItem("lore.vaultPath", "/vault-a");
    const context = createBridge({ stopWatchingError: new Error("stop denied") });
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge: context.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.vaultPath.value).toBe("/vault-a");
      expect(store.loading.value).toBe(false);
    });
    context.setPicker("/vault-b");
    await store.chooseVault();
    expect(context.calls.stopped).toBe(1);
    expect(context.calls.started).toEqual(["/vault-a", "/vault-b"]);
    expect(store.vaultPath.value).toBe("/vault-b");
    expect(store.errorMessage.value).toContain("停止文件监听失败");
  });

  it("takes the old vault offline before awaiting registration during a switch", async () => {
    localStorage.setItem("lore.vaultPath", "/vault-a");
    const context = createBridge();
    let releaseRegistration!: () => void;
    const registrationGate = new Promise<void>((resolve) => {
      releaseRegistration = resolve;
    });
    let registrationStarted!: () => void;
    const startedRegistration = new Promise<void>((resolve) => {
      registrationStarted = resolve;
    });
    const originalRegister = context.bridge.registerVault.bind(context.bridge);
    context.bridge.registerVault = async (vaultPath: string) => {
      if (vaultPath === "/vault-b") {
        registrationStarted();
        await registrationGate;
      }
      return originalRegister(vaultPath);
    };
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge: context.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.vaultPath.value).toBe("/vault-a");
      expect(store.loading.value).toBe(false);
    });
    expect(await store.openEntry(CHAPTER_A, "第1章 初入")).toBe(true);
    runtime.kernel.documents.updateContent(CHAPTER_A, "切换前必须保存");
    expect(store.tabs.value).toHaveLength(1);

    context.setPicker("/vault-b");
    const switching = store.chooseVault();
    await startedRegistration;
    // The old tab was flushed and detached; no typing can land in it while
    // registration is still pending.
    expect(context.files.get(CHAPTER_A)).toBe("切换前必须保存");
    expect(store.tabs.value).toHaveLength(0);
    expect(store.vaultPath.value).toBeNull();
    releaseRegistration();
    await switching;
    expect(store.vaultPath.value).toBe("/vault-b");
    expect(context.calls.started).toEqual(["/vault-a", "/vault-b"]);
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
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge: context.bridge,
      runtime: runtime.runtime,
      shellKind: "mobile",
    });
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
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge: context.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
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

  it("opens the volumes of small books, closes those of large ones and keeps toggles", async () => {
    const context = createBridge({
      scan: async (path) => (path === "/vault" ? treeWithVolumes(120) : treeWithVolumes(4)),
    });
    localStorage.setItem("lore.vaultPath", "/vault");
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge: context.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
    store.initialize();
    const onlyBook = () => {
      const book = store.tree.value?.books[0];
      if (!book) {
        throw new Error("书还没有出现在树里");
      }
      return book;
    };
    const isOpen = (index: number) =>
      store.isVolumeExpanded(onlyBook(), treeVolume(onlyBook(), index));
    await vi.waitFor(() => {
      expect(onlyBook().volumes).toHaveLength(2);
      expect(store.loading.value).toBe(false);
    });

    // A large book is closed, and so are its volumes.
    expect(store.isBookExpanded(onlyBook())).toBe(false);
    expect(isOpen(0)).toBe(false);
    expect(isOpen(1)).toBe(false);
    store.toggleVolume(onlyBook(), treeVolume(onlyBook(), 0));
    expect(isOpen(0)).toBe(true);
    expect(isOpen(1)).toBe(false);

    // A rescan keeps what the user opened.
    context.emitVaultChanged({
      vaultPath: "/vault",
      changes: [{ relPath: "示例书/正文/第一卷 起势/第1章 故事.md", kind: "modified" }],
    });
    await vi.waitFor(() => {
      expect(context.calls.scans.length).toBeGreaterThanOrEqual(2);
    });
    expect(isOpen(0)).toBe(true);
    expect(isOpen(1)).toBe(false);

    // Another vault starts from the defaults: a small book shows its volumes open.
    context.setPicker("/small");
    await store.chooseVault();
    await vi.waitFor(() => {
      expect(store.vaultPath.value).toBe("/small");
      expect(onlyBook().name).toBe("示例书");
      expect(store.loading.value).toBe(false);
    });
    expect(store.isBookExpanded(onlyBook())).toBe(true);
    // Both volumes are open: nothing carried over from the other vault, where the
    // second volume was still closed.
    expect(isOpen(0)).toBe(true);
    expect(isOpen(1)).toBe(true);

    // A volume the user closed stays closed when the tree is read again.
    store.toggleVolume(onlyBook(), treeVolume(onlyBook(), 0));
    expect(isOpen(0)).toBe(false);
    const scansBefore = context.calls.scans.length;
    context.emitVaultChanged({
      vaultPath: "/small",
      changes: [{ relPath: "示例书/正文/第二卷 风起/第1章 故事.md", kind: "modified" }],
    });
    await vi.waitFor(() => {
      expect(context.calls.scans.length).toBeGreaterThan(scansBefore);
    });
    expect(isOpen(0)).toBe(false);
    expect(isOpen(1)).toBe(true);
  });

  it("opens the volume a new chapter is created in", async () => {
    // A large book starts with its volumes closed.
    let tree = treeWithVolumes(120);
    const context = createBridge({
      scan: async () => tree,
      createChapter: async (_bookRelPath, title, volume) => {
        if (volume === null) {
          throw new Error("这一步应当指定卷");
        }
        tree = treeWithNewChapter(tree, volume, title);
        return { tree, relPath: `示例书/正文/${volume}/${title}.md` };
      },
    });
    localStorage.setItem("lore.vaultPath", "/vault");
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge: context.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.tree.value?.books[0]?.volumes).toHaveLength(2);
      expect(store.loading.value).toBe(false);
    });
    const book = store.tree.value?.books[0];
    if (!book) {
      throw new Error("书还没有出现在树里");
    }
    expect(store.isVolumeExpanded(book, treeVolume(book, 0))).toBe(false);

    await expect(store.createChapter("示例书", "第61章 新篇", "第一卷 起势")).resolves.toBe(true);

    const updated = store.tree.value?.books[0];
    if (!updated) {
      throw new Error("书不在树里");
    }
    expect(treeVolume(updated, 0).chapters.map((chapter) => chapter.title)).toContain(
      "第61章 新篇",
    );
    // The volume with the new chapter is open so that its row is in view; the
    // other one is left as it was.
    expect(store.isVolumeExpanded(updated, treeVolume(updated, 0))).toBe(true);
    expect(store.isVolumeExpanded(updated, treeVolume(updated, 1))).toBe(false);
  });

  it("leaves typed text alone when the batch for a chapter it just created arrives", async () => {
    const created = "示例书/正文/新章.md";
    let tree = TREE;
    const context = createBridge({
      scan: async () => tree,
      createChapter: async (_bookRelPath, title, _volume) => {
        context.files.set(created, `# ${title}\n`);
        const book = TREE.books[0];
        if (!book) {
          throw new Error("书不在树里");
        }
        tree = {
          ...TREE,
          books: [
            {
              ...book,
              chapters: [...book.chapters, { title, relPath: created, fileName: `${title}.md` }],
            },
          ],
        } as unknown as VaultTree;
        return { tree, relPath: created };
      },
    });
    localStorage.setItem("lore.vaultPath", "/vault");
    const runtime = createRuntime();
    kernels.push(runtime.kernel);
    const store = createTrackedWorkbench({
      bridge: context.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
    });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.loading.value).toBe(false);
    });

    await store.createChapter("示例书", "新章", null);
    expect(store.activeTab.value?.id).toBe(created);
    // Typing begins before the watcher's report has been through the second scan.
    runtime.kernel.documents.updateContent(created, "# 新章\n刚打的字");
    // What the watcher reports for a chapter the app created: the file and the
    // directory it landed in.
    context.emitVaultChanged({
      vaultPath: "/vault",
      changes: [
        { relPath: "示例书/正文", kind: "modified" },
        { relPath: created, kind: "modified" },
      ],
    });
    await vi.waitFor(() => {
      expect(context.calls.scans.length).toBe(3);
    });
    await flushMicrotasks();

    // The disk still holds what the tab opened with, so nothing is reloaded and
    // no conflict is raised.
    expect(store.docFor(created)).toBe("# 新章\n刚打的字");
    expect(store.activeTab.value).toMatchObject({ id: created, conflict: false, saveError: null });
  });

  it("derives a stable isolated fallback vault id", () => {
    const first = fallbackVaultId("/mock/vault-a");
    expect(first).toBe(fallbackVaultId("/mock/vault-a"));
    expect(first).not.toBe(fallbackVaultId("/mock/vault-b"));
    expect(first).toMatch(/^local-[0-9a-f]+-[0-9a-f]+$/);
  });
});
