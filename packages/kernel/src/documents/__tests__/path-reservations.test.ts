import { afterEach, describe, expect, it, vi } from "vitest";

import { gate } from "./fixtures/documents";
import { createStore, setup, flushMicrotasks, hashOf } from "./fixtures/recovery-store";
import { id, keyedStore } from "./fixtures/keyed-store";

afterEach(() => vi.useRealTimers());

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
