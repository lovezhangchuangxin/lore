import { afterEach, describe, expect, it, vi } from "vitest";

import type { DocumentVersion } from "../index";
import { createStore, setup, flushMicrotasks, hashOf, recoveryOf } from "./fixtures/recovery-store";

const id = "笔记.md";
const original = { mtimeMs: 1000, hash: hashOf("原文"), fileKey: "first" };

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

function keyedStore(withDraft = false) {
  const store = createStore({ [id]: { content: "原文" } }, withDraft ? { [id]: recoveryOf() } : {});
  if (withDraft) store.baselines.set(id, original);
  let key = original.fileKey;
  const open = store.open;
  const save = store.save;
  store.open = async (rel) => ({ ...(await open(rel)), kind: "document", fileKey: key });
  store.save = async (input) => {
    const version = await save(input);
    key += "-next";
    return { ...version, fileKey: key };
  };
  return {
    store,
    replace: (next: string) => {
      key = next;
    },
  };
}

afterEach(() => vi.useRealTimers());

describe("recovery ownership follows the accepted version", () => {
  it.each([
    { changed: "mtime", baseline: { ...original, mtimeMs: 1001 } },
    { changed: "raw hash", baseline: { ...original, hash: "other" } },
    { changed: "file key", baseline: { ...original, fileKey: "other" } },
    { changed: "missing key", baseline: { ...original, fileKey: undefined } },
  ])("keeps a draft with a different $changed out of direct recovery", async ({ baseline }) => {
    const { kernel, documents } = setup();
    const { store } = keyedStore(true);
    store.baselines.set(id, baseline);
    documents.attachVault("/vault", store);
    await documents.open(id);
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("书库恢复");
    documents.restoreRecovery(id);
    documents.discardRecovery(id);
    await documents.close(id);
    expect(store.files[id]?.content).toBe("原文");
    expect(store.logs[id]).toEqual(recoveryOf());
    expect(store.cleared).toEqual([]);
    expect(store.saved).toEqual([]);
    await kernel.dispose();
  });

  it("withdraws a stale prompt even when a replacement has the same bytes and timestamp", async () => {
    const { kernel, documents } = setup();
    const { store, replace } = keyedStore(true);
    documents.attachVault("/vault", store);
    await documents.open(id);
    expect(documents.snapshot().tabs[0]?.recovery).toEqual(recoveryOf());
    replace("replacement");
    await documents.applyExternalChanges([{ relPath: id, kind: "modified" }]);
    expect(documents.getDiskVersion(id)).toEqual({ ...original, fileKey: "replacement" });
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("书库恢复");
    documents.discardRecovery(id);
    documents.restoreRecovery(id);
    await flushMicrotasks();
    expect(documents.getText(id)).toBe("原文");
    expect(store.cleared).toEqual([]);
    expect(store.logs[id]).toEqual(recoveryOf());
    await kernel.dispose();
  });

  it.each(["本地输入", "同名新文件"])(
    "keeps a dirty local tab bound to the original key on external replacement (%s)",
    async (content) => {
      vi.useFakeTimers();
      const { kernel, documents } = setup();
      const { store, replace } = keyedStore();
      documents.attachVault("/vault", store);
      await documents.open(id);
      documents.updateContent(id, "本地输入");
      replace("replacement");
      store.files[id]!.content = content;
      await documents.applyExternalChanges([{ relPath: id, kind: "modified" }]);
      await vi.advanceTimersByTimeAsync(1);
      expect(documents.snapshot().tabs[0]?.saveError).toContain("文件身份已变化");
      expect(documents.getDiskVersion(id)).toEqual(original);
      expect(await documents.retry(id)).toBe(false);
      expect(store.saved).toHaveLength(0);
      expect(store.logs[id]?.content).toBe("本地输入");
      documents.updateContent(id, "加载前最后输入");
      await documents.reload(id);
      await vi.advanceTimersByTimeAsync(1);
      expect(documents.getText(id)).toBe(content);
      expect(documents.snapshot().tabs[0]?.recoveryError).toContain("另存");
      expect(store.logs[id]?.content).toBe("加载前最后输入");
      expect([...store.baselines.values()]).toEqual([original]);
      documents.updateContent(id, "新文件的编辑");
      await vi.advanceTimersByTimeAsync(2400);
      expect(store.files[id]!.content).toBe("新文件的编辑");
      expect(store.logs[id]?.content).toBe("加载前最后输入");
      expect([...store.baselines.values()]).toEqual([original]);
      await kernel.dispose();
    },
  );

  it("keeps ordinary retries disabled after a rejected overwrite of another local object", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store, replace } = keyedStore();
    const refused = vi.fn(async () => {
      throw { code: "conflict", message: "另一个对象" };
    });
    store.save = refused;
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "原对象的修改");
    replace("replacement");
    await documents.applyExternalChanges([{ relPath: id, kind: "modified" }]);
    expect(await documents.save(id, { overwrite: true })).toBe(false);
    expect(await documents.retry(id)).toBe(false);
    expect(refused).toHaveBeenCalledTimes(1);
    expect(documents.getDiskVersion(id)).toEqual(original);
    expect(documents.snapshot().tabs[0]?.saveError).toContain("文件身份已变化");
    expect(documents.snapshot().tabs[0]?.saveError).toContain("覆盖失败：另一个对象");
    expect(documents.snapshot().tabs[0]).toMatchObject({
      conflict: true,
      hasUnsaved: true,
      saveState: "error",
    });
    await kernel.dispose();
  });

  it("binds queued drafts and the next save to the key in each accepted receipt", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    const first = gate();
    const versions: DocumentVersion[] = [];
    const write = store.recovery.write;
    store.recovery.write = async (path, content, baseline) => {
      versions.push(baseline);
      if (content === "第一版") await first.wait;
      return write(path, content, baseline);
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "第一版");
    await vi.advanceTimersByTimeAsync(400);
    documents.updateContent(id, "排队稿");
    await vi.advanceTimersByTimeAsync(400);
    expect(await documents.save(id)).toBe(true);
    expect(store.saved[0]?.fileKey).toBe(original.fileKey);
    expect(store.saved[0]).not.toHaveProperty("baseline");
    const after = { hash: hashOf("排队稿"), mtimeMs: 1001, fileKey: "first-next" };
    expect(documents.getDiskVersion(id)).toEqual(after);
    documents.updateContent(id, "下一稿");
    first.release();
    await vi.advanceTimersByTimeAsync(400);
    expect(versions).toEqual([original, original, after]);
    expect([...store.baselines.values()]).toEqual([after]);
    expect(await documents.save(id)).toBe(true);
    expect(store.saved[1]).toMatchObject({
      fileKey: "first-next",
      expectedHash: after.hash,
      expectedMtimeMs: 1001,
    });
    expect(documents.getDiskVersion(id)?.fileKey).toBe("first-next-next");
    const accepted = documents.getDiskVersion(id);
    delete store.files[id];
    await documents.applyExternalChanges([{ relPath: id, kind: "deleted" }]);
    expect(await documents.save(id, { overwrite: true })).toBe(true);
    expect(store.saved[2]).toMatchObject({
      expectedMtimeMs: null,
      expectedHash: null,
      fileKey: "first-next-next",
      baseline: accepted,
    });
    expect(documents.getDiskVersion(id)?.fileKey).toBe("first-next-next-next");
    await kernel.dispose();
  });

  it("never resumes a stale candidate after a delayed retry of a recovery read", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store } = keyedStore(true);
    const read = store.recovery.read;
    const wait = gate();
    let attempts = 0;
    store.recovery.read = async (path) => {
      if (++attempts === 1) throw new Error("暂时不可读");
      const snapshot = await read(path);
      await wait.wait;
      return snapshot;
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "第一稿");
    await vi.advanceTimersByTimeAsync(400);
    expect(attempts).toBe(2);
    expect(await documents.save(id)).toBe(true);
    wait.release();
    await vi.advanceTimersByTimeAsync(1);
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("书库恢复");
    expect(store.records.get(id)).toEqual(recoveryOf());
    expect([...store.records.keys()]).toEqual([id]);
    await kernel.dispose();
  });

  it("never clears a matching provider checkpoint on the strength of decoded text alone", async () => {
    const { kernel, documents } = setup();
    const prior = recoveryOf({ content: "原文" });
    const store = createStore({ [id]: { content: "原文" } }, { [id]: prior });
    let identity = "provider-document";
    documents.attachVault("/tree", {
      ...store,
      recovery: store.checkpoint,
      open: async (path) => ({ ...(await store.open(path)), providerIdentity: identity }),
    });
    await documents.open(id);
    expect(documents.snapshot().tabs[0]?.recovery).toEqual(prior);
    identity = "different-object";
    await documents.applyExternalChanges([{ relPath: id, kind: "modified" }]);
    documents.discardRecovery(id);
    await flushMicrotasks();
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("身份");
    expect(store.cleared).toEqual([]);
    expect(store.logs[id]).toEqual(prior);
    documents.updateContent(id, "新文档的输入");
    expect(await documents.save(id)).toBe(true);
    expect(store.archived).toEqual([prior]);
    await kernel.dispose();
  });
});

describe("uncertain commits", () => {
  it("releases both held and newer independent records after their commits are confirmed", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    const first = gate();
    const send = store.save;
    store.save = async (input) => {
      if (input.content === "发出稿") await first.wait;
      return send(input);
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "发出稿");
    await vi.advanceTimersByTimeAsync(400);
    const saving = documents.save(id);
    await flushMicrotasks();
    documents.updateContent(id, "继续输入");
    await vi.advanceTimersByTimeAsync(400);
    expect(store.records.size).toBe(2);
    first.release();
    expect(await saving).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.saved.map((item) => item.content)).toEqual(["发出稿", "继续输入"]);
    expect(store.records.size).toBe(0);
    expect(store.cleared).toEqual([id, id]);
    await kernel.dispose();
  });

  it("keeps the submitted receipt if a later edit lands before a lost reply and the disk fills up", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    const started = gate();
    const reply = gate();
    store.save = async () => {
      started.release();
      await reply.wait;
      throw { code: "unconfirmed", message: "回执丢失" };
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "发出稿");
    await vi.advanceTimersByTimeAsync(400);
    const saving = documents.save(id);
    await started.wait;
    documents.updateContent(id, "新输入");
    await vi.advanceTimersByTimeAsync(400);
    store.recovery.write = async () => {
      throw { code: "io", message: "磁盘已满" };
    };
    reply.release();
    expect(await saving).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(true);
    expect(store.records.get(id + "#1")?.content).toBe("发出稿");
    expect(store.records.get(id + "#2")?.content).toBe("新输入");
    await documents.reload(id);
    await flushMicrotasks();
    expect(store.records.get(id + "#1")?.content).toBe("发出稿");
    expect(store.records.get(id + "#2")?.content).toBe("新输入");
    expect(store.cleared).toEqual([]);
    await kernel.dispose();
  });

  it.each([0, 400])(
    "keeps the submitted snapshot and a later edit after a lost reply (debounce %d)",
    async (delay) => {
      vi.useFakeTimers();
      const { kernel, documents } = setup();
      const { store } = keyedStore();
      const send = store.save;
      const reply = gate();
      const committed = gate();
      store.save = async (input) => {
        await send(input);
        committed.release();
        await reply.wait;
        throw { code: "unconfirmed", message: "回执丢失" };
      };
      documents.attachVault("/vault", store);
      await documents.open(id);
      documents.updateContent(id, "发出稿");
      await vi.advanceTimersByTimeAsync(delay);
      const saving = documents.save(id);
      await committed.wait;
      documents.updateContent(id, "后续修改");
      await vi.advanceTimersByTimeAsync(delay);
      reply.release();
      expect(await saving).toBe(false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(store.files[id]?.content).toBe("发出稿");
      expect(store.saved).toHaveLength(1);
      expect([...store.records.values()].map((d) => d.content)).toEqual(["发出稿", "后续修改"]);
      expect([...store.baselines.values()]).toEqual([original, original]);
      expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(true);
      // The committed atomic replacement has another file key. Even explicit
      // overwrite is unavailable, so keep both versions for export on reload.
      await documents.reload(id);
      await vi.advanceTimersByTimeAsync(1);
      expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(false);
      expect(documents.getDiskVersion(id)?.fileKey).toBe("first-next");
      expect([...store.records.values()].map((d) => d.content)).toEqual(["发出稿", "后续修改"]);
      expect(documents.snapshot().tabs[0]?.recoveryError).toContain("另存");
      await kernel.dispose();
    },
  );

  it("keeps the editor live when the latest edit cannot be backed up before inspecting an unconfirmed replacement", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    const save = store.save;
    store.save = async (input) => {
      await save(input);
      throw { code: "unconfirmed", message: "回执丢失" };
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "发出稿");
    expect(await documents.save(id)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    documents.updateContent(id, "核对前即时输入");
    const write = store.recovery.write;
    store.recovery.write = async () => {
      throw { code: "io", message: "磁盘已满" };
    };
    await expect(documents.reload(id)).rejects.toThrow(/磁盘已满/);
    expect(documents.getText(id)).toBe("核对前即时输入");
    expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(true);
    expect(store.cleared).toEqual([]);
    store.recovery.write = write;
    await documents.reload(id);
    expect(documents.getText(id)).toBe("发出稿");
    expect([...store.records.values()].map((draft) => draft.content)).toEqual([
      "发出稿",
      "核对前即时输入",
    ]);
    expect(store.saved).toHaveLength(1);
    await kernel.dispose();
  });

  it("preserves the existing submitted record without a second write when a different object is inspected", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store, replace } = keyedStore();
    store.save = async () => {
      throw { code: "unconfirmed", message: "回执丢失" };
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "发出稿");
    expect(await documents.save(id)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    replace("external");
    store.recovery.write = async () => {
      throw { code: "io", message: "磁盘已满" };
    };
    await documents.reload(id);
    expect(documents.getText(id)).toBe("原文");
    expect([...store.records.values()].map((draft) => draft.content)).toEqual(["发出稿"]);
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("另存");
    await kernel.dispose();
  });

  it("does not publish a failed draft handoff after switching to a different vault", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    const save = store.save;
    store.save = async (input) => {
      await save(input);
      throw { code: "unconfirmed", message: "回执丢失" };
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "已发出");
    expect(await documents.save(id)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const wait = gate();
    const writing = gate();
    store.recovery.write = async () => {
      writing.release();
      await wait.wait;
      throw new Error("原书库磁盘已满");
    };
    documents.updateContent(id, "旧书库最后编辑");
    const reload = documents.reload(id);
    await writing.wait;
    expect(documents.detachIfSettled()).toBe(false);
    await documents.close(id);
    expect(documents.snapshot().tabs[0]?.pending).toBe("discard");
    documents.discardAndClose(id);
    expect(documents.detachIfSettled()).toBe(true);
    const other = createStore({ [id]: { content: "新书库" } });
    documents.attachVault("/other", other);
    await documents.open(id);
    wait.release();
    await expect(reload).resolves.toBeUndefined();
    expect(documents.getText(id)).toBe("新书库");
    expect(documents.snapshot().tabs[0]?.recoveryError).toBeNull();
    expect(other.written).toEqual([]);
    expect(other.cleared).toEqual([]);
    expect([...store.records.values()].map((record) => record.content)).toEqual(["已发出"]);
    await kernel.dispose();
  });

  it("waits for composition during recovery and refuses to displace the text it commits", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    const save = store.save;
    store.save = async (input) => {
      await save(input);
      throw { code: "unconfirmed", message: "回执丢失" };
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "发出稿");
    expect(await documents.save(id)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const wait = gate();
    const writing = gate();
    const composition = gate();
    let composing = false;
    const write = store.recovery.write;
    store.recovery.write = async (path, text, baseline) => {
      writing.release();
      await wait.wait;
      return write(path, text, baseline);
    };
    documents.updateContent(id, "核对前");
    const guard = {
      isComposing: () => composing,
      whenCompositionSettled: vi.fn(() => composition.wait),
    };
    const reload = documents.reload(id, guard);
    await writing.wait;
    composing = true;
    wait.release();
    await vi.advanceTimersByTimeAsync(1);
    expect(guard.whenCompositionSettled).toHaveBeenCalledTimes(1);
    documents.updateContent(id, "核对前输入法上屏");
    composing = false;
    composition.release();
    await expect(reload).rejects.toThrow(/正文又有修改/);
    expect(documents.getText(id)).toBe("核对前输入法上屏");
    expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(store.logs[id]?.content).toBe("核对前输入法上屏");
    expect(store.saved).toHaveLength(1);
    await kernel.dispose();
  });

  it("refuses to drop the object key when a malformed save reply omits it", async () => {
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    const save = store.save;
    store.save = async (input) => {
      const { mtimeMs, hash } = await save(input);
      return { mtimeMs, hash };
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "已写");
    expect(await documents.save(id)).toBe(false);
    expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(true);
    expect(documents.getDiskVersion(id)).toEqual(original);
    store.save = async () => {
      throw { code: "io", message: "暂时无法保存" };
    };
    expect(await documents.save(id, { overwrite: true })).toBe(false);
    expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(true);
    store.save = save;
    expect(await documents.retry(id)).toBe(false);
    expect(store.saved).toHaveLength(1);
    expect(await documents.save(id, { overwrite: true })).toBe(true);
    expect(store.saved).toHaveLength(2);
    expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(false);
    expect(documents.getDiskVersion(id)?.fileKey).toBe("first-next-next");
    await kernel.dispose();
  });

  it("reports missing cleanup independently and never replays that receipt", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    const clear = store.recovery.clear;
    const attempts: string[] = [];
    store.recovery.clear = async (path, token) => {
      attempts.push(token);
      if (attempts.length === 1) throw { code: "unconfirmed", message: "清理回执丢失" };
      await clear(path, token);
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "第一稿");
    await vi.advanceTimersByTimeAsync(2500);
    expect(documents.snapshot().tabs[0]).toMatchObject({ saveState: "saved", unconfirmed: false });
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("清理回执丢失");
    documents.updateContent(id, "第二稿");
    await vi.advanceTimersByTimeAsync(2500);
    expect(store.saved).toHaveLength(2);
    expect(attempts).toEqual([id + "#1", id + "#2"]);
    expect(store.records.get(id + "#1")?.content).toBe("第一稿");
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("清理回执丢失");
    await kernel.dispose();
  });
});

describe("accepted sources for path changes", () => {
  it("captures accepted versions and provider identities without rereading a replacement", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [id]: { content: "原文" } });
    let identity = "原对象";
    documents.attachVault("/tree", {
      ...store,
      recovery: store.checkpoint,
      open: async (path) => ({ ...(await store.open(path)), providerIdentity: identity }),
    });
    await expect(documents.prepareSources([id])).rejects.toThrow(/状态已变化/);
    await documents.open(id);
    const version = { hash: hashOf("原文"), mtimeMs: 1000 };
    const saved = await documents.prepareSources([id]);
    expect(saved).toEqual([{ relPath: id, version, providerIdentity: identity }]);
    identity = "新对象";
    expect(await documents.prepareSources([id])).toEqual(saved);
    await documents.reload(id);
    expect(await documents.prepareSources([id])).toEqual([
      { relPath: id, version, providerIdentity: identity },
    ]);
    expect(saved[0]?.providerIdentity).toBe("原对象");
    await documents.close(id);
    await expect(documents.prepareSources([id])).rejects.toThrow(/状态已变化/);
    expect(await documents.prepareSources([])).toEqual([]);
    await kernel.dispose();
  });

  it("saves input before the throttled status catches up and returns the committed identity", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    documents.attachVault("/vault", store);
    await documents.open(id);
    documents.updateContent(id, "刚输入");
    expect(documents.snapshot().tabs[0]?.saveState).toBe("saved");
    const accepted = await documents.prepareSources([id]);
    expect(accepted).toEqual([
      { relPath: id, version: { mtimeMs: 1001, hash: hashOf("刚输入"), fileKey: "first-next" } },
    ]);
    expect(store.saved).toHaveLength(1);
    expect(store.files[id]?.content).toBe("刚输入");
    expect(documents.getText(id)).toBe("刚输入");
    await kernel.dispose();
  });

  it.each(["clean", "saving", "dirty", "reload", "edit", "reattach", "close"])(
    "checks every original tab after draft cleanup (%s)",
    async (phase) => {
      vi.useFakeTimers();
      const { kernel, documents } = setup();
      const { store, replace } = keyedStore();
      const clear = store.recovery.clear;
      const cleanup = gate();
      const started = gate();
      store.recovery.clear = async (path, token) => {
        started.release();
        await cleanup.wait;
        await clear(path, token);
      };
      documents.attachVault("/vault", store);
      await documents.open(id);
      documents.updateContent(id, "已写");
      await vi.advanceTimersByTimeAsync(400);
      const saving = phase === "dirty" ? null : documents.save(id);
      if (saving && phase !== "saving") expect(await saving).toBe(true);
      const finished = vi.fn();
      const barrier = documents.prepareSources([id]).finally(finished);
      await started.wait;
      await flushMicrotasks(20);
      expect(finished).not.toHaveBeenCalled();
      expect(store.records.size).toBe(1);
      if (phase === "reload") {
        replace("外部替换");
        await documents.reload(id);
      }
      if (phase === "edit") documents.updateContent(id, "刚刚又编辑");
      if (phase === "close") await documents.close(id);
      if (phase === "reattach") {
        expect(documents.detachIfSettled()).toBe(true);
        documents.attachVault("/vault", store);
      }
      cleanup.release();
      if (["edit", "reload", "close", "reattach"].includes(phase)) {
        await expect(barrier).rejects.toThrow(/已变化|已变更/);
      } else {
        await expect(barrier).resolves.toEqual([
          { relPath: id, version: { mtimeMs: 1001, hash: hashOf("已写"), fileKey: "first-next" } },
        ]);
      }
      expect(store.saved).toHaveLength(1);
      expect(finished).toHaveBeenCalledTimes(1);
      expect(store.records.size).toBe(0);
      await kernel.dispose();
    },
  );

  it.each(["io", "unconfirmed", "normalize"])(
    "never retries or closes a blocked source (%s)",
    async (failure) => {
      const { kernel, documents } = setup();
      const store = createStore({
        [id]: { content: "原文", encoding: failure === "normalize" ? "GBK" : "UTF-8" },
        "另页.md": { content: "另页" },
      });
      const save = vi.fn(async () => {
        throw { code: failure, message: "保存故障" };
      });
      store.save = save;
      documents.attachVault("/vault", store);
      await documents.open(id);
      await documents.open("另页.md", { activate: false });
      documents.updateContent(id, "未写");
      await expect(documents.prepareSources([id])).rejects.toThrow(/未能保存/);
      documents.updateContent("另页.md", "待写");
      await expect(documents.prepareSources(["另页.md", id])).rejects.toThrow(
        /未处理的保存确认或保存错误/,
      );
      expect(save).toHaveBeenCalledTimes(failure === "normalize" ? 0 : 1);
      expect(documents.snapshot().tabs).toHaveLength(2);
      expect(documents.getText(id)).toBe("未写");
      await kernel.dispose();
    },
  );
});

describe("reserved destinations", () => {
  it("passes frozen occupied paths for known destinations while allowing sibling opens", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [id]: { content: "已打开" }, "同级.md": { content: "同级" } });
    documents.attachVault("/vault", store);
    await documents.open(id);
    await documents.withClosedPaths(
      (path) => path === "目标.md",
      async (occupied) => {
        expect(Object.isFrozen(occupied)).toBe(true);
        expect(occupied).toEqual([id]);
        await expect(documents.open("目标.md")).rejects.toThrow(/重命名/);
        await documents.open("同级.md");
        expect(occupied).toEqual([id]);
      },
    );
    expect(documents.getText("同级.md")).toBe("同级");
    await kernel.dispose();
  });

  it("covers active and pending opens without waiting for the pending read", async () => {
    const { kernel, documents } = setup();
    const store = createStore({
      [id]: { content: "甲" },
      "乙.md": { content: "乙" },
      "丙.md": { content: "丙" },
    });
    const open = store.open;
    const pending = gate();
    store.open = async (path) => {
      if (path === "乙.md") await pending.wait;
      return open(path);
    };
    documents.attachVault("/vault", store);
    await documents.open(id);
    const opening = documents.open("乙.md");
    const call = vi.fn(async () => {});
    await expect(
      documents.withReservedPaths(call, "重命名", (path) => path === id),
    ).rejects.toThrow(/状态已变化/);
    await expect(
      documents.withReservedPaths(call, "核对", (path) => path === "乙.md"),
    ).rejects.toThrow(/状态已变化/);
    expect(call).not.toHaveBeenCalled();
    const entered = gate();
    const release = gate();
    const importing = documents.withReservedPaths(async (occupied) => {
      expect(occupied).toEqual([id, "乙.md"]);
      expect(Object.isFrozen(occupied)).toBe(true);
      entered.release();
      await release.wait;
      throw new Error("无法导入");
    }, "导入");
    await entered.wait;
    await expect(documents.open("丙.md")).rejects.toThrow(/导入/);
    await expect(documents.withClosedPaths(() => false, call, "删除")).rejects.toThrow(
      /状态已变化/,
    );
    pending.release();
    await opening;
    expect(documents.getText("乙.md")).toBe("乙");
    release.release();
    await expect(importing).rejects.toThrow(/无法导入/);
    await documents.open("丙.md");
    expect(documents.getText("丙.md")).toBe("丙");
    await kernel.dispose();
  });

  it.each([true, false])(
    "waits for retired recovery writes and blocks a competing switch (%s)",
    async (switchRequested) => {
      vi.useFakeTimers();
      const { kernel, documents } = setup();
      const store = createStore({ [id]: { content: "原文" } });
      const cleanup = gate();
      const clear = store.recovery.clear;
      store.recovery.clear = async (path, token) => {
        await cleanup.wait;
        await clear(path, token);
      };
      documents.attachVault("/vault", store);
      await documents.open(id);
      documents.updateContent(id, "已写");
      await vi.advanceTimersByTimeAsync(400);
      await documents.close(id);
      const change = vi.fn(async (occupied: readonly string[]) => {
        expect(store.records.size).toBe(0);
        expect(occupied).toEqual([]);
        return "ok";
      });
      const action = documents.withReservedPaths(change);
      await flushMicrotasks();
      expect(change).not.toHaveBeenCalled();
      if (switchRequested) {
        expect(documents.detachIfSettled()).toBe(false);
        expect(() => documents.attachVault("/new", store)).toThrow(/detach/);
        expect(documents.getVaultPath()).toBe("/vault");
      }
      cleanup.release();
      await expect(action).resolves.toBe("ok");
      expect(change).toHaveBeenCalledTimes(1);
      if (switchRequested) {
        expect(documents.detachIfSettled()).toBe(true);
        documents.attachVault("/new", createStore({ [id]: { content: "新书库" } }));
        await documents.open(id);
        expect(documents.getText(id)).toBe("新书库");
      }
      await kernel.dispose();
    },
  );
});

describe("committed save warnings", () => {
  it("keeps the confirmed provider version and protects an uncleared checkpoint", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [id]: { content: "提交前" } });
    const warning = "正文已保存，但检查点清理未确认。";
    const save = store.save;
    store.save = async (input) => ({
      ...(await save(input)),
      warning: store.saved.length === 1 ? warning : null,
    });
    documents.attachVault("/tree", {
      ...store,
      open: store.openProvider,
      recovery: store.checkpoint,
    });
    await documents.open(id);
    documents.updateContent(id, "新正文");
    await vi.advanceTimersByTimeAsync(400);
    expect(await documents.save(id)).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(documents.snapshot().tabs[0]).toMatchObject({
      saveState: "saved",
      unconfirmed: false,
      conflict: false,
      saveError: null,
      recoveryError: warning,
    });
    const receipt = documents.getDiskVersion(id);
    expect(receipt).toEqual({ mtimeMs: 1001, hash: hashOf("新正文") });
    expect(receipt).not.toHaveProperty("warning");
    expect(store.cleared).toEqual([]);
    expect(store.logs[id]?.content).toBe("新正文");
    expect(await documents.retry(id)).toBe(true);
    expect(await documents.flushAll("exit")).toEqual({ ok: true });
    expect(store.saved).toHaveLength(1);
    documents.updateContent(id, "继续输入");
    expect(await documents.save(id)).toBe(true);
    await flushMicrotasks();
    expect(store.archived.map((draft) => draft.content)).toEqual(["新正文"]);
    expect(store.saved[1]).toMatchObject({ expectedMtimeMs: 1001, expectedHash: hashOf("新正文") });
    expect(store.saved[1]).not.toHaveProperty("warning");
    expect(documents.snapshot().tabs[0]?.recoveryError).toBe(warning);
    expect(store.cleared).toEqual([id]);
    await kernel.dispose();
  });

  it("publishes a post-commit warning even when the store has no draft backend", async () => {
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    documents.attachVault("/vault", {
      open: store.open,
      save: async (input) => ({ ...(await store.save(input)), warning: "提交后清理失败" }),
    });
    await documents.open(id);
    documents.updateContent(id, "已保存");
    expect(await documents.save(id)).toBe(true);
    expect(documents.snapshot().tabs[0]).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
      recoveryError: "提交后清理失败",
    });
    expect(store.saved).toHaveLength(1);
    await kernel.dispose();
  });
});

describe("draft queue safety", () => {
  it.each(["mismatch", "lost-clear", "unconfirmed"])(
    "refuses to re-acquire a protected %s receipt from a later draft write",
    async (reason) => {
      vi.useFakeTimers();
      const { kernel, documents } = setup();
      const { store } = keyedStore(reason === "mismatch");
      const prior = reason === "mismatch" ? id : id + "#1";
      if (reason === "mismatch") store.baselines.set(prior, { ...original, fileKey: "unrelated" });
      if (reason === "unconfirmed")
        store.save = async () => {
          throw { code: "unconfirmed", message: "待核对" };
        };
      const clear = store.recovery.clear;
      const attempts: string[] = [];
      store.recovery.clear = async (path, token) => {
        attempts.push(token);
        if (reason === "lost-clear" && attempts.length === 1)
          throw { code: "unconfirmed", message: "清理回执丢失" };
        await clear(path, token);
      };
      documents.attachVault("/vault", store);
      await documents.open(id);
      if (reason !== "mismatch") {
        documents.updateContent(id, "受保护原件");
        await vi.advanceTimersByTimeAsync(400);
        expect(await documents.save(id)).toBe(reason === "lost-clear");
        await vi.advanceTimersByTimeAsync(1);
        if (reason === "unconfirmed") await documents.reload(id);
      }
      const preserved = store.records.get(prior);
      expect(preserved).toBeDefined();
      store.recovery.write = async () => prior;
      documents.updateContent(id, "却收到旧回执的新稿");
      await vi.advanceTimersByTimeAsync(400);
      expect(documents.snapshot().tabs[0]?.recoveryError).toContain("回执无效");
      documents.updateContent(id, store.files[id]!.content);
      await vi.advanceTimersByTimeAsync(1);
      expect(store.records.get(prior)).toEqual(preserved);
      expect(attempts).toEqual(reason === "lost-clear" ? [prior] : []);
      await kernel.dispose();
    },
  );

  it.each(["unconfirmed", "malformed"])(
    "keeps an unreceipted draft discoverable after a later save (%s)",
    async (fault) => {
      vi.useFakeTimers();
      const { kernel, documents } = setup();
      const { store } = keyedStore();
      const write = store.recovery.write;
      store.recovery.write = async (path, content, baseline) => {
        const token = await write(path, content, baseline);
        if (content !== "缺失回执") return token;
        if (fault === "unconfirmed") throw { code: "unconfirmed", message: "草稿写入回执丢失" };
        return "";
      };
      documents.attachVault("/vault", store);
      await documents.open(id);
      documents.updateContent(id, "旧稿");
      await vi.advanceTimersByTimeAsync(400);
      documents.updateContent(id, "缺失回执");
      await vi.advanceTimersByTimeAsync(400);
      expect(store.cleared).toEqual([]);
      expect([...store.records.values()].map((d) => d.content)).toEqual(["旧稿", "缺失回执"]);
      expect(documents.snapshot().tabs[0]?.recoveryError).toContain("核对");
      documents.updateContent(id, "最后提交");
      await vi.advanceTimersByTimeAsync(2300);
      expect(store.files[id]?.content).toBe("最后提交");
      expect(documents.snapshot().tabs[0]?.saveState).toBe("saved");
      expect(documents.snapshot().tabs[0]?.recoveryError).toContain("核对");
      expect([...store.records.values()].map((d) => d.content)).toEqual(["缺失回执"]);
      await kernel.dispose();
    },
  );

  it("does not grant a queued checkpoint clear the authority of a later restore", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const prior = recoveryOf();
    const store = createStore({ [id]: { content: "原文" } }, { [id]: prior });
    documents.attachVault("/tree", {
      ...store,
      open: store.openProvider,
      recovery: store.checkpoint,
    });
    await documents.open(id);
    documents.updateContent(id, "临时输入");
    documents.updateContent(id, "原文");
    documents.restoreRecovery(id);
    await flushMicrotasks();
    expect(documents.getText(id)).toBe(prior.content);
    expect(store.cleared).toEqual([]);
    expect(store.logs[id]).toEqual(prior);
    expect(documents.snapshot().tabs[0]?.conflict).toBe(true);
    await kernel.dispose();
  });

  it("leaves a newly arrived provider checkpoint alone on a passive clean reload", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [id]: { content: "旧正文" } });
    documents.attachVault("/tree", {
      ...store,
      open: store.openProvider,
      recovery: store.checkpoint,
    });
    await documents.open(id);
    const incoming = recoveryOf();
    store.logs[id] = incoming;
    store.files[id]!.content = "外部正文";
    await documents.applyExternalChanges([{ relPath: id, kind: "modified" }]);
    await flushMicrotasks();
    expect(documents.getText(id)).toBe("外部正文");
    expect(store.cleared).toEqual([]);
    expect(store.logs[id]).toEqual(incoming);
    await kernel.dispose();
  });
});

describe("single-use overwrite approval", () => {
  it.each(["before-dispatch", "conversion"])(
    "withdraws approval if the text changes %s",
    async (phase) => {
      const { kernel, documents } = setup();
      const { store } = keyedStore();
      if (phase === "conversion") store.files[id]!.encoding = "GBK";
      documents.attachVault("/vault", store);
      await documents.open(id);
      documents.updateContent(id, "核对稿");
      store.files[id]!.content = "外部新稿";
      const saving = documents.save(id, { overwrite: true });
      if (phase === "conversion") expect(await saving).toBe(false);
      documents.updateContent(id, "核对后的编辑");
      const resolved =
        phase === "conversion" ? await documents.acceptNormalization(id) : await saving;
      expect(resolved).toBe(false);
      expect(store.saved).toHaveLength(0);
      expect(store.files[id]?.content).toBe("外部新稿");
      expect(documents.snapshot().tabs[0]).toMatchObject({ conflict: true, hasUnsaved: true });
      expect(await documents.retry(id)).toBe(false);
      expect(store.saved).toHaveLength(0);
      expect(await documents.save(id, { overwrite: true })).toBe(true);
      expect(store.files[id]?.content).toBe("核对后的编辑");
      await kernel.dispose();
    },
  );
});

describe("reentrant document events", () => {
  it.each(["open", "save", "reload"] as const)(
    "prevents an old %s event in a newly attached vault",
    async (event) => {
      const { kernel, documents } = setup();
      const { store } = keyedStore();
      documents.attachVault("/vault", store);
      if (event !== "open") await documents.open(id);
      const notified = vi.fn();
      documents.events.on(event, notified);
      const unsubscribe = documents.subscribe(({ tabs }) => {
        if (tabs[0]?.saveState !== "saved") return;
        unsubscribe();
        expect(documents.detachIfSettled()).toBe(true);
        documents.attachVault("/other", createStore({ [id]: { content: "新书库" } }));
      });
      if (event === "open") await documents.open(id);
      if (event === "save") {
        documents.updateContent(id, "本次保存");
        await documents.save(id);
      }
      if (event === "reload") await documents.reload(id);
      expect(documents.getVaultPath()).toBe("/other");
      expect(documents.snapshot().tabs).toHaveLength(0);
      expect(notified).not.toHaveBeenCalled();
      await kernel.dispose();
    },
  );
});

describe("vault transition races", () => {
  it("forbids replacing or reattaching the root during a dispatched structural operation", async () => {
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    const started = gate();
    const finish = gate();
    documents.attachVault("/vault", store);
    const rename = documents.withReservedPaths(async () => {
      started.release();
      await finish.wait;
    }, "重命名");
    await started.wait;
    expect(documents.detachIfSettled()).toBe(false);
    expect(() => documents.lockForExit()).toThrow("进行中的操作");
    expect(() => documents.attachVault("/other", store)).toThrow(/detach/);
    expect(() => documents.attachVault("/vault", store)).toThrow(/detach/);
    await expect(documents.open(id)).rejects.toThrow(/重命名/);
    const competing = vi.fn(async () => {});
    await expect(documents.withReservedPaths(competing, "导入")).rejects.toThrow(/状态已变化/);
    expect(competing).not.toHaveBeenCalled();
    finish.release();
    await rename;
    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/other", createStore({ [id]: { content: "另一书库" } }));
    await documents.open(id);
    expect(documents.getText(id)).toBe("另一书库");
    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/vault", store);
    await documents.open(id);
    expect(documents.getText(id)).toBe("原文");
    await kernel.dispose();
  });

  it("rechecks actual text synchronously before detaching a flushed vault", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const { store } = keyedStore();
    documents.attachVault("/vault", store);
    await documents.open(id);
    const flushed = documents.flushAll();
    void flushed.then(() => documents.updateContent(id, "紧接排空后的输入"));
    expect(await flushed).toEqual({ ok: true });
    // The throttled status still claims that everything was saved.
    expect(documents.snapshot().tabs[0]?.saveState).toBe("saved");
    expect(documents.detachIfSettled()).toBe(false);
    expect(documents.getText(id)).toBe("紧接排空后的输入");
    expect(documents.getVaultPath()).toBe("/vault");
    expect(await documents.flushAll()).toEqual({ ok: true });
    expect(documents.detachIfSettled()).toBe(true);
    expect(store.files[id]?.content).toBe("紧接排空后的输入");
    expect(documents.getVaultPath()).toBeNull();
    await kernel.dispose();
  });

  it.each(["saving", "activating"])(
    "does not activate a stale tab after a subscriber tries to switch vaults while %s",
    async (point) => {
      const { kernel, documents } = setup();
      const store = createStore({ [id]: { content: "原文" }, "下一页.md": { content: "下页" } });
      documents.attachVault("/vault", store);
      await documents.open(id);
      await documents.open("下一页.md", { activate: false });
      if (point === "saving") documents.updateContent(id, "编辑");
      const activations: Array<string | null> = [];
      documents.events.on("activate", (active) => {
        activations.push(active);
      });
      const switched: boolean[] = [];
      const unsubscribe = documents.subscribe(({ tabs, activeId }) => {
        if (point === "saving" ? tabs[0]?.saveState !== "saving" : activeId !== "下一页.md") return;
        unsubscribe();
        switched.push(documents.detachIfSettled());
        if (switched[0])
          documents.attachVault("/other", createStore({ [id]: { content: "其他" } }));
      });
      await documents.activate("下一页.md");
      expect(switched).toEqual([point === "activating"]);
      if (point === "saving") {
        expect(documents.getVaultPath()).toBe("/vault");
        expect(documents.getActiveId()).toBe("下一页.md");
        expect(activations).toEqual(["下一页.md"]);
        expect(await documents.flushAll()).toEqual({ ok: true });
        expect(store.files[id]?.content).toBe("编辑");
      } else {
        expect(documents.getVaultPath()).toBe("/other");
        expect(documents.getActiveId()).toBeNull();
        expect(documents.snapshot().tabs).toHaveLength(0);
        expect(activations).toEqual([null]);
      }
      await kernel.dispose();
    },
  );
});
