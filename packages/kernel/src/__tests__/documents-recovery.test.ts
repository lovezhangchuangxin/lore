import { afterEach, describe, expect, it, vi } from "vitest";

import type { DocumentId, DocumentStatus } from "@loreapp/mod-api";

import type { DocumentStore, SaveDocumentInput, CheckpointRecoveryStore } from "../index";
import {
  CHAPTER_A,
  createStore,
  setup,
  flushMicrotasks,
  hashOf,
  recoveryOf,
} from "./fixtures/recovery-store";

function statusOf(tabs: readonly DocumentStatus[], id: DocumentId): DocumentStatus {
  const status = tabs.find((tab) => tab.id === id);
  if (!status) {
    throw new Error(`tab not open: ${id}`);
  }
  return status;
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
    const write = store.recovery.write;
    store.recovery.write = async (id, text, baseline) => {
      if (text === "上一次") await held;
      return write(id, text, baseline);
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

  it("waits for post-save draft cleanup before reporting exit flushed", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    let releaseClear!: () => void;
    const clearHeld = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    const clear = store.recovery.clear;
    let holdClear = true;
    store.recovery.clear = async (id, token) => {
      if (holdClear) {
        holdClear = false;
        await clearHeld;
      }
      await clear(id, token);
    };
    documents.updateContent(CHAPTER_A, "待保存后清理");
    await vi.advanceTimersByTimeAsync(400);
    const flushing = documents.flushAll("exit");
    await flushMicrotasks();
    expect(store.logs[CHAPTER_A]?.content).toBe("待保存后清理");
    releaseClear();
    expect(await flushing).toEqual({ ok: true });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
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
    const clear = store.recovery.clear;
    let holdNext = true;
    store.recovery.clear = async (id, token) => {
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
    const clear = store.recovery.clear;
    store.recovery.clear = async (id, token) => {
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
    const clear = store.recovery.clear;
    store.recovery.clear = async (id, token) => {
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
    store.recovery.read = async () => {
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
    const read = store.recovery.read;
    let failFirst = true;
    store.recovery.read = async (relPath) => {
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
    store.recovery.read = async () => {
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

  it("preserves a late draft for review once a successful save has moved its baseline", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "原文" } },
      { [CHAPTER_A]: recoveryOf({ content: "另一份草稿" }) },
    );
    const read = store.recovery.read;
    let failFirst = true;
    store.recovery.read = async (relPath) => {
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
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("书库恢复");
    documents.discardRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect(store.records.get(CHAPTER_A)?.content).toBe("另一份草稿");
    expect(store.files[CHAPTER_A]?.content).toBe("本地新稿");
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
    const writeOld = oldStore.recovery.write;
    oldStore.recovery.write = async (id, content, baseline) => {
      oldWriteStarted();
      await oldWriteGate;
      return writeOld(id, content, baseline);
    };

    documents.attachVault("/old", oldStore);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "旧书库草稿");
    await vi.advanceTimersByTimeAsync(400);
    await oldWriteReady;

    documents.updateContent(CHAPTER_A, "切换前尚未入队的修改");
    expect(documents.detachIfSettled()).toBe(false);
    expect(await documents.flushAll()).toEqual({ ok: true });
    expect(oldStore.files[CHAPTER_A]?.content).toBe("切换前尚未入队的修改");
    expect(documents.detachIfSettled()).toBe(true);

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
    expect(oldStore.records.size).toBe(0);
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
      open: store.openProvider,
      recovery: store.checkpoint,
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
      recovery: store.checkpoint,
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

  it("retains the prior provider object's last input before accepting a replacement with another identity", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    let identity = "old";
    documents.attachVault("content://provider/tree/1", {
      ...store,
      recovery: store.checkpoint,
      open: async (path) => ({ ...(await store.open(path)), providerIdentity: identity }),
    });
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "仍在输入");
    identity = "new";
    store.files[CHAPTER_A]!.content = "新对象";
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    await vi.advanceTimersByTimeAsync(1);
    documents.updateContent(CHAPTER_A, "加载前最后输入");
    await documents.reload(CHAPTER_A);
    expect(documents.getText(CHAPTER_A)).toBe("新对象");
    expect(store.logs[CHAPTER_A]?.content).toBe("加载前最后输入");
    expect(store.cleared).toHaveLength(0);
    documents.updateContent(CHAPTER_A, "新对象的修改");
    await vi.advanceTimersByTimeAsync(2400);
    expect(store.files[CHAPTER_A]?.content).toBe("新对象的修改");
    expect(store.archived.map((draft) => draft.content)).toContain("加载前最后输入");
    await kernel.dispose();
  });

  it("treats a confirmed write-not-started rejection as an ordinary failed save with a retry", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原稿" } });
    const save = store.save.bind(store);
    let reject = true;
    store.save = async (input) => {
      if (reject) {
        throw { code: "write-not-started", message: "尚未开始写入：提供方未返回输出流。" };
      }
      return save(input);
    };
    documents.attachVault("content://provider/tree/1", {
      ...store,
      open: store.openProvider,
      recovery: store.checkpoint,
    });
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "保留这份草稿");
    expect(await documents.save(CHAPTER_A)).toBe(false);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "error",
      conflict: false,
      unconfirmed: false,
      hasUnsaved: true,
      saveError: "尚未开始写入：提供方未返回输出流。",
    });
    expect(store.files[CHAPTER_A]?.content).toBe("原稿");
    expect(store.logs[CHAPTER_A]?.content).toBe("保留这份草稿");
    expect(store.saved).toHaveLength(0);
    reject = false;
    expect(await documents.retry(CHAPTER_A)).toBe(true);
    await flushMicrotasks();
    expect(store.files[CHAPTER_A]?.content).toBe("保留这份草稿");
    expect(store.saved).toHaveLength(1);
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
      open: store.openProvider,
      recovery: store.checkpoint,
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
    const write = store.checkpoint.write;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preserve = vi.fn<CheckpointRecoveryStore["write"]>(async (input) => {
      if (input.preservePrevious) await pending;
      return write(input);
    });
    documents.attachVault("content://provider/tree/1", {
      ...store,
      open: store.openProvider,
      recovery: { ...store.checkpoint, write: preserve },
    });
    await documents.open(CHAPTER_A);
    documents.dismissRecovery(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "新编辑");
    const saving = documents.save(CHAPTER_A);
    await flushMicrotasks();
    expect(preserve).toHaveBeenCalledExactlyOnceWith({
      relPath: CHAPTER_A,
      content: "新编辑",
      preservePrevious: true,
      providerIdentity: "provider",
      baseline: { mtimeMs: 1000, hash: hashOf("原文") },
      revision: { draft: "1".padStart(64, "0"), pending: null },
    });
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
    expect(store.archived).toEqual([recoveryOf()]);
    expect(store.files[CHAPTER_A]!.content).toBe("新编辑");
    expect(store.saved).toHaveLength(1);
    expect(store.cleared).toEqual([CHAPTER_A]);
    documents.updateContent(CHAPTER_A, "新编辑第二次");
    await vi.advanceTimersByTimeAsync(400);
    expect(preserve).toHaveBeenLastCalledWith({
      relPath: CHAPTER_A,
      content: "新编辑第二次",
      preservePrevious: false,
      providerIdentity: "provider",
      baseline: { mtimeMs: 1001, hash: hashOf("新编辑") },
      revision: { draft: null, pending: null },
    });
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
        open: store.openProvider,
        recovery: {
          ...store.checkpoint,
          write: async (input) => {
            if (input.content === "待写") await waiting;
            return store.checkpoint.write(input);
          },
        } satisfies CheckpointRecoveryStore,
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
      recovery: store.checkpoint,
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
      open: store.openProvider,
      recovery: {
        ...store.checkpoint,
        clear: async (input) => {
          await cleanup;
          return store.checkpoint.clear(input);
        },
      } satisfies CheckpointRecoveryStore,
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
        store.checkpoint.read = async () => {
          throw new Error("未知格式");
        };
      documents.attachVault("content://provider/tree/1", {
        ...store,
        open: store.openProvider,
        recovery: { ...store.checkpoint, write },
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
      else
        expect(write).toHaveBeenCalledWith({
          relPath: CHAPTER_A,
          content: "未保存",
          preservePrevious: true,
          providerIdentity: "provider",
          baseline: { mtimeMs: 1000, hash: hashOf("原文") },
          revision: { draft: "1".padStart(64, "0"), pending: null },
        });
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
        open: store.openProvider,
        recovery: store.checkpoint,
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
    expect(documents.detachIfSettled()).toBe(true);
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
    expect(documents.detachIfSettled()).toBe(false);
    await documents.reload(CHAPTER_A);
    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/other", createStore({ [CHAPTER_A]: { content: "其他书库" } }));
    await documents.open(CHAPTER_A);
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(documents.snapshot().tabs[0]?.recovery?.content).toBe("保存期间的新稿");
    documents.dismissRecovery(CHAPTER_A);
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("书库恢复");
    documents.discardRecovery(CHAPTER_A);
    await flushMicrotasks();
    // A prior baseline is not a candidate, even after dismissing the matching one.
    expect([...store.records.values()].map((item) => item.content)).toEqual([
      "未决旧稿",
      "保存期间的新稿",
    ]);
    await documents.open(CHAPTER_A);
    documents.discardRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect([...store.records.values()].map((item) => item.content)).toEqual(["未决旧稿"]);
    await kernel.dispose();
  });

  it("preserves an unreadable record warning after writing and cleaning an independent draft", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    store.recovery.read = async () => ({ records: [], warnings: ["未知版本，原件已保留"] });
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
    const clear = store.recovery.clear;
    const attempts: (string | null)[] = [];
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地");
    await vi.advanceTimersByTimeAsync(400);
    const [first] = store.records.keys();
    store.recovery.clear = async (path, token) => {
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

  it("auto reloads a clean document but never associates its old draft with the new baseline", async () => {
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
    // A prior baseline can only be reviewed separately, even if a stale UI
    // action tries to restore or discard its draft after the reload.
    expect(reloaded.recovery).toBeNull();
    expect(reloaded.recoveryError).toContain("书库恢复");
    expect(reloads).toEqual([CHAPTER_A]);
    expect(store.logs[CHAPTER_A]?.content).toBe("旧日志");
    expect(store.cleared).toHaveLength(0);

    await documents.open(CHAPTER_A);
    documents.restoreRecovery(CHAPTER_A);
    documents.discardRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect(store.logs[CHAPTER_A]?.content).toBe("旧日志");
    expect(store.cleared).toHaveLength(0);
    expect(documents.getText(CHAPTER_A)).toBe("外部新内容");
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
    expect(store.logs[CHAPTER_A]?.content).toBe("旧日志");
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
    const baseRead = store.recovery.read;
    let failRead = true;
    store.recovery.read = async (relPath) => {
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

    const baseWrite = store.recovery.write;
    let failWrite = true;
    store.recovery.write = async (relPath, content, baseline) => {
      if (failWrite) {
        failWrite = false;
        throw { code: "io", message: "disk full" };
      }
      return baseWrite(relPath, content, baseline);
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

    const baseClear = store.recovery.clear;
    let failClear = true;
    store.recovery.clear = async (relPath, token) => {
      if (failClear) {
        failClear = false;
        throw { code: "io", message: "clear denied" };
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
      baseline: { mtimeMs: 1000, hash: "hash:磁盘原文" },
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
