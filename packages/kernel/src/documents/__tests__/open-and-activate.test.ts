import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, CHAPTER_B, CHAPTER_C } from "./fixtures/documents";
import { createStore, setup, holdOpens } from "./fixtures/chapter-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService open and activate", () => {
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
});
