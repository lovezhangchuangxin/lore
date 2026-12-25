import { afterEach, describe, expect, it, vi } from "vitest";

import type { DocumentId, DocumentStatus } from "@loreapp/mod-api";

import {
  Kernel,
  type DocumentStore,
  type KernelErrorReport,
  type SaveDocumentInput,
} from "../index";

interface FakeFile {
  content: string;
  encoding?: string;
  newline?: "lf" | "crlf" | "cr";
  mtimeMs?: number;
}

interface FakeStore extends DocumentStore {
  readonly saved: SaveDocumentInput[];
  files: Record<string, Required<FakeFile>>;
  /** Make the next `save` fail the way the host reports an on-disk change. */
  conflictNext: boolean;
}

function createStore(initial: Record<string, FakeFile>): FakeStore {
  const files: Record<string, Required<FakeFile>> = {};
  for (const [path, file] of Object.entries(initial)) {
    files[path] = {
      content: file.content,
      encoding: file.encoding ?? "UTF-8",
      newline: file.newline ?? "lf",
      mtimeMs: file.mtimeMs ?? 1000,
    };
  }
  const store: FakeStore = {
    saved: [],
    files,
    conflictNext: false,
    async open(relPath) {
      const file = files[relPath];
      if (!file) {
        throw new Error(`chapter not found: ${relPath}`);
      }
      return {
        content: file.content,
        kind: "chapter" as const,
        encoding: file.encoding,
        newline: file.newline,
        mtimeMs: file.mtimeMs,
        hash: "hash",
        bom: false,
        lossy: false,
      };
    },
    async save(input) {
      store.saved.push(input);
      if (store.conflictNext) {
        store.conflictNext = false;
        throw { code: "conflict", message: "file changed on disk" };
      }
      const file = files[input.relPath];
      // Same rule as the Rust side: a stale mtime is refused unless the write is unconditional.
      if (input.expectedMtimeMs !== null && (file?.mtimeMs ?? -1) !== input.expectedMtimeMs) {
        throw { code: "conflict", message: "file changed on disk" };
      }
      const mtimeMs = (file?.mtimeMs ?? 0) + 1;
      files[input.relPath] = {
        content: input.content,
        encoding: "UTF-8",
        newline: "lf",
        mtimeMs,
      };
      return { mtimeMs, hash: `hash-${mtimeMs}` };
    },
  };
  return store;
}

function setup() {
  const reports: KernelErrorReport[] = [];
  const kernel = new Kernel({ onError: (report) => reports.push(report) });
  return { kernel, documents: kernel.documents, reports };
}

function statusOf(tabs: readonly DocumentStatus[], id: DocumentId): DocumentStatus {
  const status = tabs.find((tab) => tab.id === id);
  if (!status) {
    throw new Error(`tab not open: ${id}`);
  }
  return status;
}

const CHAPTER_A = "示例书/正文/第1章 初入.md";
const CHAPTER_B = "示例书/正文/第2章 夜雨.md";
const CHAPTER_C = "示例书/正文/第3章 输入法测试.md";

/** Hold every `open` until `release(path)` is called, as a slow disk would. */
function holdOpens(store: FakeStore): (relPath: string) => void {
  const gates = new Map<string, () => void>();
  const read = store.open.bind(store);
  store.open = async (relPath) => {
    await new Promise<void>((resolve) => {
      gates.set(relPath, resolve);
    });
    return read(relPath);
  };
  return (relPath) => {
    gates.get(relPath)?.();
  };
}

describe("DocumentsService", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels a pending open on close, even if the same path is requested again", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "旧" } });
    documents.attachVault("/vault", store);
    const read = store.open.bind(store);
    const release = holdOpens(store);
    const old = documents.open(CHAPTER_A);
    await documents.close(CHAPTER_A);
    store.open = read;
    release(CHAPTER_A);
    await old;
    expect(documents.session().tabs).toEqual([]);
    await documents.open(CHAPTER_A);
    expect(documents.getActiveId()).toBe(CHAPTER_A);
    await kernel.dispose();
  });

  it("lets reselecting the current tab supersede a slow open", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "甲" }, [CHAPTER_B]: { content: "乙" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    const release = holdOpens(store);
    const slow = documents.open(CHAPTER_B);
    await documents.activate(CHAPTER_A);
    release(CHAPTER_B);
    await slow;
    expect(documents.getActiveId()).toBe(CHAPTER_A);
    await kernel.dispose();
  });

  it("ignores a canceled read failure when the same path has already been reopened", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "新正文" } });
    const read = store.open.bind(store);
    let failOld!: (error: unknown) => void;
    let finishNew!: () => void;
    let calls = 0;
    store.open = async (id) => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((_resolve, reject) => {
          failOld = reject;
        });
      }
      if (calls === 2)
        await new Promise<void>((resolve) => {
          finishNew = resolve;
        });
      return read(id);
    };
    documents.attachVault("/vault", store);

    const oldOpen = documents.open(CHAPTER_A);
    await documents.close(CHAPTER_A);
    const newOpen = documents.open(CHAPTER_A);
    failOld(new Error("old read failed"));
    await oldOpen;
    finishNew();
    await newOpen;

    expect(documents.getText(CHAPTER_A)).toBe("新正文");
    expect(documents.session().tabs).toEqual([CHAPTER_A]);
    await kernel.dispose();
  });

  it("does not activate a restored tab after its vault session was detached", async () => {
    const { kernel, documents } = setup();
    const oldStore = createStore({ [CHAPTER_A]: { content: "旧书库" } });
    const release = holdOpens(oldStore);
    documents.attachVault("/old", oldStore);
    const restoring = documents.restoreSession(
      { tabs: [CHAPTER_A], activeId: CHAPTER_A },
      () => "旧章节",
    );
    documents.detachVault();
    documents.attachVault("/new", createStore({ [CHAPTER_A]: { content: "新书库" } }));
    await documents.open(CHAPTER_A);
    release(CHAPTER_A);
    await restoring;
    expect(documents.getText(CHAPTER_A)).toBe("新书库");
    expect(documents.getActiveId()).toBe(CHAPTER_A);
    await kernel.dispose();
  });

  it.each(["close", "exit"])(
    "%s waits for undo back to the old baseline during a save",
    async (action) => {
      const { kernel, documents } = setup();
      const store = createStore({ [CHAPTER_A]: { content: "原文" } });
      documents.attachVault("/vault", store);
      await documents.open(CHAPTER_A);
      const save = store.save.bind(store);
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      store.save = async (input) => {
        await held;
        return save(input);
      };
      documents.updateContent(CHAPTER_A, "修改");
      const writing = documents.save(CHAPTER_A);
      documents.updateContent(CHAPTER_A, "原文");
      const leaving = action === "close" ? documents.close(CHAPTER_A) : documents.flushAll("exit");
      release();
      await Promise.all([writing, leaving]);
      expect(store.saved.map((item) => item.content)).toEqual(["修改", "原文"]);
      expect(documents.getActiveId()).toBe(action === "close" ? null : CHAPTER_A);
      await kernel.dispose();
    },
  );

  it("never applies a slow external read over a newer successful save", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    const read = store.open.bind(store);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    store.open = async (id) => {
      const old = await read(id);
      await held;
      return old;
    };
    const reload = documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    await Promise.resolve();
    documents.updateContent(CHAPTER_A, "新正文");
    expect(await documents.save(CHAPTER_A)).toBe(true);
    release();
    await reload;
    expect(documents.getText(CHAPTER_A)).toBe("新正文");
    await kernel.dispose();
  });

  it("waits for matching in-flight opens before a path mutation proceeds", async () => {
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_A]: { content: "甲" },
      [CHAPTER_B]: { content: "乙" },
    });
    const release = holdOpens(store);
    documents.attachVault("/vault", store);
    const opening = documents.open(CHAPTER_A);
    let waited = false;
    const waiting = documents
      .waitForPendingOpens((id) => id === CHAPTER_A)
      .then(() => {
        waited = true;
      });
    await Promise.resolve();
    expect(waited).toBe(false);
    release(CHAPTER_A);
    await opening;
    await waiting;
    expect(waited).toBe(true);
    expect(documents.getText(CHAPTER_A)).toBe("甲");
    kernel.dispose();
  });

  it("keeps the path-classified kind on each open document", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ "笔记.md": { content: "正文" } });
    const open = store.open.bind(store);
    store.open = async (relPath) => ({ ...(await open(relPath)), kind: "document" });
    documents.attachVault("/vault", store);
    await documents.open("笔记.md", { title: "笔记" });
    expect(documents.getKind("笔记.md")).toBe("document");
    expect(documents.getKind(CHAPTER_A)).toBeNull();
    expect(documents.snapshot().tabs[0]?.kind).toBe("document");
    kernel.dispose();
  });

  it("opens a document, activates it and publishes an immutable snapshot", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const events: string[] = [];
    documents.events.on("open", (id) => events.push(`open:${id}`));
    documents.events.on("activate", (id) => events.push(`activate:${id}`));
    await expect(documents.open(CHAPTER_A)).rejects.toThrow(/no vault/);

    const store = createStore({ [CHAPTER_A]: { content: "# 初入\n\n正文" } });
    documents.attachVault("/vault", store);
    const published: number[] = [];
    const unsubscribe = documents.subscribe((snapshot) => published.push(snapshot.revision));

    await documents.open(CHAPTER_A, { title: "第1章 初入" });

    expect(documents.getVaultPath()).toBe("/vault");
    expect(documents.getActiveId()).toBe(CHAPTER_A);
    expect(documents.getText(CHAPTER_A)).toBe("# 初入\n\n正文");
    expect(documents.getText("missing.md")).toBe("");
    const snapshot = documents.snapshot();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.tabs)).toBe(true);
    expect(Object.isFrozen(snapshot.tabs[0])).toBe(true);
    expect(snapshot.tabs[0]).toMatchObject({
      id: CHAPTER_A,
      title: "第1章 初入",
      saveState: "saved",
      hasUnsaved: false,
      // Placeholder count: every non-whitespace character, markers included.
      wordCount: 5,
      encoding: "UTF-8",
      newline: "lf",
      needsNormalization: false,
      conflict: false,
      pending: null,
    });
    expect(events).toEqual([`open:${CHAPTER_A}`, `activate:${CHAPTER_A}`]);
    expect(published.length).toBeGreaterThan(0);

    // Opening the same path again only activates it.
    await documents.open(CHAPTER_A);
    expect(documents.snapshot().tabs).toHaveLength(1);
    expect(events.filter((item) => item.startsWith("open"))).toHaveLength(1);

    unsubscribe();
    await expect(documents.open("missing.md")).rejects.toThrow(/chapter not found/);
    await kernel.dispose();
  });

  it("opens every requested document in request order and keeps the latest request in front", async () => {
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_A]: { content: "A" },
      [CHAPTER_B]: { content: "B" },
      [CHAPTER_C]: { content: "C" },
    });
    const release = holdOpens(store);
    documents.attachVault("/vault", store);

    const a = documents.open(CHAPTER_A, { title: "第1章 初入" });
    const b = documents.open(CHAPTER_B, { title: "第2章 夜雨" });
    const c = documents.open(CHAPTER_C, { title: "第3章 输入法测试" });
    // The last request's file arrives first: that is the tab to show.
    release(CHAPTER_C);
    await c;
    expect(documents.getActiveId()).toBe(CHAPTER_C);

    // The others still open, in the order they were asked for.
    release(CHAPTER_B);
    await b;
    release(CHAPTER_A);
    await a;
    expect(documents.snapshot().tabs.map((tab) => [tab.id, tab.title])).toEqual([
      [CHAPTER_A, "第1章 初入"],
      [CHAPTER_B, "第2章 夜雨"],
      [CHAPTER_C, "第3章 输入法测试"],
    ]);
    expect(documents.getActiveId()).toBe(CHAPTER_C);
    await kernel.dispose();
  });

  it("keeps the tab the user picked while an earlier request was still loading", async () => {
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_A]: { content: "A" },
      [CHAPTER_B]: { content: "B" },
      [CHAPTER_C]: { content: "C" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    await documents.open(CHAPTER_C);
    const release = holdOpens(store);

    const b = documents.open(CHAPTER_B);
    await documents.activate(CHAPTER_A);
    release(CHAPTER_B);
    await b;

    expect(documents.snapshot().tabs.map((tab) => tab.id)).toEqual([
      CHAPTER_A,
      CHAPTER_C,
      CHAPTER_B,
    ]);
    expect(documents.getActiveId()).toBe(CHAPTER_A);
    await kernel.dispose();
  });

  it("lets an earlier request take over when the latest one fails", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" } });
    const release = holdOpens(store);
    documents.attachVault("/vault", store);

    const a = documents.open(CHAPTER_A);
    const missing = documents.open("missing.md");
    release("missing.md");
    await expect(missing).rejects.toThrow(/chapter not found/);
    release(CHAPTER_A);
    await a;

    expect(documents.snapshot().tabs.map((tab) => tab.id)).toEqual([CHAPTER_A]);
    expect(documents.getActiveId()).toBe(CHAPTER_A);
    await kernel.dispose();
  });

  it("restores the earlier activation intent when the later pending open is closed", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" }, [CHAPTER_B]: { content: "B" } });
    const release = holdOpens(store);
    documents.attachVault("/vault", store);

    const earlier = documents.open(CHAPTER_B);
    const later = documents.open(CHAPTER_A);
    await documents.close(CHAPTER_A);

    release(CHAPTER_B);
    await earlier;
    expect(documents.getActiveId()).toBe(CHAPTER_B);

    release(CHAPTER_A);
    await later;
    await kernel.dispose();
  });

  it("joins a second request for a document still loading and brings it to the front", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" } });
    const release = holdOpens(store);
    documents.attachVault("/vault", store);

    // A session restore reads in the background; the user clicks the same
    // chapter before the file arrives.
    const restoring = documents.open(CHAPTER_A, { activate: false });
    let opened = false;
    const clicked = documents.open(CHAPTER_A).then(() => {
      opened = true;
    });
    await Promise.resolve();
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(opened).toBe(false);

    release(CHAPTER_A);
    await Promise.all([restoring, clicked]);
    expect(documents.snapshot().tabs.map((tab) => tab.id)).toEqual([CHAPTER_A]);
    expect(documents.getActiveId()).toBe(CHAPTER_A);
    await kernel.dispose();
  });

  it("flushes the active tab before a joined open request takes over", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" }, [CHAPTER_B]: { content: "B" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "A 改");
    const release = holdOpens(store);

    // A background restore request is already reading B; clicking B joins it.
    const restoring = documents.open(CHAPTER_B, { activate: false });
    const clicked = documents.open(CHAPTER_B);
    release(CHAPTER_B);
    await Promise.all([restoring, clicked]);

    expect(documents.getActiveId()).toBe(CHAPTER_B);
    // Leaving A saved it at once instead of waiting for the autosave timer.
    expect(store.saved).toEqual([
      { relPath: CHAPTER_A, content: "A 改", expectedMtimeMs: 1000, expectedHash: "hash" },
    ]);
    await kernel.dispose();
  });

  it("autosaves two seconds after the last edit and syncs status after 150 ms", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    const changes: string[] = [];
    documents.events.on("change", (_id, status) =>
      changes.push(`${status.saveState}:${status.wordCount}`),
    );

    documents.updateContent(CHAPTER_A, "原文新内容");
    // Status is throttled so keystrokes do not repaint the shell.
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "dirty",
      hasUnsaved: true,
      wordCount: 5,
    });
    await vi.advanceTimersByTimeAsync(1849);
    expect(store.saved).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(store.saved).toEqual([
      {
        relPath: CHAPTER_A,
        content: "原文新内容",
        expectedMtimeMs: 1000,
        expectedHash: "hash",
      },
    ]);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
    });
    expect(changes).toContain("dirty:5");
    expect(changes).toContain("saved:5");
    await kernel.dispose();
  });

  it("asks before converting a non UTF-8 / LF file and saves once accepted", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_B]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B)).toMatchObject({
      needsNormalization: true,
      encoding: "GBK",
      newline: "crlf",
    });

    documents.updateContent(CHAPTER_B, "# 夜雨改");
    await vi.advanceTimersByTimeAsync(2000);
    // The save is blocked until the user decides.
    expect(store.saved).toHaveLength(0);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B)).toMatchObject({
      saveState: "dirty",
      pending: "normalize",
    });

    documents.cancelPending(CHAPTER_B);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBeNull();
    expect(await documents.save(CHAPTER_B)).toBe(false);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");

    expect(await documents.acceptNormalization(CHAPTER_B)).toBe(true);
    expect(store.saved).toHaveLength(1);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B)).toMatchObject({
      saveState: "saved",
      pending: null,
      encoding: "UTF-8",
      newline: "lf",
      needsNormalization: false,
    });
    await kernel.dispose();
  });

  it("closes the tab after the conversion prompt when the user asked to close it", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_B]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });
    documents.updateContent(CHAPTER_B, "# 夜雨改");

    await documents.close(CHAPTER_B);
    expect(documents.snapshot().tabs).toHaveLength(1);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");

    await documents.acceptNormalization(CHAPTER_B);
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(documents.getActiveId()).toBeNull();
    await kernel.dispose();
  });

  it("closes a non UTF-8 tab without saving when the user drops the edits", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_B]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });

    // Prompted by autosave.
    documents.updateContent(CHAPTER_B, "# 夜雨改");
    await vi.advanceTimersByTimeAsync(2000);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");
    documents.discardAndClose(CHAPTER_B);
    expect(documents.snapshot().tabs).toHaveLength(0);

    // Prompted by closing the tab.
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });
    documents.updateContent(CHAPTER_B, "# 夜雨再改");
    await documents.close(CHAPTER_B);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");
    documents.discardAndClose(CHAPTER_B);

    // Nothing was written: the file is as it was, the edits are gone.
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(documents.getActiveId()).toBeNull();
    expect(store.saved).toHaveLength(0);
    expect(store.files[CHAPTER_B]?.content).toBe("# 夜雨");
    expect(documents.getText(CHAPTER_B)).toBe("");
    await kernel.dispose();
  });

  it("reports a conflict and resolves it by overwriting or reloading from disk", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    const results: string[] = [];
    documents.events.on("save", (_id, result) => results.push(result));

    // Someone edits the file outside the app.
    store.files[CHAPTER_A] = {
      content: "外部修改",
      encoding: "UTF-8",
      newline: "lf",
      mtimeMs: 2000,
    };
    documents.updateContent(CHAPTER_A, "本地修改");
    await vi.advanceTimersByTimeAsync(2000);

    const conflicted = statusOf(documents.snapshot().tabs, CHAPTER_A);
    expect(conflicted).toMatchObject({
      saveState: "error",
      hasUnsaved: true,
      conflict: true,
      pending: null,
    });
    expect(conflicted.saveError).toContain("外部修改");
    expect(results).toEqual(["failed"]);
    // A plain retry keeps failing: it still compares against the stale mtime.
    expect(await documents.save(CHAPTER_A)).toBe(false);
    expect(store.saved).toHaveLength(2);
    expect(store.saved.every((input) => input.expectedMtimeMs === 1000)).toBe(true);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).conflict).toBe(true);

    // "Load from disk" drops local edits and picks up the new mtime.
    await documents.reload(CHAPTER_A);
    expect(documents.getText(CHAPTER_A)).toBe("外部修改");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
      conflict: false,
      saveError: null,
    });
    documents.updateContent(CHAPTER_A, "外部修改再加一句");
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.saved.at(-1)?.expectedMtimeMs).toBe(2000);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("saved");

    // "Keep mine" writes without the mtime check and continues from the new mtime.
    store.files[CHAPTER_A] = {
      content: "外部第二次",
      encoding: "UTF-8",
      newline: "lf",
      mtimeMs: 9000,
    };
    documents.updateContent(CHAPTER_A, "本地第二次");
    await vi.advanceTimersByTimeAsync(2000);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "error",
      conflict: true,
    });
    expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(true);
    expect(store.saved.at(-1)).toEqual({
      relPath: CHAPTER_A,
      content: "本地第二次",
      expectedMtimeMs: null,
      expectedHash: null,
    });
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      conflict: false,
      hasUnsaved: false,
    });
    documents.updateContent(CHAPTER_A, "本地第三次");
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.saved.at(-1)?.expectedMtimeMs).toBe(9001);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("saved");
    await kernel.dispose();
  });

  it("does not overwrite edits made while the file is loading from disk", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地修改");
    store.files[CHAPTER_A] = {
      content: "磁盘修改",
      encoding: "UTF-8",
      newline: "lf",
      mtimeMs: 2000,
    };

    let release!: () => void;
    const open = store.open.bind(store);
    store.open = async (relPath) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return open(relPath);
    };
    const loading = documents.reload(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "加载期间又改");
    release();

    await expect(loading).rejects.toThrow(/加载期间/);
    expect(documents.getText(CHAPTER_A)).toBe("加载期间又改");
    await vi.advanceTimersByTimeAsync(150);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      hasUnsaved: true,
      saveState: "dirty",
    });
    await kernel.dispose();
  });

  it("keeps the tab open and asks before discarding edits that cannot be saved", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" }, [CHAPTER_B]: { content: "B" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    await documents.open(CHAPTER_B);
    const events: string[] = [];
    documents.events.on("close", (id) => events.push(`close:${id}`));
    documents.events.on("activate", (id) => events.push(`activate:${id}`));

    documents.updateContent(CHAPTER_B, "B 改");
    store.files[CHAPTER_B] = { content: "外部", encoding: "UTF-8", newline: "lf", mtimeMs: 5000 };
    await vi.advanceTimersByTimeAsync(2000);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).saveState).toBe("error");

    await documents.close(CHAPTER_B);
    expect(documents.snapshot().tabs).toHaveLength(2);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("discard");

    documents.cancelPending(CHAPTER_B);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBeNull();
    expect(documents.getText(CHAPTER_B)).toBe("B 改");

    await documents.close(CHAPTER_B);
    documents.discardAndClose(CHAPTER_B);
    expect(documents.snapshot().tabs.map((tab) => tab.id)).toEqual([CHAPTER_A]);
    expect(events).toEqual([`close:${CHAPTER_B}`, `activate:${CHAPTER_A}`]);
    // The local edits are gone; the file on disk is untouched.
    expect(documents.getText(CHAPTER_B)).toBe("");
    expect(store.saved.filter((input) => input.relPath === CHAPTER_B)).toHaveLength(1);
    await kernel.dispose();
  });

  it("activates the neighbouring tab when the active one closes cleanly", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_A]: { content: "A" },
      [CHAPTER_B]: { content: "B" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    await documents.open(CHAPTER_B);
    await documents.close(CHAPTER_B);
    expect(documents.getActiveId()).toBe(CHAPTER_A);
    expect(documents.snapshot().tabs).toHaveLength(1);
    await documents.close(CHAPTER_A);
    expect(documents.getActiveId()).toBeNull();
    await kernel.dispose();
  });

  it("refuses to switch vaults while an edit cannot be written", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "A 改");

    const first = await documents.flushAll();
    expect(first).toEqual({ ok: true });
    expect(store.saved).toHaveLength(1);

    store.conflictNext = true;
    documents.updateContent(CHAPTER_A, "A 再改");
    expect(await documents.flushAll()).toMatchObject({ ok: false });
    expect(store.saved).toHaveLength(2);
    const refused = await documents.flushAll();
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.reason).toContain("保存失败");
      expect(refused.reason).toContain("切换书库");
    }

    expect(() => documents.attachVault("/other", store)).toThrow(/close all documents/);
    documents.detachVault();
    expect(documents.getVaultPath()).toBeNull();
    expect(documents.snapshot().tabs).toHaveLength(0);
    await kernel.dispose();
  });

  it("flushes before exiting and refuses while a decision or failed save remains", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_A]: { content: "A" },
      [CHAPTER_B]: { content: "B", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);

    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "A 改");
    expect(await documents.flushAll("exit")).toEqual({ ok: true });
    expect(store.saved.at(-1)).toMatchObject({ relPath: CHAPTER_A, content: "A 改" });

    await documents.open(CHAPTER_B);
    documents.updateContent(CHAPTER_B, "B 改");
    const needsDecision = await documents.flushAll("exit");
    expect(needsDecision.ok).toBe(false);
    if (!needsDecision.ok) {
      expect(needsDecision.reason).toContain("确认");
      expect(needsDecision.reason).toContain("退出");
    }
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");
    expect(await documents.acceptNormalization(CHAPTER_B)).toBe(true);

    store.conflictNext = true;
    documents.updateContent(CHAPTER_B, "B 再改");
    const failed = await documents.flushAll("exit");
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.reason).toContain("未能写入");
      expect(failed.reason).toContain("外部修改");
      expect(failed.reason).toContain("退出");
    }
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).saveState).toBe("error");

    const savesBefore = store.saved.length;
    const stillFailed = await documents.flushAll("exit");
    expect(stillFailed.ok).toBe(false);
    if (!stillFailed.ok) {
      expect(stillFailed.reason).toContain("保存失败");
      expect(stillFailed.reason).toContain("退出");
    }
    expect(store.saved).toHaveLength(savesBefore);
    await kernel.dispose();
  });

  it("re-checks earlier tabs when their text changes while a later tab saves", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" }, [CHAPTER_B]: { content: "B" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    await documents.open(CHAPTER_B);
    documents.updateContent(CHAPTER_B, "B 改");

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = store.save.bind(store);
    store.save = async (input) => {
      if (input.relPath === CHAPTER_B) {
        await held;
      }
      return save(input);
    };

    const flushing = documents.flushAll("exit");
    // B's save is in progress; A was already checked clean before this edit.
    documents.updateContent(CHAPTER_A, "A 改");
    release();

    expect(await flushing).toEqual({ ok: true });
    expect(store.saved.map((input) => [input.relPath, input.content])).toEqual([
      [CHAPTER_B, "B 改"],
      [CHAPTER_A, "A 改"],
    ]);
    expect(documents.getText(CHAPTER_A)).toBe("A 改");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
    });
    await kernel.dispose();
  });

  it("writes text changed during its own save before reporting success", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "A1");

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = store.save.bind(store);
    store.save = async (input) => {
      if (input.content === "A1") {
        await held;
      }
      return save(input);
    };

    const flushing = documents.flushAll("exit");
    documents.updateContent(CHAPTER_A, "A2");
    release();

    expect(await flushing).toEqual({ ok: true });
    expect(store.saved.map((input) => input.content)).toEqual(["A1", "A2"]);
    expect(documents.getText(CHAPTER_A)).toBe("A2");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
    });
    await kernel.dispose();
  });

  it("does not start another write when joining an in-flight save that fails", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "A 改");

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes: string[] = [];
    store.save = async (input) => {
      writes.push(input.content);
      await held;
      throw { code: "conflict", message: "file changed on disk" };
    };

    const firstSave = documents.save(CHAPTER_A);
    const flushing = documents.flushAll("exit");
    release();

    expect(await firstSave).toBe(false);
    const result = await flushing;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("未能写入");
      expect(result.reason).toContain("外部修改");
      expect(result.reason).toContain("退出");
    }
    expect(writes).toEqual(["A 改"]);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("error");
    await kernel.dispose();
  });

  it("refuses a pending confirmation even when the text was reverted to saved", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_B]: { content: "B", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_B);

    documents.updateContent(CHAPTER_B, "B 改");
    expect(await documents.save(CHAPTER_B)).toBe(false);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");
    documents.updateContent(CHAPTER_B, "B");

    const refused = await documents.flushAll("exit");
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.reason).toContain("未完成的确认");
      expect(refused.reason).toContain("退出");
    }
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");
    expect(store.saved).toHaveLength(0);
    await kernel.dispose();
  });

  it("refuses to exit while a discard confirmation is open", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A, { title: "第1章 初入" });
    store.conflictNext = true;
    documents.updateContent(CHAPTER_A, "A 改");

    await documents.close(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).pending).toBe("discard");
    const savesBefore = store.saved.length;

    const refused = await documents.flushAll("exit");
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.reason).toContain("第1章 初入");
      expect(refused.reason).toContain("确认");
      expect(refused.reason).toContain("退出");
    }
    expect(store.saved).toHaveLength(savesBefore);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).pending).toBe("discard");
    await kernel.dispose();
  });

  it("restores a stored session and drops tabs whose path no longer exists", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_A]: { content: "A" },
      [CHAPTER_B]: { content: "B" },
    });
    const titles: Record<string, string> = {
      [CHAPTER_A]: "第1章 初入",
      [CHAPTER_B]: "第2章 夜雨",
    };
    documents.attachVault("/vault", store);
    await documents.restoreSession(
      { tabs: [CHAPTER_A, "示例书/正文/已删除.md", CHAPTER_B], activeId: CHAPTER_A },
      (id) => titles[id],
    );
    expect(documents.snapshot().tabs.map((tab) => [tab.id, tab.title])).toEqual([
      [CHAPTER_A, "第1章 初入"],
      [CHAPTER_B, "第2章 夜雨"],
    ]);
    expect(documents.getActiveId()).toBe(CHAPTER_A);
    expect(documents.session()).toEqual({ tabs: [CHAPTER_A, CHAPTER_B], activeId: CHAPTER_A });

    documents.detachVault();
    documents.attachVault("/vault", store);
    await documents.restoreSession({ tabs: [CHAPTER_A], activeId: null }, (id) => titles[id]);
    expect(documents.getActiveId()).toBe(CHAPTER_A);
    await kernel.dispose();
  });

  it("restores tabs in the background and leaves a tab opened meanwhile in front", async () => {
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_A]: { content: "A" },
      [CHAPTER_B]: { content: "B" },
      [CHAPTER_C]: { content: "C" },
    });
    const release = holdOpens(store);
    const titles: Record<string, string> = {
      [CHAPTER_A]: "第1章 初入",
      [CHAPTER_B]: "第2章 夜雨",
      [CHAPTER_C]: "第3章 输入法测试",
    };
    documents.attachVault("/vault", store);

    const restoring = documents.restoreSession(
      { tabs: [CHAPTER_A, CHAPTER_B], activeId: CHAPTER_A },
      (id) => titles[id],
    );
    // The user opens another chapter while the stored tabs are still loading.
    const clicked = documents.open(CHAPTER_C);
    release(CHAPTER_C);
    await clicked;
    release(CHAPTER_B);
    release(CHAPTER_A);
    await restoring;

    // The stored tabs open behind the chosen one, in their stored order.
    expect(documents.snapshot().tabs.map((tab) => tab.id)).toEqual([
      CHAPTER_A,
      CHAPTER_B,
      CHAPTER_C,
    ]);
    expect(documents.getActiveId()).toBe(CHAPTER_C);
    await kernel.dispose();
  });

  it("binds Mod listeners to the Mod so they vanish on unload", async () => {
    vi.useFakeTimers();
    const { kernel, documents, reports } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" } });
    documents.attachVault("/vault", store);
    const seen: string[] = [];
    await kernel.loadMod({
      name: "listener-mod",
      inject: ["documents"],
      apply(ctx) {
        ctx.documents.events.on("change", () => {
          seen.push("change");
          throw new Error("listener boom");
        });
      },
    });
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "A 改");
    await vi.advanceTimersByTimeAsync(150);
    expect(seen).toEqual(["change"]);
    expect(reports.at(-1)).toMatchObject({ modId: "listener-mod", event: "change" });

    await kernel.unloadMod("listener-mod");
    documents.updateContent(CHAPTER_A, "A 再改");
    await vi.advanceTimersByTimeAsync(150);
    expect(seen).toEqual(["change"]);
    await kernel.dispose();
  });

  it("announces every closed tab and the end of the active one when the vault is detached", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "A" }, [CHAPTER_B]: { content: "B" } });
    documents.attachVault("/vault-a", store);
    const events: string[] = [];
    const vaultAtPublish: Array<string | null> = [];
    documents.events.on("open", (id) => events.push(`open:${id}`));
    documents.events.on("activate", (id) => events.push(`activate:${id}`));
    documents.events.on("close", (id) => events.push(`close:${id}`));
    documents.subscribe(() => vaultAtPublish.push(documents.getVaultPath()));
    await documents.open(CHAPTER_A);
    await documents.open(CHAPTER_B);

    documents.detachVault();

    // Editors and Mods keep state per tab: each must hear that its tab is
    // gone, or a document opened later under the same path would reuse it.
    expect(events.slice(-3)).toEqual([`close:${CHAPTER_A}`, `close:${CHAPTER_B}`, "activate:null"]);
    // The empty snapshot belongs to no vault, so a shell does not file it
    // under the vault just left.
    expect(vaultAtPublish.at(-1)).toBeNull();
    expect(documents.getVaultPath()).toBeNull();
    await kernel.dispose();
  });

  it("opens the same path from another vault as a new document", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const storeA = createStore({ [CHAPTER_A]: { content: "甲书库" } });
    const storeB = createStore({ [CHAPTER_A]: { content: "乙书库" } });
    documents.attachVault("/vault-a", storeA);
    await documents.open(CHAPTER_A);
    documents.detachVault();
    documents.attachVault("/vault-b", storeB);

    const opened: string[] = [];
    documents.events.on("open", (id) => opened.push(`${id}=${documents.getText(id)}`));
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "乙书库！");
    expect(await documents.flushAll()).toEqual({ ok: true });

    expect(opened).toEqual([`${CHAPTER_A}=乙书库`]);
    // Only the new vault's file is written, with its own text.
    expect(storeB.saved).toEqual([
      { relPath: CHAPTER_A, content: "乙书库！", expectedMtimeMs: 1000, expectedHash: "hash" },
    ]);
    expect(storeA.saved).toEqual([]);
    await kernel.dispose();
  });

  it("publishes an empty snapshot that belongs to no vault when the kernel is disposed", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    documents.attachVault("/vault", createStore({ [CHAPTER_A]: { content: "A" } }));
    await documents.open(CHAPTER_A);
    const vaultAtPublish: Array<string | null> = [];
    documents.subscribe(() => vaultAtPublish.push(documents.getVaultPath()));

    await kernel.dispose();

    // Shells key sessions by this path: the last snapshot must not clear one.
    expect(vaultAtPublish.at(-1)).toBeNull();
  });
});
