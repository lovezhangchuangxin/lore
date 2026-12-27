import { afterEach, describe, expect, it, vi } from "vitest";

import { gate } from "./fixtures/documents";
import { createStore, setup } from "./fixtures/recovery-store";
import { id, keyedStore } from "./fixtures/keyed-store";

afterEach(() => vi.useRealTimers());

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
