import { afterEach, describe, expect, it, vi } from "vitest";

import type { DocumentId, DocumentStatus } from "@loreapp/mod-api";

import { Kernel, type DocumentStore, type SaveDocumentInput, type StoredRecovery } from "../index";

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
  logs: Record<string, StoredRecovery>;
  cleared: string[];
  written: Array<{ relPath: string; content: string }>;
  conflictNext: boolean;
}

function hashOf(content: string): string {
  return `hash:${content}`;
}

function createStore(
  initial: Record<string, FakeFile>,
  logs: Record<string, StoredRecovery> = {},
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
  const store: FakeStore = {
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
      const log = store.logs[relPath];
      return log ? { ...log } : null;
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
    },
    async clearRecovery(relPath) {
      store.cleared.push(relPath);
      delete store.logs[relPath];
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

function recoveryOf(overrides: Partial<StoredRecovery> = {}): StoredRecovery {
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
      await write(id, text);
    };
    documents.updateContent(CHAPTER_A, "上一次");
    await vi.advanceTimersByTimeAsync(400);
    const closing = documents.close(CHAPTER_A);
    await flushMicrotasks();
    const reopening = documents.open(CHAPTER_A);
    await flushMicrotasks();
    documents.updateContent(CHAPTER_A, "新草稿");
    await vi.advanceTimersByTimeAsync(400);
    release();
    await Promise.all([closing, reopening]);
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
    store.clearRecovery = async (id) => {
      if (holdNext) {
        holdNext = false;
        clearStarted();
        await held;
      }
      await clear(id);
    };

    documents.updateContent(CHAPTER_A, "旧版本");
    expect(await documents.save(CHAPTER_A)).toBe(true);
    await started;
    documents.updateContent(CHAPTER_A, "新草稿");
    releaseClear();
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();
    expect(store.logs[CHAPTER_A]?.content).toBe("新草稿");

    expect(await documents.save(CHAPTER_A)).toBe(true);
    await flushMicrotasks();
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    await kernel.dispose();
  });

  it("serializes same-path recovery cleanup across close and reopen", async () => {
    vi.useFakeTimers();
    const initialLog = recoveryOf({ content: "原文" });
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } }, { [CHAPTER_A]: initialLog });
    documents.attachVault("/vault", store);

    let releaseClear!: () => void;
    let clearStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      clearStarted = resolve;
    });
    const held = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    const clear = store.clearRecovery!.bind(store);
    let firstClear = true;
    store.clearRecovery = async (id) => {
      if (firstClear) {
        firstClear = false;
        clearStarted();
        await held;
      }
      await clear(id);
    };

    await documents.open(CHAPTER_A);
    await started;
    await documents.close(CHAPTER_A);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "重新打开后的草稿");
    releaseClear();
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();

    expect(store.logs[CHAPTER_A]?.content).toBe("重新打开后的草稿");
    expect(documents.getText(CHAPTER_A)).toBe("重新打开后的草稿");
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
      await writeOld(id, content);
    };

    documents.attachVault("/old", oldStore);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "旧书库草稿");
    await vi.advanceTimersByTimeAsync(400);
    await oldWriteReady;

    documents.detachVault();

    const newStore = createStore({ [CHAPTER_A]: { content: "新书库正文" } });
    documents.attachVault("/new", newStore);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "新书库草稿");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();

    expect(newStore.written).toEqual([{ relPath: CHAPTER_A, content: "新书库草稿" }]);
    releaseOldWrite();
    await flushMicrotasks();
    await kernel.dispose();
  });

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
    expect(store.written).toHaveLength(0);
    expect(store.logs[CHAPTER_A]?.content).toBe("另一台设备的草稿");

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
    expect(store.written).toHaveLength(0);
    expect(store.logs[CHAPTER_A]?.content).toBe("另一台设备的草稿");

    // Discarding the conflicting local edits keeps the discovered log.
    await documents.close(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).pending).toBe("discard");
    documents.discardAndClose(CHAPTER_A);
    await flushMicrotasks();
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(store.logs[CHAPTER_A]?.content).toBe("另一台设备的草稿");
    expect(store.cleared).toHaveLength(0);
    await kernel.dispose();
  });

  it("clears a stale log automatically only when its text already matches disk", async () => {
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
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toBeNull();
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    expect(store.cleared).toEqual([CHAPTER_A]);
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
      await baseWrite(relPath, content);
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
    store.clearRecovery = async (relPath) => {
      if (failClear) {
        failClear = false;
        throw new Error("clear denied");
      }
      return baseClear(relPath);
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
