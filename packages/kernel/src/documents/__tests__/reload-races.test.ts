import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, gate, statusOf } from "./fixtures/documents";
import { createStore, setup } from "./fixtures/chapter-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService reload races", () => {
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

  it.each(["reload", "not-found"])(
    "ignores a stale %s after a successful overwrite",
    async (operation) => {
      const { kernel, documents } = setup();
      const store = createStore({ [CHAPTER_A]: { content: "原文" } });
      documents.attachVault("/vault", store);
      await documents.open(CHAPTER_A);
      documents.updateContent(CHAPTER_A, "保留此稿");
      store.conflictNext = true;
      expect(await documents.save(CHAPTER_A)).toBe(false);

      const started = gate();
      const finish = gate();
      const read = store.open.bind(store);
      store.open = async (id) => {
        const previous = await read(id);
        started.release();
        await finish.wait;
        if (operation === "not-found") throw { code: "not-found" };
        return previous;
      };
      const reload = vi.fn();
      documents.events.on("reload", reload);
      const loading =
        operation === "reload"
          ? documents.reload(CHAPTER_A)
          : documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
      await started.wait;
      expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(true);
      finish.release();
      await loading;
      expect(documents.getText(CHAPTER_A)).toBe("保留此稿");
      expect(reload).not.toHaveBeenCalled();
      expect(documents.snapshot().tabs[0]).toMatchObject({
        saveState: "saved",
        hasUnsaved: false,
        conflict: false,
      });
      documents.updateContent(CHAPTER_A, "下一稿");
      expect(await documents.save(CHAPTER_A)).toBe(true);
      expect(store.saved.at(-1)).toMatchObject({
        expectedMtimeMs: 1001,
        expectedHash: "hash-1001",
      });
      await kernel.dispose();
    },
  );

  it("reports a manual load that a newer external read cancelled on a conflicted tab", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地修改");
    store.files[CHAPTER_A] = {
      content: "外部修改",
      encoding: "UTF-8",
      newline: "lf",
      mtimeMs: 2000,
    };
    expect(await documents.save(CHAPTER_A)).toBe(false);
    expect(documents.snapshot().tabs[0]?.conflict).toBe(true);

    // "Load from disk" is still reading when the watcher reports the same file.
    const started = gate();
    const finish = gate();
    const read = store.open.bind(store);
    let hold = true;
    store.open = async (id) => {
      if (!hold) return read(id);
      hold = false;
      const previous = await read(id);
      started.release();
      await finish.wait;
      return previous;
    };
    const loading = documents.reload(CHAPTER_A);
    const outcome = loading.then(
      () => "resolved",
      (error: Error) => error.message,
    );
    await started.wait;
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    finish.release();

    // The newer read kept the conflict, so the click achieved nothing: say so
    // instead of resolving as if the file had been loaded.
    expect(await outcome).toContain("已取消加载磁盘版本");
    expect(documents.getText(CHAPTER_A)).toBe("本地修改");
    expect(documents.snapshot().tabs[0]?.conflict).toBe(true);
    await kernel.dispose();
  });

  it.each(["external read", "save"])(
    "stays quiet when a newer %s gave the document something newer than a manual load",
    async (newer) => {
      const { kernel, documents } = setup();
      const store = createStore({ [CHAPTER_A]: { content: "原文" } });
      documents.attachVault("/vault", store);
      await documents.open(CHAPTER_A);
      if (newer === "save") documents.updateContent(CHAPTER_A, "之后的保存");

      const started = gate();
      const finish = gate();
      const read = store.open.bind(store);
      let hold = true;
      store.open = async (id) => {
        if (!hold) return read(id);
        hold = false;
        const previous = await read(id);
        started.release();
        await finish.wait;
        return previous;
      };
      const reloads: string[] = [];
      documents.events.on("reload", (id) => reloads.push(id));
      const loading = documents.reload(CHAPTER_A);
      await started.wait;
      if (newer === "save") {
        expect(await documents.save(CHAPTER_A)).toBe(true);
      } else {
        store.files[CHAPTER_A] = {
          content: "外部修改",
          encoding: "UTF-8",
          newline: "lf",
          mtimeMs: 2000,
        };
        await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
      }
      finish.release();

      // The latest intent already stands: no late read, no error to act on.
      await expect(loading).resolves.toBeUndefined();
      expect(documents.getText(CHAPTER_A)).toBe(newer === "save" ? "之后的保存" : "外部修改");
      expect(documents.snapshot().tabs[0]).toMatchObject({
        saveState: "saved",
        hasUnsaved: false,
        conflict: false,
      });
      expect(reloads).toEqual(newer === "save" ? [] : [CHAPTER_A]);

      // The next save continues from the baseline that newer operation left.
      documents.updateContent(CHAPTER_A, "再改");
      expect(await documents.save(CHAPTER_A)).toBe(true);
      expect(store.saved.at(-1)?.expectedMtimeMs).toBe(newer === "save" ? 1001 : 2000);
      await kernel.dispose();
    },
  );

  it("joins a second load request while one is still reading", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地修改");
    const started = gate();
    const finish = gate();
    const read = vi.fn(store.open.bind(store));
    let first = true;
    store.open = async (id) => {
      if (first) {
        first = false;
        started.release();
        await finish.wait;
      }
      return read(id);
    };
    const reloads: string[] = [];
    documents.events.on("reload", (id) => reloads.push(id));

    // A double click on "Load from disk" must not cancel itself.
    const firstClick = documents.reload(CHAPTER_A);
    await started.wait;
    const secondClick = documents.reload(CHAPTER_A);
    finish.release();

    await expect(Promise.all([firstClick, secondClick])).resolves.toEqual([undefined, undefined]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(documents.getText(CHAPTER_A)).toBe("原文");
    expect(reloads).toEqual([CHAPTER_A]);
    await kernel.dispose();
  });

  it("stays quiet when an external read that will adopt the disk supersedes a manual load", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    const read = store.open.bind(store);
    const releases: Array<() => void> = [];
    let atGate = 0;
    let bothReading!: () => void;
    const readsStarted = new Promise<void>((resolve) => {
      bothReading = resolve;
    });
    store.open = async (id) => {
      const previous = await read(id);
      atGate += 1;
      if (atGate === 2) bothReading();
      await new Promise<void>((resolve) => releases.push(resolve));
      return previous;
    };
    store.files[CHAPTER_A] = {
      content: "外部修改",
      encoding: "UTF-8",
      newline: "lf",
      mtimeMs: 2000,
    };
    const loading = documents.reload(CHAPTER_A);
    const outcome = loading.then(
      () => "resolved",
      (error: Error) => error.message,
    );
    const refreshing = documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    await readsStarted;

    // The manual read comes back first; the watcher's read is still out.
    releases[0]?.();
    expect(await outcome).toBe("resolved");
    expect(documents.getText(CHAPTER_A)).toBe("原文");
    releases[1]?.();
    await refreshing;
    expect(documents.getText(CHAPTER_A)).toBe("外部修改");
    expect(documents.snapshot().tabs[0]).toMatchObject({ saveState: "saved", conflict: false });
    await kernel.dispose();
  });

  it("a newer deletion supersedes an earlier read even when disk metadata has not advanced", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    const finish = gate();
    const started = gate();
    const read = store.open.bind(store);
    store.open = async (id) => {
      const previous = await read(id);
      started.release();
      await finish.wait;
      return { ...previous, content: "短暂存在的文件", mtimeMs: 2000 };
    };
    const loading = documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    await started.wait;
    delete store.files[CHAPTER_A];
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "deleted" }]);
    finish.release();
    await loading;
    expect(documents.snapshot().tabs[0]?.saveError).toContain("删除");
    expect(documents.getText(CHAPTER_A)).toBe("原文");
    await kernel.dispose();
  });

  it("stays quiet when a manual load fails after a save superseded it", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "之后的保存");
    const started = gate();
    const finish = gate();
    store.open = async () => {
      started.release();
      await finish.wait;
      throw { code: "not-found", message: "gone" };
    };
    const loading = documents.reload(CHAPTER_A);
    await started.wait;
    expect(await documents.save(CHAPTER_A)).toBe(true);
    finish.release();

    await expect(loading).resolves.toBeUndefined();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      conflict: false,
    });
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
});
