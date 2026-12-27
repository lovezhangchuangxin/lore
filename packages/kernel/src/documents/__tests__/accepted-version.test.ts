import { afterEach, describe, expect, it, vi } from "vitest";

import { type DocumentVersion } from "../../index";
import { gate } from "./fixtures/documents";
import { createStore, setup, flushMicrotasks, hashOf, recoveryOf } from "./fixtures/recovery-store";
import { id, original, keyedStore } from "./fixtures/keyed-store";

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
