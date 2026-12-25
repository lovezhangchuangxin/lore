import { nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BookSummary, HostBridge, VaultChangedEvent, VaultTree } from "@loreapp/host";
import { Kernel, type DocumentStore, type StoredRecovery } from "@loreapp/kernel";

import type { WorkbenchRuntime } from "../../runtime";
import { fallbackVaultId } from "../document-store";
import { createWorkbenchStore } from "../workbench-store";

const CHAPTER_A = "示例书/正文/第1章 初入.md";
const CHAPTER_B = "示例书/正文/第2章 雨夜.md";

const TREE = {
  books: [
    {
      name: "示例书",
      relPath: "示例书",
      chapters: [
        {
          title: "第1章 初入",
          relPath: CHAPTER_A,
          fileName: "第1章 初入.md",
        },
        {
          title: "第2章 雨夜",
          relPath: CHAPTER_B,
          fileName: "第2章 雨夜.md",
        },
      ],
      volumes: [],
      directories: [],
      documents: [],
    },
  ],
  directories: [],
  documents: [],
  notices: [],
} as unknown as VaultTree;

function createRuntime() {
  const kernel = new Kernel();
  let composing = false;
  let waiters: Array<() => void> = [];
  const flushPendingChanges = vi.fn(async () => undefined);
  const editorCore = {
    isComposing: () => composing,
    whenCompositionSettled: () => {
      if (!composing) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    },
    flushPendingChanges,
    blurContent: vi.fn(),
  };
  const runtime = { kernel, editorCore } as unknown as Pick<
    WorkbenchRuntime,
    "kernel" | "editorCore"
  >;
  return {
    kernel,
    editorCore,
    runtime,
    startComposition() {
      composing = true;
    },
    endComposition() {
      composing = false;
      const pending = waiters;
      waiters = [];
      for (const resolve of pending) {
        resolve();
      }
    },
  };
}

interface BridgeOptions {
  readonly registerError?: Error;
  readonly startWatchingError?: Error;
  readonly stopWatchingError?: Error;
  readonly scan?: (vaultPath: string) => Promise<VaultTree>;
  readonly createChapter?: (
    bookRelPath: string,
    title: string,
    volume: string | null,
  ) => Promise<{ tree: VaultTree; relPath: string }>;
}

function createBridge(options: BridgeOptions = {}) {
  let handler: ((event: VaultChangedEvent) => void) | null = null;
  let nextPath: string | null = null;
  const files = new Map<string, string>();
  const calls = {
    scans: [] as string[],
    registrations: [] as string[],
    started: [] as string[],
    stopped: 0,
    stopStarted: 0,
    opened: 0,
    listenerCount: 0,
    activeListeners: 0,
    recoveryWrites: [] as Array<{ vaultPath: string; vaultId: string; relPath: string }>,
  };
  const bridge = {
    async pickVaultFolder() {
      return nextPath;
    },
    async scanVault(vaultPath: string) {
      calls.scans.push(vaultPath);
      return options.scan ? options.scan(vaultPath) : TREE;
    },
    async registerVault(vaultPath: string) {
      calls.registrations.push(vaultPath);
      if (options.registerError) {
        throw options.registerError;
      }
      return { vaultId: `vault:${vaultPath}`, deviceId: "device", deviceName: "测试电脑" };
    },
    async startWatching(vaultPath: string) {
      calls.started.push(vaultPath);
      if (options.startWatchingError) {
        throw options.startWatchingError;
      }
    },
    async stopWatching() {
      calls.stopped += 1;
      calls.stopStarted += 1;
      if (options.stopWatchingError) {
        throw options.stopWatchingError;
      }
    },
    onVaultChanged(next: (event: VaultChangedEvent) => void) {
      calls.listenerCount += 1;
      calls.activeListeners += 1;
      handler = next;
      return () => {
        if (handler === next) {
          handler = null;
          calls.activeListeners -= 1;
        }
      };
    },
    async createChapter(
      _vaultPath: string,
      bookRelPath: string,
      title: string,
      volume: string | null,
    ) {
      if (!options.createChapter) {
        throw new Error("测试桥没有配置 createChapter");
      }
      return options.createChapter(bookRelPath, title, volume);
    },
    async openFile(_vaultPath: string, relPath: string) {
      calls.opened += 1;
      const content = files.get(relPath) ?? `内容：${relPath}`;
      return {
        meta: {
          relPath,
          kind: "chapter" as const,
          encoding: "UTF-8",
          newline: "lf" as const,
          bom: false,
          lossy: false,
          mtimeMs: 1000,
          hash: `hash:${content}`,
        },
        content,
      };
    },
    async saveFile(input: { relPath: string; content: string }) {
      files.set(input.relPath, input.content);
      return { mtimeMs: 2000, hash: `hash:${input.content}` };
    },
    async readRecovery() {
      return null;
    },
    async writeRecovery(vaultPath: string, vaultId: string, relPath: string, content: string) {
      calls.recoveryWrites.push({ vaultPath, vaultId, relPath });
      return {
        version: 1,
        relPath,
        kind: "chapter",
        content,
        savedAtMs: 1,
        deviceId: "device",
        deviceName: "测试电脑",
      };
    },
    async clearRecovery() {
      return false;
    },
  } as unknown as HostBridge;
  return {
    bridge,
    calls,
    files,
    setPicker(path: string | null) {
      nextPath = path;
    },
    emitVaultChanged(event: VaultChangedEvent) {
      handler?.(event);
    },
  };
}

async function flushMicrotasks(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}

function treeChapter(volume: string, index: number) {
  const name = `第${index + 1}章 故事`;
  return { title: name, relPath: `示例书/正文/${volume}/${name}.md`, fileName: `${name}.md` };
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
const workbenches: Array<{ dispose(): void }> = [];

function createTrackedWorkbench(options: Parameters<typeof createWorkbenchStore>[0]) {
  const workbench = createWorkbenchStore(options);
  workbenches.push(workbench);
  return workbench;
}

describe("useWorkbench store", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    for (const workbench of workbenches.splice(0)) workbench.dispose();
    for (const kernel of kernels.splice(0)) {
      void kernel.dispose();
    }
    vi.restoreAllMocks();
  });

  it("drains a just-closed tab's recovery queue and fences late opens until rename completes", async () => {
    const { runtime, kernel } = createRuntime();
    kernels.push(kernel);
    const host = createBridge({ registerError: new Error("read only") });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    host.setPicker("/vault");
    const store = createTrackedWorkbench({ bridge: host.bridge, runtime, shellKind: "desktop" });
    let clear!: () => void;
    host.bridge.clearRecovery = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          clear = () => resolve(true);
        }),
    );
    let finish!: () => void;
    const rename = vi.fn(
      () =>
        new Promise<{ tree: VaultTree; relPath: string }>((resolve) => {
          finish = () => resolve({ tree: TREE, relPath: "新书" });
        }),
    );
    host.bridge.renameEntry = rename;
    await store.chooseVault();
    await kernel.documents.open(CHAPTER_A);
    kernel.documents.updateContent(CHAPTER_A, "待保存");
    await kernel.documents.close(CHAPTER_A);
    expect(host.bridge.clearRecovery).toHaveBeenCalledOnce();
    const changing = store.renameEntry("示例书", "新书");
    await flushMicrotasks();
    expect(rename).not.toHaveBeenCalled();
    clear();
    await flushMicrotasks();
    expect(rename).toHaveBeenCalledWith("/vault", fallbackVaultId("/vault"), "示例书", "新书");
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
    host.bridge.renameEntry = vi.fn(async () => ({ tree, relPath: newPath }));
    await expect(store.renameEntry(CHAPTER_A, "新:名")).resolves.toBe(true);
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
    await flushMicrotasks();
    expect(host.calls.scans).toEqual(["/old"]);
    store.dispose();
    store.dispose();
    release();
    await choosing;
    expect(kernel.documents.getVaultPath()).toBeNull();
    expect(host.calls.registrations).toEqual([]);
    expect(host.calls.started).toEqual([]);
    expect(host.calls.activeListeners).toBe(0);
    expect(localStorage.getItem("lore.vaultPath")).toBeNull();
    kernel.documents.closeAll();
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
    const logs = new Map<string, StoredRecovery>([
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
      async readRecovery(relPath) {
        return logs.get(relPath) ?? null;
      },
      async writeRecovery() {
        return undefined;
      },
      async clearRecovery() {
        return undefined;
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
    documents.detachVault();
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
    expect(store.errorMessage.value).toContain("启动文件监听失败");
    expect(store.tree.value?.books[0]?.name).toBe("示例书");
    expect(await store.openEntry(CHAPTER_A, "第1章 初入")).toBe(true);
    expect(store.activeTab.value?.id).toBe(CHAPTER_A);
    runtime.kernel.documents.updateContent(CHAPTER_A, "本地修改");
    await vi.waitFor(() => {
      expect(calls.recoveryWrites).toHaveLength(1);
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
      expect(context.calls.scans.length).toBe(2);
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
