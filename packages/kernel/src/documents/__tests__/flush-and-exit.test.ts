import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, CHAPTER_B, gate, statusOf } from "./fixtures/documents";
import { createStore, setup } from "./fixtures/chapter-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService flush and exit", () => {
  it.each(["exit", "switch-vault"] as const)(
    "bounds %s even if the same tab changes on every write",
    async (purpose) => {
      vi.useFakeTimers();
      const { kernel, documents } = setup();
      const store = createStore({ [CHAPTER_A]: { content: "原文" } });
      documents.attachVault("/vault", store);
      await documents.open(CHAPTER_A);
      documents.updateContent(CHAPTER_A, "稿0");
      const save = store.save.bind(store);
      store.save = async (input) => {
        const result = await save(input);
        // A finite safety stop keeps a regression from hanging the runner.
        if (store.saved.length < 12) documents.updateContent(CHAPTER_A, `稿${store.saved.length}`);
        return result;
      };
      const result = await documents.flushAll(purpose);
      expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("仍在变化") });
      expect(store.saved).toHaveLength(4);
      expect(documents.getText(CHAPTER_A)).toBe("稿4");
      expect(documents.snapshot().tabs[0]).toMatchObject({ saveState: "dirty", hasUnsaved: true });
      store.save = save;
      await vi.advanceTimersByTimeAsync(2000);
      expect(store.files[CHAPTER_A]?.content).toBe("稿4");
      await kernel.dispose();
    },
  );

  it("stops flushing once the vault has changed underneath it", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "A 改");
    const started = gate();
    const finish = gate();
    const save = store.save.bind(store);
    store.save = async (input) => {
      started.release();
      await finish.wait;
      return save(input);
    };
    const flushing = documents.flushAll("exit");
    await started.wait;
    expect(documents.detachIfSettled()).toBe(false);
    documents.events.on("save", () => documents.detachIfSettled());
    finish.release();

    // The vault on screen is no longer the one that was being flushed.
    expect(await flushing).toMatchObject({
      ok: false,
      reason: expect.stringContaining("书库已变更"),
    });
    expect(store.saved).toHaveLength(1);
    await kernel.dispose();
  });

  it("refuses to detach a writing vault before opening the same path again", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "旧稿");
    const started = gate();
    const finish = gate();
    const save = store.save.bind(store);
    store.save = async (input) => {
      started.release();
      await finish.wait;
      return save(input);
    };
    const writing = documents.save(CHAPTER_A);
    await started.wait;
    expect(documents.detachIfSettled()).toBe(false);
    expect(() => documents.attachVault("/vault", store)).toThrow(/detach/);
    const read = vi.fn(store.open.bind(store));
    store.open = read;
    await documents.open(CHAPTER_A);
    expect(read).not.toHaveBeenCalled();

    finish.release();
    expect(await writing).toBe(true);
    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(read).toHaveBeenCalledTimes(1);
    expect(documents.getText(CHAPTER_A)).toBe("旧稿");
    await kernel.dispose();
  });

  it("rejects a deletion of a writing tab and allows a new vault after its save", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/old", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "旧稿");
    const finish = gate();
    const save = store.save;
    store.save = async (input) => {
      await finish.wait;
      return save(input);
    };
    const writing = documents.save(CHAPTER_A);
    await Promise.resolve();
    const closing = documents.close(CHAPTER_A);
    const remove = vi.fn(async () => undefined);
    const deleting = documents.withClosedPaths((id) => id === CHAPTER_A, remove, "删除");
    await expect(deleting).rejects.toThrow("仍有标签打开或正在读取");
    expect(documents.detachIfSettled()).toBe(false);
    expect(documents.getText(CHAPTER_A)).toBe("旧稿");
    finish.release();
    await Promise.all([writing, closing]);
    expect(store.files[CHAPTER_A]?.content).toBe("旧稿");
    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/new", createStore({ [CHAPTER_A]: { content: "新书库" } }));
    await documents.open(CHAPTER_A);
    expect(remove).not.toHaveBeenCalled();
    expect(documents.getText(CHAPTER_A)).toBe("新书库");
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

    expect(() => documents.attachVault("/other", store)).toThrow(/detach/);
    expect(documents.detachIfSettled()).toBe(false);
    expect(documents.getText(CHAPTER_A)).toBe("A 再改");
    expect(await documents.retry(CHAPTER_A)).toBe(true);
    expect(documents.detachIfSettled()).toBe(true);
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
});
