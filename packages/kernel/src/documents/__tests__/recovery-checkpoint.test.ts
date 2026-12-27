import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type DocumentStore,
  type SaveDocumentInput,
  type CheckpointRecoveryStore,
} from "../../index";
import { CHAPTER_A, statusOf } from "./fixtures/documents";
import { createStore, setup, flushMicrotasks, hashOf, recoveryOf } from "./fixtures/recovery-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService recovery checkpoint", () => {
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
});
