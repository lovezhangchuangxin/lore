import { afterEach, describe, expect, it, vi } from "vitest";

import { gate } from "./fixtures/documents";
import { createStore, setup, flushMicrotasks } from "./fixtures/recovery-store";
import { id, original, keyedStore } from "./fixtures/keyed-store";

afterEach(() => vi.useRealTimers());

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
