import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, CHAPTER_B, gate, statusOf } from "./fixtures/documents";
import { createStore, setup } from "./fixtures/chapter-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService save and close", () => {
  it.each(["unknown", "write-uncertain", "unconfirmed"])(
    "never replays a local save after losing its receipt (%s), even if the user undid the edit",
    async (code) => {
      vi.useFakeTimers();
      const { kernel, documents } = setup();
      const store = createStore({ [CHAPTER_A]: { content: "原文" } });
      documents.attachVault("/vault", store);
      await documents.open(CHAPTER_A);
      const send = store.save.bind(store);
      const committed = gate();
      const reply = gate();
      store.save = async (input) => {
        await send(input);
        committed.release();
        await reply.wait;
        throw { code, message: "回执丢失" };
      };
      documents.updateContent(CHAPTER_A, "已发布");
      const saving = documents.save(CHAPTER_A);
      await committed.wait;
      documents.updateContent(CHAPTER_A, "原文");
      reply.release();
      expect(await saving).toBe(false);
      expect(documents.snapshot().tabs[0]).toMatchObject({
        saveState: "error",
        hasUnsaved: true,
        conflict: true,
        unconfirmed: true,
      });
      expect(store.files[CHAPTER_A]?.content).toBe("已发布");
      // Neither an equivalent foreground read nor a deletion notice confirms that write.
      documents.updateContent(CHAPTER_A, "已发布");
      for (const kind of ["modified", "deleted", "modified"] as const) {
        await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind }]);
        expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(true);
      }
      documents.updateContent(CHAPTER_A, "继续编辑");
      await vi.advanceTimersByTimeAsync(6000);
      expect(await documents.retry(CHAPTER_A)).toBe(false);
      expect(await documents.save(CHAPTER_A)).toBe(false);
      expect((await documents.flushAll("switch-vault")).ok).toBe(false);
      const refused = await documents.flushAll("exit");
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.reason).toContain("待核对");
      expect(store.saved).toHaveLength(1);
      expect(documents.getText(CHAPTER_A)).toBe("继续编辑");
      await documents.reload(CHAPTER_A);
      expect(documents.getText(CHAPTER_A)).toBe("已发布");
      expect(documents.snapshot().tabs[0]).toMatchObject({
        saveState: "saved",
        conflict: false,
        unconfirmed: false,
      });
      expect(store.saved).toHaveLength(1);
      await kernel.dispose();
    },
  );

  it("requires a fresh decision if loading the disk started before the missing reply", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    const started = gate();
    const reply = gate();
    store.save = async () => {
      started.release();
      await reply.wait;
      throw { code: "unconfirmed", message: "未知" };
    };
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "待保留");
    const save = documents.save(CHAPTER_A);
    await started.wait;
    const loading = documents.reload(CHAPTER_A);
    reply.release();
    expect(await save).toBe(false);
    await expect(loading).rejects.toThrow(/核对/);
    expect(documents.getText(CHAPTER_A)).toBe("待保留");
    expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(true);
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

  it("does not let an old close or joined save act on a replacement tab", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "旧书库" } });
    documents.attachVault("/old", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "旧稿");
    const held = gate();
    const save = store.save.bind(store);
    store.save = async (input) => {
      await held.wait;
      return save(input);
    };
    const writing = documents.save(CHAPTER_A);
    const closing = documents.close(CHAPTER_A);
    expect(documents.detachIfSettled()).toBe(false);
    const next = createStore({ [CHAPTER_A]: { content: "新书库" } });
    let opening: Promise<void> | undefined;
    documents.events.on("save", () => {
      if (!documents.detachIfSettled()) return;
      documents.attachVault("/new", next);
      opening = documents
        .open(CHAPTER_A)
        .then(() => documents.updateContent(CHAPTER_A, "未提交的新稿"));
    });
    held.release();
    await closing;
    await opening;
    expect(store.files[CHAPTER_A]?.content).toBe("旧稿");
    expect(await writing).toBe(false);
    expect(next.saved).toHaveLength(0);
    expect(documents.getText(CHAPTER_A)).toBe("未提交的新稿");
    await kernel.dispose();
  });

  it("does not stay failed when the text was undone to the disk baseline during the write", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    const results: string[] = [];
    documents.events.on("save", (_id, result) => results.push(result));
    documents.updateContent(CHAPTER_A, "修改");
    const started = gate();
    const finish = gate();
    store.save = async (input) => {
      store.saved.push(input);
      started.release();
      await finish.wait;
      throw { code: "io", message: "disk full" };
    };
    const writing = documents.save(CHAPTER_A);
    await started.wait;
    documents.updateContent(CHAPTER_A, "原文");
    finish.release();
    expect(await writing).toBe(false);

    // Nothing is left to write, so nothing has failed: no retry, no prompt, no refusal.
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
      saveError: null,
    });
    expect(results).toEqual([]);
    expect(await documents.retry(CHAPTER_A)).toBe(true);
    expect(await documents.flushAll("exit")).toEqual({ ok: true });
    await documents.close(CHAPTER_A);
    expect(documents.session().tabs).toEqual([]);
    await kernel.dispose();
  });

  it("leaves the tab open when its text keeps changing while it is being closed", async () => {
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

    await documents.close(CHAPTER_A);

    // Bounded like a flush: the text is kept and autosave carries on.
    expect(store.saved).toHaveLength(4);
    expect(documents.session().tabs).toEqual([CHAPTER_A]);
    expect(documents.getText(CHAPTER_A)).toBe("稿4");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "dirty",
      hasUnsaved: true,
      pending: null,
    });
    store.save = save;
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.files[CHAPTER_A]?.content).toBe("稿4");
    await kernel.dispose();
  });

  it("joins a write in flight instead of overwriting on its behalf", async () => {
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
    const writing = documents.save(CHAPTER_A);
    await started.wait;

    // The overwrite request arrives while the checked write is still out.
    const overwriting = documents.save(CHAPTER_A, { overwrite: true });
    finish.release();

    expect(await Promise.all([writing, overwriting])).toEqual([true, true]);
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]).toMatchObject({ expectedMtimeMs: 1000, expectedHash: "hash" });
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
});
