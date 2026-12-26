import { afterEach, describe, expect, it, vi } from "vitest";

import type { DocumentId, DocumentStatus, DocumentRecovery } from "@loreapp/mod-api";

import { Kernel, type DocumentStore, type SaveDocumentInput } from "../index";

interface FakeFile {
  content: string;
  encoding?: string;
  newline?: "lf" | "crlf" | "cr";
  bom?: boolean;
  lossy?: boolean;
  mtimeMs?: number;
}

interface FakeStore extends DocumentStore {
  readonly saved: SaveDocumentInput[];
  files: Record<string, Required<FakeFile>>;
  logs: Record<string, DocumentRecovery>;
  records: Map<string, DocumentRecovery>;
  cleared: string[];
  written: Array<{ relPath: string; content: string }>;
  conflictNext: boolean;
}

function hashOf(content: string): string {
  return `hash:${content}`;
}

function createStore(
  initial: Record<string, FakeFile>,
  logs: Record<string, DocumentRecovery> = {},
): FakeStore {
  const files: Record<string, Required<FakeFile>> = {};
  for (const [path, file] of Object.entries(initial)) {
    files[path] = {
      content: file.content,
      encoding: file.encoding ?? "UTF-8",
      newline: file.newline ?? "lf",
      bom: file.bom ?? false,
      lossy: file.lossy ?? false,
      mtimeMs: file.mtimeMs ?? 1000,
    };
  }
  const records = new Map(Object.entries(logs));
  const store: FakeStore = {
    records,
    saved: [],
    files,
    logs: { ...logs },
    cleared: [],
    written: [],
    conflictNext: false,
    async open(relPath) {
      const file = files[relPath];
      if (!file) {
        throw { code: "not-found", message: `file not found: ${relPath}` };
      }
      return {
        content: file.content,
        kind: "chapter" as const,
        encoding: file.encoding,
        newline: file.newline,
        bom: file.bom,
        lossy: file.lossy,
        mtimeMs: file.mtimeMs,
        hash: hashOf(file.content),
      };
    },
    async save(input) {
      store.saved.push(input);
      if (store.conflictNext) {
        store.conflictNext = false;
        throw { code: "conflict", message: "file changed on disk" };
      }
      const file = files[input.relPath];
      if (input.expectedMtimeMs !== null) {
        if (!file || file.mtimeMs !== input.expectedMtimeMs) {
          throw { code: "conflict", message: "file changed on disk" };
        }
        if (input.expectedHash !== null && hashOf(file.content) !== input.expectedHash) {
          throw { code: "conflict", message: "file changed on disk" };
        }
      }
      const mtimeMs = (file?.mtimeMs ?? 0) + 1;
      files[input.relPath] = {
        content: input.content,
        encoding: "UTF-8",
        newline: "lf",
        bom: false,
        lossy: false,
        mtimeMs,
      };
      return { mtimeMs, hash: hashOf(input.content) };
    },
    async readRecovery(relPath) {
      return {
        warnings: [],
        records: [...records]
          .filter(([key]) => key === relPath || key.startsWith(relPath + "#"))
          .toReversed()
          .map(([token, draft]) => ({ token, draft })),
      };
    },
    async writeRecovery(relPath, content) {
      store.written.push({ relPath, content });
      store.logs[relPath] = {
        content,
        savedAtMs: 1234,
        deviceId: "device-current",
        deviceName: "本机",
        fromOtherDevice: false,
        stale: false,
      };
      const token = relPath + "#" + store.written.length;
      records.set(token, store.logs[relPath]!);
      return token;
    },
    async clearRecovery(relPath, token) {
      store.cleared.push(relPath);
      if (token === null) records.clear();
      else records.delete(token);
      const remaining = [...records]
        .toReversed()
        .find(([key]) => key === relPath || key.startsWith(relPath + "#"));
      if (remaining) store.logs[relPath] = remaining[1];
      else delete store.logs[relPath];
    },
  };
  return store;
}

const CHAPTER_A = "示例书/正文/第1章 初入.md";

function setup() {
  const kernel = new Kernel();
  return { kernel, documents: kernel.documents };
}

function statusOf(tabs: readonly DocumentStatus[], id: DocumentId): DocumentStatus {
  const status = tabs.find((tab) => tab.id === id);
  if (!status) {
    throw new Error(`tab not open: ${id}`);
  }
  return status;
}

async function flushMicrotasks(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}

function compositionGuard() {
  let composing = false;
  let waiters: Array<() => void> = [];
  return {
    guard: {
      isComposing: () => composing,
      whenCompositionSettled: () => {
        if (!composing) {
          return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
          waiters.push(resolve);
        });
      },
    },
    start() {
      composing = true;
    },
    end() {
      composing = false;
      const pending = waiters;
      waiters = [];
      for (const resolve of pending) {
        resolve();
      }
    },
  };
}

function recoveryOf(overrides: Partial<DocumentRecovery> = {}): DocumentRecovery {
  return {
    content: "恢复的正文",
    savedAtMs: 1_700_000_000_000,
    deviceId: "device-current",
    deviceName: "测试电脑",
    fromOtherDevice: false,
    stale: false,
    ...overrides,
  };
}

describe("DocumentsService recovery logs and external changes", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("orders log I/O across close and immediate reopen of the same path", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const write = store.writeRecovery!.bind(store);
    store.writeRecovery = async (id, text) => {
      if (text === "上一次") await held;
      return write(id, text);
    };
    documents.updateContent(CHAPTER_A, "上一次");
    await vi.advanceTimersByTimeAsync(400);
    // The deadline queues a snapshot behind the held write, ahead of close-time cleanup.
    for (let edit = 1; edit <= 10; edit++) {
      documents.updateContent(CHAPTER_A, `修改${edit}`);
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(store.written).toEqual([]);
    const closing = documents.close(CHAPTER_A);
    await flushMicrotasks();
    const reopening = documents.open(CHAPTER_A);
    await flushMicrotasks();
    documents.updateContent(CHAPTER_A, "新草稿");
    await vi.advanceTimersByTimeAsync(400);
    release();
    await Promise.all([closing, reopening]);
    expect(store.written).toEqual([
      { relPath: CHAPTER_A, content: "上一次" },
      { relPath: CHAPTER_A, content: "修改10" },
    ]);
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    documents.updateContent(CHAPTER_A, "新草稿");
    await vi.advanceTimersByTimeAsync(400);
    expect(store.logs[CHAPTER_A]?.content).toBe("新草稿");
    await kernel.dispose();
  });

  it("does not let a queued stale clear erase a draft, but a later save still clears it", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    let releaseClear!: () => void;
    let clearStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      clearStarted = resolve;
    });
    const held = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    const clear = store.clearRecovery!.bind(store);
    let holdNext = true;
    store.clearRecovery = async (id, token) => {
      if (holdNext) {
        holdNext = false;
        clearStarted();
        await held;
      }
      await clear(id, token);
    };

    documents.updateContent(CHAPTER_A, "旧版本");
    await vi.advanceTimersByTimeAsync(400);
    expect(await documents.save(CHAPTER_A)).toBe(true);
    await started;
    // The saved draft's original deadline falls inside the next edit's debounce.
    await vi.advanceTimersByTimeAsync(2900);
    documents.updateContent(CHAPTER_A, "新草稿");
    releaseClear();
    await vi.advanceTimersByTimeAsync(399);
    expect(store.written).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.logs[CHAPTER_A]?.content).toBe("新草稿");

    expect(await documents.save(CHAPTER_A)).toBe(true);
    await flushMicrotasks();
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    await kernel.dispose();
  });

  it("reads nothing for a reopened path until the closed tab's log cleanup has landed", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    // A failed save leaves a draft log behind; the user drops the edits and closes.
    documents.updateContent(CHAPTER_A, "放弃的草稿");
    store.conflictNext = true;
    await documents.close(CHAPTER_A);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).pending).toBe("discard");
    expect(store.logs[CHAPTER_A]?.content).toBe("放弃的草稿");

    let releaseClear!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    const clear = store.clearRecovery!.bind(store);
    store.clearRecovery = async (id, token) => {
      await held;
      await clear(id, token);
    };
    const open = vi.fn(store.open.bind(store));
    store.open = open;
    documents.discardAndClose(CHAPTER_A);
    let reopened = false;
    const reopening = documents.open(CHAPTER_A).then(() => {
      reopened = true;
    });
    await flushMicrotasks();

    // The cleanup is still with the host: reading now would find the old draft.
    expect(reopened).toBe(false);
    expect(open).not.toHaveBeenCalled();

    releaseClear();
    await reopening;
    expect(open).toHaveBeenCalledTimes(1);
    expect(documents.getText(CHAPTER_A)).toBe("原文");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toBeNull();
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    await kernel.dispose();
  });

  it("reads the log only after a discarded draft has finished clearing on immediate reopen", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "已放弃的草稿");
    store.conflictNext = true;
    await documents.close(CHAPTER_A);
    await flushMicrotasks();
    expect(store.logs[CHAPTER_A]?.content).toBe("已放弃的草稿");

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const clear = store.clearRecovery!.bind(store);
    store.clearRecovery = async (id, token) => {
      await held;
      await clear(id, token);
    };
    const prompts: string[] = [];
    documents.subscribe(({ tabs }) => {
      if (tabs[0]?.recovery) prompts.push(tabs[0].recovery.content);
    });
    documents.discardAndClose(CHAPTER_A);
    const reopening = documents.open(CHAPTER_A);
    await flushMicrotasks();
    release();
    await reopening;
    expect(prompts).toEqual([]);
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(documents.getText(CHAPTER_A)).toBe("原文");
    await kernel.dispose();
  });

  it("protects the current draft when the recovery log stays unreadable", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    store.readRecovery = async () => {
      throw new Error("unsupported format");
    };
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toContain(
      "读取恢复日志失败",
    );

    // A new independent record cannot settle a previous read failure.
    documents.updateContent(CHAPTER_A, "本地新稿");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();
    expect(store.written).toEqual([{ relPath: CHAPTER_A, content: "本地新稿" }]);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toContain(
      "unsupported format",
    );

    // From then on the log follows the edits like any other.
    documents.updateContent(CHAPTER_A, "本地新稿，再改");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();
    expect(store.logs[CHAPTER_A]?.content).toBe("本地新稿，再改");
    await kernel.dispose();
  });

  it("keeps a matching log independent on a successful retry", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "原文" } },
      { [CHAPTER_A]: recoveryOf({ content: "原文" }) },
    );
    const read = store.readRecovery!.bind(store);
    let failFirst = true;
    store.readRecovery = async (relPath) => {
      if (failFirst) {
        failFirst = false;
        throw new Error("busy");
      }
      return read(relPath);
    };
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toContain(
      "读取恢复日志失败",
    );

    documents.updateContent(CHAPTER_A, "本地新稿");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();

    // A pending decision stays hidden during edits.
    expect(store.records.size).toBe(2);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toBeNull();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toBeNull();
    expect(store.written).toEqual([{ relPath: CHAPTER_A, content: "本地新稿" }]);
    await kernel.dispose();
  });

  it("never clears a recovery log it could not read", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    store.readRecovery = async () => {
      throw new Error("unsupported format");
    };
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    // An edit that is undone right away leaves nothing to protect.
    documents.updateContent(CHAPTER_A, "改了又撤回");
    documents.updateContent(CHAPTER_A, "原文");
    await flushMicrotasks();

    // Deleting a file this session never managed to read is not this session's call.
    expect(store.cleared).toEqual([]);
    expect(store.written).toEqual([]);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toContain(
      "读取恢复日志失败",
    );
    await kernel.dispose();
  });

  it("asks about a draft that turns up once its log can be read, instead of writing over it", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "原文" } },
      { [CHAPTER_A]: recoveryOf({ content: "另一份草稿" }) },
    );
    const read = store.readRecovery!.bind(store);
    let failFirst = true;
    store.readRecovery = async (relPath) => {
      if (failFirst) {
        failFirst = false;
        throw new Error("busy");
      }
      return read(relPath);
    };
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toContain(
      "读取恢复日志失败",
    );

    documents.updateContent(CHAPTER_A, "本地新稿");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();

    // A retry can discover another draft, but cannot replace active edits.
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(store.records.size).toBe(2);
    documents.restoreRecovery(CHAPTER_A);
    expect(documents.getText(CHAPTER_A)).toBe("本地新稿");
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.logs[CHAPTER_A]?.content).toBe("另一份草稿");
    expect(documents.snapshot().tabs[0]?.recovery?.content).toBe("另一份草稿");
    await kernel.dispose();
  });

  it("does not report a deletion again while an overwrite is recreating the file", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原有正文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "继续写的正文");
    await vi.advanceTimersByTimeAsync(2000);
    delete store.files[CHAPTER_A];
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "deleted" }]);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).conflict).toBe(true);

    // "Keep mine" is still writing when the watcher reports the deletion once more.
    let release!: () => void;
    let writing!: () => void;
    const started = new Promise<void>((resolve) => {
      writing = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = store.save.bind(store);
    store.save = async (input) => {
      writing();
      await held;
      return save(input);
    };
    const overwriting = documents.save(CHAPTER_A, { overwrite: true });
    await started;
    const refreshing = documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "deleted" }]);
    release();

    // The write has recreated the file by the time the deletion is looked into.
    expect(await overwriting).toBe(true);
    await refreshing;
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      conflict: false,
      hasUnsaved: false,
    });
    expect(store.files[CHAPTER_A]?.content).toBe("继续写的正文");
    await kernel.dispose();
  });

  it("does not let a recovery operation from the old vault block the new vault", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const oldStore = createStore({ [CHAPTER_A]: { content: "旧书库正文" } });
    let releaseOldWrite!: () => void;
    let oldWriteStarted!: () => void;
    const oldWriteGate = new Promise<void>((resolve) => {
      releaseOldWrite = resolve;
    });
    const oldWriteReady = new Promise<void>((resolve) => {
      oldWriteStarted = resolve;
    });
    const writeOld = oldStore.writeRecovery!.bind(oldStore);
    oldStore.writeRecovery = async (id, content) => {
      oldWriteStarted();
      await oldWriteGate;
      return writeOld(id, content);
    };

    documents.attachVault("/old", oldStore);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "旧书库草稿");
    await vi.advanceTimersByTimeAsync(400);
    await oldWriteReady;

    documents.updateContent(CHAPTER_A, "切换前尚未入队的修改");
    documents.detachVault();

    const newStore = createStore({ [CHAPTER_A]: { content: "新书库正文" } });
    documents.attachVault("/new", newStore);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "新书库草稿");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();

    expect(newStore.written).toEqual([{ relPath: CHAPTER_A, content: "新书库草稿" }]);
    releaseOldWrite();
    await vi.advanceTimersByTimeAsync(3000);
    expect(oldStore.written).toEqual([{ relPath: CHAPTER_A, content: "旧书库草稿" }]);
    await kernel.dispose();
  });

  it("waits for an explicit overwrite when restoring from a non-atomic store", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "外部版本" } },
      { [CHAPTER_A]: recoveryOf() },
    );
    documents.attachVault("content://provider/tree/1", {
      ...store,
      requiresExplicitOverwrite: true,
    });
    await documents.open(CHAPTER_A);
    documents.restoreRecovery(CHAPTER_A);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await documents.retry(CHAPTER_A)).toBe(false);
    expect((await documents.flushAll()).ok).toBe(false);
    expect(store.saved).toEqual([]);
    expect(store.logs[CHAPTER_A]?.content).toBe("恢复的正文");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).conflict).toBe(true);
    expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(true);
    expect(store.files[CHAPTER_A]?.content).toBe("恢复的正文");
    await kernel.dispose();
  });

  it("binds saves to the accepted provider object until a clean or explicit reload", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    let identity = "original";
    const save = vi.fn(async (input: SaveDocumentInput) => {
      if (input.providerIdentity !== identity)
        throw { code: "conflict", message: "文件身份已变化" };
      return store.save(input);
    });
    documents.attachVault("content://provider/tree/1", {
      ...store,
      requiresExplicitOverwrite: true,
      open: async (id) => ({ ...(await store.open(id)), providerIdentity: identity }),
      save,
    });
    await documents.open(CHAPTER_A);
    const foreground = () =>
      documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    identity = "clean-replacement";
    await foreground();
    documents.updateContent(CHAPTER_A, "正常保存");
    expect(await documents.save(CHAPTER_A)).toBe(true);
    expect(store.saved[0]?.providerIdentity).toBe(identity);
    documents.updateContent(CHAPTER_A, "相同正文");
    identity = "dirty-replacement";
    store.files[CHAPTER_A]!.content = "相同正文";
    await foreground();
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveError).toContain("文件身份已变化");
    expect(store.logs[CHAPTER_A]?.content).toBe("相同正文");
    expect(await documents.save(CHAPTER_A)).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
    expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(false);
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        providerIdentity: "clean-replacement",
        expectedHash: null,
        expectedMtimeMs: null,
      }),
    );
    await documents.reload(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "新对象的修改");
    expect(await documents.save(CHAPTER_A)).toBe(true);
    expect(store.saved.at(-1)?.providerIdentity).toBe(identity);
    await kernel.dispose();
  });

  it("does not claim the disk is intact after an unverified write", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原稿" } });
    store.save = async () => {
      throw { code: "write-uncertain", message: "可能只写入了一部分" };
    };
    documents.attachVault("content://provider/tree/1", {
      ...store,
      requiresExplicitOverwrite: true,
    });
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "保留这份草稿");
    expect(await documents.save(CHAPTER_A)).toBe(false);
    await flushMicrotasks();
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      conflict: true,
      saveError: "可能只写入了一部分",
    });
    expect(store.logs[CHAPTER_A]?.content).toBe("保留这份草稿");
    await kernel.dispose();
  });

  it("protects a deferred draft before a fast save and ignores restore during the write", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } }, { [CHAPTER_A]: recoveryOf() });
    const write = store.writeRecovery!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preserve = vi.fn<NonNullable<DocumentStore["writeRecovery"]>>(
      async (id, text, archive) => {
        if (archive) await pending;
        return write(id, text);
      },
    );
    documents.attachVault("content://provider/tree/1", {
      ...store,
      requiresExplicitOverwrite: true,
      writeRecovery: preserve,
    });
    await documents.open(CHAPTER_A);
    documents.dismissRecovery(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "新编辑");
    const saving = documents.save(CHAPTER_A);
    await flushMicrotasks();
    expect(preserve).toHaveBeenCalledExactlyOnceWith(CHAPTER_A, "新编辑", true);
    expect(store.saved).toHaveLength(0);
    expect(store.cleared).toHaveLength(0);
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toBeNull();
    documents.restoreRecovery(CHAPTER_A);
    documents.discardRecovery(CHAPTER_A);
    expect(documents.getText(CHAPTER_A)).toBe("新编辑");
    release();
    expect(await saving).toBe(true);
    await flushMicrotasks();
    expect(store.files[CHAPTER_A]!.content).toBe("新编辑");
    expect(store.saved).toHaveLength(1);
    expect(store.cleared).toEqual([CHAPTER_A]);
    documents.updateContent(CHAPTER_A, "新编辑第二次");
    await vi.advanceTimersByTimeAsync(400);
    expect(preserve).toHaveBeenLastCalledWith(CHAPTER_A, "新编辑第二次", false);
    await kernel.dispose();
  });

  it.each([false, true])(
    "never dispatches a superseded SAF save after waiting for a draft (overwrite %s)",
    async (overwrite) => {
      vi.useFakeTimers();
      const { kernel, documents } = setup();
      const store = createStore({ [CHAPTER_A]: { content: "原文" } });
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      documents.attachVault("content://provider/tree/1", {
        ...store,
        requiresExplicitOverwrite: true,
        writeRecovery: async (id, text) => {
          if (text === "待写") await waiting;
          return store.writeRecovery!(id, text);
        },
      });
      await documents.open(CHAPTER_A);
      documents.updateContent(CHAPTER_A, "待写");
      await vi.advanceTimersByTimeAsync(400);
      const saving = documents.save(CHAPTER_A, { overwrite });
      await flushMicrotasks();
      documents.updateContent(CHAPTER_A, "排队期间的新稿");
      await vi.advanceTimersByTimeAsync(400);
      expect(store.saved).toHaveLength(0);
      release();
      expect(await saving).toBe(!overwrite);
      await flushMicrotasks();
      if (overwrite) {
        expect(store.saved).toHaveLength(0);
        expect(statusOf(documents.snapshot().tabs, CHAPTER_A).conflict).toBe(true);
        expect(store.logs[CHAPTER_A]?.content).toBe("排队期间的新稿");
      } else {
        expect(store.saved.map((s) => s.content)).toEqual(["排队期间的新稿"]);
        expect(store.files[CHAPTER_A]?.content).toBe("排队期间的新稿");
      }
      await kernel.dispose();
    },
  );

  it("keeps a dirty SAF editor in conflict if only its classification changes", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    let kind: "document" | "chapter" = "document";
    documents.attachVault("content://provider/tree/1", {
      ...store,
      requiresExplicitOverwrite: true,
      open: async (id) => ({ ...(await store.open(id)), kind, providerIdentity: "same" }),
    });
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "保留修改");
    kind = "chapter";
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).conflict).toBe(true);
    expect(await documents.save(CHAPTER_A)).toBe(false);
    expect(store.saved).toHaveLength(0);
    await kernel.dispose();
  });

  it("orders a SAF checkpoint after queued cleanup while accepting drafts during a slow save", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    let clear!: () => void;
    let fail!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      clear = resolve;
    });
    const save = vi.fn<NonNullable<DocumentStore["save"]>>(
      () =>
        new Promise((_, reject) => {
          fail = () => reject({ code: "write-uncertain", message: "未能核实" });
        }),
    );
    documents.attachVault("content://provider/tree/1", {
      ...store,
      requiresExplicitOverwrite: true,
      clearRecovery: async (id) => {
        await cleanup;
        await store.clearRecovery!(id, null);
      },
      save,
    });
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "撤回的编辑");
    documents.updateContent(CHAPTER_A, "原文");
    documents.updateContent(CHAPTER_A, "待写");
    const saving = documents.save(CHAPTER_A);
    await flushMicrotasks();
    expect(save).not.toHaveBeenCalled();
    clear();
    await flushMicrotasks();
    expect(store.cleared).toEqual([CHAPTER_A]);
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: "待写" }));
    documents.updateContent(CHAPTER_A, "更新的草稿");
    await vi.advanceTimersByTimeAsync(400);
    expect(store.logs[CHAPTER_A]?.content).toBe("更新的草稿");
    fail();
    expect(await saving).toBe(false);
    await flushMicrotasks();
    expect(store.cleared).toEqual([CHAPTER_A]);
    expect(store.logs[CHAPTER_A]?.content).toBe("更新的草稿");
    await kernel.dispose();
  });

  it.each(["unreadable", "archive-failed"])(
    "never releases an unresolved SAF draft on %s",
    async (failure) => {
      vi.useFakeTimers();
      const { kernel, documents } = setup();
      const store = createStore(
        { [CHAPTER_A]: { content: "原文" } },
        { [CHAPTER_A]: recoveryOf() },
      );
      const write = vi.fn(async () => {
        throw new Error("无法归档");
      });
      if (failure === "unreadable")
        store.readRecovery = async () => {
          throw new Error("未知格式");
        };
      documents.attachVault("content://provider/tree/1", {
        ...store,
        requiresExplicitOverwrite: true,
        writeRecovery: write,
      });
      await documents.open(CHAPTER_A);
      documents.dismissRecovery(CHAPTER_A);
      documents.updateContent(CHAPTER_A, "未保存");
      await vi.advanceTimersByTimeAsync(2200);
      expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
        saveState: "error",
        hasUnsaved: true,
      });
      expect((await documents.flushAll()).ok).toBe(false);
      if (failure === "unreadable") expect(write).not.toHaveBeenCalled();
      else expect(write).toHaveBeenCalledWith(CHAPTER_A, "未保存", true);
      expect(store.saved).toHaveLength(0);
      await documents.close(CHAPTER_A);
      documents.discardAndClose(CHAPTER_A);
      await flushMicrotasks();
      expect(store.cleared).toHaveLength(0);
      expect(store.logs[CHAPTER_A]?.content).toBe("恢复的正文");
      await kernel.dispose();
    },
  );

  it.each(["unknown", "write-uncertain"])(
    "retains an uncertain write after undo and an equal foreground read (%s)",
    async (code) => {
      const { kernel, documents } = setup();
      const store = createStore({ [CHAPTER_A]: { content: "原文" } });
      let reject!: () => void;
      store.save = () =>
        new Promise((_, fail) => {
          reject = () => fail({ code, message: "未能核实" });
        });
      documents.attachVault("content://provider/tree/1", {
        ...store,
        requiresExplicitOverwrite: true,
      });
      await documents.open(CHAPTER_A);
      documents.updateContent(CHAPTER_A, "待写");
      const save = documents.save(CHAPTER_A);
      await flushMicrotasks();
      documents.updateContent(CHAPTER_A, "原文");
      reject();
      expect(await save).toBe(false);
      await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
      expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
        conflict: true,
        hasUnsaved: true,
      });
      expect(await documents.retry(CHAPTER_A)).toBe(false);
      expect(store.cleared).toHaveLength(0);
      expect(store.logs[CHAPTER_A]?.content).toBe("原文");
      await kernel.dispose();
    },
  );

  it("prompts for a differing recovery log and restores through the normal save flow", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "磁盘内容" } },
      { [CHAPTER_A]: recoveryOf() },
    );
    documents.attachVault("/vault", store);
    const events: string[] = [];
    documents.events.on("reload", (id) => events.push(`reload:${id}`));
    documents.events.on("save", (id, result) => events.push(`save:${id}:${result}`));

    await documents.open(CHAPTER_A, { title: "第1章 初入" });
    expect(documents.getText(CHAPTER_A)).toBe("磁盘内容");
    const prompted = statusOf(documents.snapshot().tabs, CHAPTER_A);
    expect(prompted.recovery).toMatchObject({
      content: "恢复的正文",
      deviceName: "测试电脑",
      fromOtherDevice: false,
      stale: false,
    });
    expect(prompted.hasUnsaved).toBe(false);
    expect(store.saved).toHaveLength(0);

    documents.restoreRecovery(CHAPTER_A);
    expect(documents.getText(CHAPTER_A)).toBe("恢复的正文");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      recovery: null,
      hasUnsaved: true,
      saveState: "dirty",
    });
    expect(events).toContain(`reload:${CHAPTER_A}`);
    // The restored text is saved through the normal autosave path.
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.saved).toEqual([
      {
        relPath: CHAPTER_A,
        content: "恢复的正文",
        expectedMtimeMs: 1000,
        expectedHash: hashOf("磁盘内容"),
      },
    ]);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
    });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    expect(events).toContain(`save:${CHAPTER_A}:saved`);
    await kernel.dispose();
  });

  it("discards or dismisses a recovery prompt without overwriting the disk file", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "磁盘内容" } },
      { [CHAPTER_A]: recoveryOf({ content: "旧恢复内容" }) },
    );
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    // Dismiss keeps the log on disk for the next open.
    documents.dismissRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toBeNull();
    expect(store.logs[CHAPTER_A]?.content).toBe("旧恢复内容");
    expect(store.cleared).toHaveLength(0);

    // Reopening prompts again.
    documents.detachVault();
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery?.content).toBe("旧恢复内容");
    documents.discardRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect(documents.getText(CHAPTER_A)).toBe("磁盘内容");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      recovery: null,
      saveState: "saved",
      hasUnsaved: false,
    });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    expect(store.saved).toHaveLength(0);
    expect(store.files[CHAPTER_A]?.content).toBe("磁盘内容");
    await kernel.dispose();
  });

  it("keeps a dismissed recovery log across close and re-prompts when the tab is opened again", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "磁盘内容" } },
      { [CHAPTER_A]: recoveryOf({ content: "旧恢复内容" }) },
    );
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    documents.dismissRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toBeNull();
    expect(store.logs[CHAPTER_A]?.content).toBe("旧恢复内容");
    expect(store.cleared).toHaveLength(0);

    // Re-opening the already open tab brings the deferred prompt back.
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery?.content).toBe("旧恢复内容");
    documents.dismissRecovery(CHAPTER_A);
    await flushMicrotasks();

    // Closing the clean tab must not silently delete the other draft.
    await documents.close(CHAPTER_A);
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(store.logs[CHAPTER_A]?.content).toBe("旧恢复内容");
    expect(store.cleared).toHaveLength(0);

    // Opening the file again prompts with the preserved log.
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery?.content).toBe("旧恢复内容");
    expect(store.logs[CHAPTER_A]?.content).toBe("旧恢复内容");
    await kernel.dispose();
  });

  it("does not overwrite or clear an undecided recovery log while it is deferred", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "磁盘内容" } },
      { [CHAPTER_A]: recoveryOf({ content: "另一台设备的草稿" }) },
    );
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.dismissRecovery(CHAPTER_A);
    await flushMicrotasks();

    // Editing while the prompt is deferred must not replace the discovered log.
    documents.updateContent(CHAPTER_A, "本地新编辑");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();
    expect(store.records.size).toBe(2);
    expect(store.records.get(CHAPTER_A)?.content).toBe("另一台设备的草稿");
    expect(store.logs[CHAPTER_A]?.content).toBe("本地新编辑");

    // A conflicting external change must not overwrite it either.
    store.files[CHAPTER_A] = {
      content: "外部冲突",
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
      lossy: false,
      mtimeMs: 5000,
    };
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("error");
    expect(documents.getText(CHAPTER_A)).toBe("本地新编辑");
    expect(store.records.size).toBe(2);
    expect(store.records.get(CHAPTER_A)?.content).toBe("另一台设备的草稿");
    expect(store.logs[CHAPTER_A]?.content).toBe("本地新编辑");

    // Discarding the conflicting local edits keeps the discovered log.
    await documents.close(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).pending).toBe("discard");
    documents.discardAndClose(CHAPTER_A);
    await flushMicrotasks();
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(store.logs[CHAPTER_A]?.content).toBe("另一台设备的草稿");
    expect(store.records.size).toBe(1);
    await kernel.dispose();
  });

  it("keeps the latest edit and deferred originals across a slow save, conflict and vault switch", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "原文" } },
      { [CHAPTER_A]: recoveryOf({ content: "未决旧稿" }) },
    );
    const save = store.save.bind(store);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    store.save = async (input) => {
      if (input.content === "第一稿") await held;
      else throw { code: "conflict", message: "文件已被改写" };
      return save(input);
    };
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.dismissRecovery(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "第一稿");
    await vi.advanceTimersByTimeAsync(400);
    const saving = documents.save(CHAPTER_A);
    await flushMicrotasks();
    documents.updateContent(CHAPTER_A, "保存期间的新稿");
    await vi.advanceTimersByTimeAsync(400);
    release();
    expect(await saving).toBe(false);
    await flushMicrotasks();
    expect(store.files[CHAPTER_A]?.content).toBe("第一稿");
    expect([...store.records.values()].map((item) => item.content)).toEqual([
      "未决旧稿",
      "保存期间的新稿",
    ]);
    documents.detachVault();
    documents.attachVault("/other", createStore({ [CHAPTER_A]: { content: "其他书库" } }));
    await documents.open(CHAPTER_A);
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    documents.detachVault();
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(documents.snapshot().tabs[0]?.recovery?.content).toBe("保存期间的新稿");
    documents.dismissRecovery(CHAPTER_A);
    expect(documents.snapshot().tabs[0]?.recovery?.content).toBe("未决旧稿");
    documents.discardRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect([...store.records.values()].map((item) => item.content)).toEqual(["保存期间的新稿"]);
    await kernel.dispose();
  });

  it("preserves an unreadable record warning after writing and cleaning an independent draft", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    store.readRecovery = async () => ({ records: [], warnings: ["未知版本，原件已保留"] });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "新草稿");
    await vi.advanceTimersByTimeAsync(400);
    expect(store.records.size).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.records.size).toBe(0);
    expect(documents.snapshot().tabs[0]).toMatchObject({
      saveState: "saved",
      recoveryError: "未知版本，原件已保留",
    });
    await kernel.dispose();
  });

  it("retires a stale receipt permanently while still clearing later owned drafts", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    const clear = store.clearRecovery!.bind(store);
    const attempts: (string | null)[] = [];
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地");
    await vi.advanceTimersByTimeAsync(400);
    const [first] = store.records.keys();
    store.clearRecovery = async (path, token) => {
      attempts.push(token);
      if (token === first) throw { code: "conflict", message: "草稿已被替换" };
      await clear(path, token);
    };
    documents.updateContent(CHAPTER_A, "继续输入");
    await vi.advanceTimersByTimeAsync(2400);
    expect(attempts.filter((token) => token === first)).toHaveLength(1);
    expect([...store.records.keys()]).toEqual([first]);
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("草稿已被替换");
    expect(store.files[CHAPTER_A]?.content).toBe("继续输入");
    await kernel.dispose();
  });

  it("never sends a local clear without a receipt even after an immediate save", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "立即保存");
    expect(await documents.save(CHAPTER_A)).toBe(true);
    await flushMicrotasks();
    expect(store.cleared).toEqual([]);
    await kernel.dispose();
  });

  it("does not infer ownership from matching disk text or time", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "磁盘内容" } },
      {
        [CHAPTER_A]: recoveryOf({
          content: "磁盘内容",
          fromOtherDevice: true,
          stale: true,
        }),
      },
    );
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery?.content).toBe("磁盘内容");
    expect(store.logs[CHAPTER_A]).toBeDefined();
    expect(store.cleared).toEqual([]);
    await kernel.dispose();
  });

  it("writes the latest unsaved text debounced and clears the log on save", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    documents.updateContent(CHAPTER_A, "原文甲");
    await vi.advanceTimersByTimeAsync(300);
    expect(store.written).toHaveLength(0);
    documents.updateContent(CHAPTER_A, "原文甲乙");
    await vi.advanceTimersByTimeAsync(399);
    expect(store.written).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(store.written).toHaveLength(1);
    expect(store.written[0]).toEqual({ relPath: CHAPTER_A, content: "原文甲乙" });
    expect(store.logs[CHAPTER_A]?.content).toBe("原文甲乙");

    documents.updateContent(CHAPTER_A, "原文甲乙丙");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();
    expect(store.logs[CHAPTER_A]?.content).toBe("原文甲乙丙");

    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    expect(store.saved.at(-1)).toMatchObject({
      relPath: CHAPTER_A,
      content: "原文甲乙丙",
      expectedMtimeMs: 1000,
      expectedHash: hashOf("原文"),
    });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    await kernel.dispose();
  });

  it("writes the latest draft every three seconds of continuous edits without autosaving", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    for (let round = 1; round <= 2; round++) {
      for (let edit = 1; edit <= 10; edit++) {
        if (edit > 1) await vi.advanceTimersByTimeAsync(300);
        documents.updateContent(CHAPTER_A, `第${round}轮草稿${edit}`);
      }
      await vi.advanceTimersByTimeAsync(299);
      expect(store.written).toHaveLength(round - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(store.written).toHaveLength(round);
      expect(store.logs[CHAPTER_A]?.content).toBe(`第${round}轮草稿10`);
    }
    expect(store.saved).toEqual([]);

    // The last edit was 300 ms ago. Only the normal autosave should still fire.
    await vi.advanceTimersByTimeAsync(1699);
    expect(store.saved).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]?.content).toBe("第2轮草稿10");
    expect(store.written).toHaveLength(2);
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    await kernel.dispose();
  });

  it("auto reloads a clean document without dropping a dismissed recovery prompt", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "原磁盘" } },
      { [CHAPTER_A]: recoveryOf({ content: "旧日志" }) },
    );
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.dismissRecovery(CHAPTER_A);
    await flushMicrotasks();

    store.files[CHAPTER_A] = {
      content: "外部新内容",
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
      lossy: false,
      mtimeMs: 2000,
    };
    const reloads: string[] = [];
    documents.events.on("reload", (id) => reloads.push(id));
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    await flushMicrotasks();
    expect(documents.getText(CHAPTER_A)).toBe("外部新内容");
    const reloaded = statusOf(documents.snapshot().tabs, CHAPTER_A);
    expect(reloaded).toMatchObject({
      saveState: "saved",
      conflict: false,
      hasUnsaved: false,
    });
    // The undecided log survives and the prompt is surfaced again.
    expect(reloaded.recovery?.content).toBe("旧日志");
    expect(reloads).toEqual([CHAPTER_A]);
    expect(store.logs[CHAPTER_A]?.content).toBe("旧日志");
    expect(store.cleared).toHaveLength(0);

    documents.discardRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toBeNull();

    // Saving now uses the refreshed mtime and hash baseline.
    documents.updateContent(CHAPTER_A, "外部新内容再改");
    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    expect(store.saved.at(-1)).toMatchObject({
      content: "外部新内容再改",
      expectedMtimeMs: 2000,
      expectedHash: hashOf("外部新内容"),
    });
    await kernel.dispose();
  });

  it("holds an automatic reload while the IME is composing", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    const composition = compositionGuard();
    let opens = 0;
    const baseOpen = store.open.bind(store);
    store.open = async (id) => {
      opens += 1;
      return baseOpen(id);
    };
    store.files[CHAPTER_A] = {
      content: "外部新内容",
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
      lossy: false,
      mtimeMs: 2000,
    };

    composition.start();
    const applying = documents.applyExternalChanges(
      [{ relPath: CHAPTER_A, kind: "modified" }],
      composition.guard,
    );
    await flushMicrotasks();
    expect(opens).toBe(0);
    expect(documents.getText(CHAPTER_A)).toBe("原文");

    composition.end();
    await applying;
    expect(opens).toBe(1);
    expect(documents.getText(CHAPTER_A)).toBe("外部新内容");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("saved");
    await kernel.dispose();
  });

  it("re-checks composition after the disk read and keeps text committed meanwhile", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    const composition = compositionGuard();
    let armed = false;
    let readStarted!: () => void;
    let releaseRead!: () => void;
    const started = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const baseOpen = store.open.bind(store);
    store.open = async (id) => {
      if (!armed) {
        return baseOpen(id);
      }
      armed = false;
      const stored = await baseOpen(id);
      readStarted();
      await gate;
      return stored;
    };
    store.files[CHAPTER_A] = {
      content: "外部新内容",
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
      lossy: false,
      mtimeMs: 2000,
    };

    armed = true;
    const applying = documents.applyExternalChanges(
      [{ relPath: CHAPTER_A, kind: "modified" }],
      composition.guard,
    );
    await started;
    // The user starts composing while the external file is being read.
    composition.start();
    releaseRead();
    await flushMicrotasks();
    expect(documents.getText(CHAPTER_A)).toBe("原文");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("saved");

    // The committed preedit text reaches the kernel before the reload resumes.
    documents.updateContent(CHAPTER_A, "本地组字");
    composition.end();
    await applying;
    await flushMicrotasks();
    expect(documents.getText(CHAPTER_A)).toBe("本地组字");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "error",
      conflict: true,
    });
    expect(store.logs[CHAPTER_A]?.content).toBe("本地组字");
    expect(store.files[CHAPTER_A]?.content).toBe("外部新内容");
    await kernel.dispose();
  });

  it("surfaces recovery log read, write and clear failures and clears them after success", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    const baseRead = store.readRecovery!.bind(store);
    let failRead = true;
    store.readRecovery = async (relPath) => {
      if (failRead) {
        failRead = false;
        throw new Error("disk read denied");
      }
      return baseRead(relPath);
    };
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toContain(
      "读取恢复日志失败",
    );
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toContain(
      "disk read denied",
    );
    expect(documents.getText(CHAPTER_A)).toBe("原文");

    const baseWrite = store.writeRecovery!.bind(store);
    let failWrite = true;
    store.writeRecovery = async (relPath, content) => {
      if (failWrite) {
        failWrite = false;
        throw new Error("disk full");
      }
      return baseWrite(relPath, content);
    };
    documents.updateContent(CHAPTER_A, "本地改");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toContain(
      "写入恢复日志失败",
    );
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toContain("disk full");

    documents.updateContent(CHAPTER_A, "本地再改");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toBeNull();
    expect(store.logs[CHAPTER_A]?.content).toBe("本地再改");

    const baseClear = store.clearRecovery!.bind(store);
    let failClear = true;
    store.clearRecovery = async (relPath, token) => {
      if (failClear) {
        failClear = false;
        throw new Error("clear denied");
      }
      return baseClear(relPath, token);
    };
    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("saved");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recoveryError).toContain(
      "清理恢复日志失败",
    );
    expect(store.logs[CHAPTER_A]?.content).toBe("本地再改");

    documents.updateContent(CHAPTER_A, "最终稿");
    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      recoveryError: null,
    });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    await kernel.dispose();
  });

  it("keeps local edits on external modification, writes recovery and resolves by overwrite", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "磁盘原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地修改");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();

    store.files[CHAPTER_A] = {
      content: "外部修改",
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
      lossy: false,
      mtimeMs: 5000,
    };
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    await flushMicrotasks();
    expect(documents.getText(CHAPTER_A)).toBe("本地修改");
    const conflicted = statusOf(documents.snapshot().tabs, CHAPTER_A);
    expect(conflicted).toMatchObject({
      saveState: "error",
      conflict: true,
      hasUnsaved: true,
    });
    expect(conflicted.saveError).toContain("外部修改");
    expect(store.logs[CHAPTER_A]?.content).toBe("本地修改");

    // Autosave does not silently overwrite the externally changed file.
    const savesBefore = store.saved.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.saved).toHaveLength(savesBefore);

    // "Overwrite disk" writes without the mtime/hash guard and clears the log.
    expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(true);
    await flushMicrotasks();
    expect(store.saved.at(-1)).toEqual({
      relPath: CHAPTER_A,
      content: "本地修改",
      expectedMtimeMs: null,
      expectedHash: null,
    });
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      conflict: false,
      hasUnsaved: false,
    });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    expect(store.files[CHAPTER_A]?.content).toBe("本地修改");
    await kernel.dispose();
  });

  it("detects same-mtime content changes with the expected hash", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地修改");
    // External change that keeps mtime and even matches the hash check input.
    store.files[CHAPTER_A] = {
      content: "外部同时间修改",
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
      lossy: false,
      mtimeMs: 1000,
    };
    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    expect(store.saved.at(-1)?.expectedHash).toBe(hashOf("原文"));
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "error",
      conflict: true,
      hasUnsaved: true,
    });
    expect(documents.getText(CHAPTER_A)).toBe("本地修改");
    expect(store.logs[CHAPTER_A]?.content).toBe("本地修改");
    expect(store.files[CHAPTER_A]?.content).toBe("外部同时间修改");
    await kernel.dispose();
  });

  it("treats an externally deleted file as a conflict even without local edits", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原有正文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    delete store.files[CHAPTER_A];

    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "deleted" }]);
    await flushMicrotasks();
    expect(documents.getText(CHAPTER_A)).toBe("原有正文");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "error",
      conflict: true,
      hasUnsaved: true,
    });
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveError).toContain("删除");
    expect(store.logs[CHAPTER_A]?.content).toBe("原有正文");
    // Exiting is refused while the deletion conflict is unresolved.
    const flush = await documents.flushAll("exit");
    expect(flush.ok).toBe(false);
    expect(documents.getText(CHAPTER_A)).toBe("原有正文");

    // Overwrite recreates the file with the preserved local content.
    expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(true);
    await flushMicrotasks();
    expect(store.files[CHAPTER_A]?.content).toBe("原有正文");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      conflict: false,
      hasUnsaved: false,
    });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    await kernel.dispose();
  });

  it("treats external deletion of a dirty document as a conflict and keeps the local edits", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "未保存本地");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();
    delete store.files[CHAPTER_A];

    // The watcher may report a not-found removal even for a modified event.
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    await flushMicrotasks();
    expect(documents.getText(CHAPTER_A)).toBe("未保存本地");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("error");
    expect(store.logs[CHAPTER_A]?.content).toBe("未保存本地");
    expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(true);
    await flushMicrotasks();
    expect(store.files[CHAPTER_A]?.content).toBe("未保存本地");
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    await kernel.dispose();
  });

  it("exposes other-device stale recovery info and leaves normalization decisions to the user", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" } },
      {
        [CHAPTER_A]: recoveryOf({
          content: "# 夜雨恢复",
          deviceName: "另一台电脑",
          deviceId: "device-other",
          fromOtherDevice: true,
          stale: true,
        }),
      },
    );
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toMatchObject({
      content: "# 夜雨恢复",
      deviceName: "另一台电脑",
      fromOtherDevice: true,
      stale: true,
    });

    documents.restoreRecovery(CHAPTER_A);
    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    const pending = statusOf(documents.snapshot().tabs, CHAPTER_A);
    expect(pending).toMatchObject({ pending: "normalize", hasUnsaved: true });
    expect(documents.getText(CHAPTER_A)).toBe("# 夜雨恢复");
    expect(store.saved).toHaveLength(0);
    expect(store.logs[CHAPTER_A]?.content).toBe("# 夜雨恢复");

    const refused = await documents.flushAll("exit");
    expect(refused.ok).toBe(false);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).pending).toBe("normalize");
    expect(documents.getText(CHAPTER_A)).toBe("# 夜雨恢复");

    expect(await documents.acceptNormalization(CHAPTER_A)).toBe(true);
    await flushMicrotasks();
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]).toMatchObject({
      content: "# 夜雨恢复",
      expectedMtimeMs: 1000,
      expectedHash: hashOf("# 夜雨"),
    });
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      pending: null,
    });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    await kernel.dispose();
  });

  it("keeps the recovery log through a save failure and clears it when the tab is discarded", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地修改");
    store.conflictNext = true;
    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "error",
      conflict: true,
    });
    expect(store.logs[CHAPTER_A]?.content).toBe("本地修改");

    await documents.close(CHAPTER_A);
    const pending = statusOf(documents.snapshot().tabs, CHAPTER_A);
    expect(pending.pending).toBe("discard");
    // Canceling the discard decision keeps the log and local text.
    documents.cancelPending(CHAPTER_A);
    expect(store.logs[CHAPTER_A]?.content).toBe("本地修改");
    expect(documents.getText(CHAPTER_A)).toBe("本地修改");

    await documents.close(CHAPTER_A);
    documents.discardAndClose(CHAPTER_A);
    await flushMicrotasks();
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    expect(store.files[CHAPTER_A]?.content).toBe("原文");
    await kernel.dispose();
  });
});
