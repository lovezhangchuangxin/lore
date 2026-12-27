import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, statusOf } from "./fixtures/documents";
import { createStore, setup, flushMicrotasks, recoveryOf } from "./fixtures/recovery-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService recovery records", () => {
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
