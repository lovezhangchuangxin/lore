import { afterEach, describe, expect, it, vi } from "vitest";

import { createStore, setup, flushMicrotasks, hashOf, recoveryOf } from "./fixtures/recovery-store";
import { id, original, keyedStore } from "./fixtures/keyed-store";

afterEach(() => vi.useRealTimers());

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
