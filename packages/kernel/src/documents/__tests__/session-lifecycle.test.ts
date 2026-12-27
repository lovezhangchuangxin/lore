import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, CHAPTER_B, CHAPTER_C } from "./fixtures/documents";
import { createStore, setup, holdOpens } from "./fixtures/chapter-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService session lifecycle", () => {
  it("does not activate a restored tab after its vault session was detached", async () => {
    const { kernel, documents } = setup();
    const oldStore = createStore({ [CHAPTER_A]: { content: "旧书库" } });
    const release = holdOpens(oldStore);
    documents.attachVault("/old", oldStore);
    const restoring = documents.restoreSession(
      { tabs: [CHAPTER_A], activeId: CHAPTER_A },
      () => "旧章节",
    );
    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/new", createStore({ [CHAPTER_A]: { content: "新书库" } }));
    await documents.open(CHAPTER_A);
    release(CHAPTER_A);
    await restoring;
    expect(documents.getText(CHAPTER_A)).toBe("新书库");
    expect(documents.getActiveId()).toBe(CHAPTER_A);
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

    expect(documents.detachIfSettled()).toBe(true);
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

    expect(documents.detachIfSettled()).toBe(true);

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
    expect(documents.detachIfSettled()).toBe(true);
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
