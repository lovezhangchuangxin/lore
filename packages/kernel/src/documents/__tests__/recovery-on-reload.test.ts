import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, statusOf } from "./fixtures/documents";
import { createStore, setup, flushMicrotasks, hashOf, recoveryOf } from "./fixtures/recovery-store";

afterEach(() => vi.useRealTimers());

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

describe("DocumentsService recovery on reload", () => {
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
});
