import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, statusOf } from "./fixtures/documents";
import { createStore, setup, flushMicrotasks, hashOf } from "./fixtures/recovery-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService recovery queue", () => {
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
});
