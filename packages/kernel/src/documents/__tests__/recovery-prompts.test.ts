import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, statusOf } from "./fixtures/documents";
import { createStore, setup, flushMicrotasks, hashOf, recoveryOf } from "./fixtures/recovery-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService recovery prompts", () => {
  it("prompts for a differing recovery log and restores through the normal save flow", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "磁盘内容" } },
      { [CHAPTER_A]: recoveryOf() },
    );
    documents.attachVault("/vault", store);
    const events: string[] = [];
    documents.events.on("reload", (id) => events.push(`reload:${id}`));
    documents.events.on("save", (id, result) => events.push(`save:${id}:${result}`));

    await documents.open(CHAPTER_A, { title: "第1章 初入" });
    expect(documents.getText(CHAPTER_A)).toBe("磁盘内容");
    const prompted = statusOf(documents.snapshot().tabs, CHAPTER_A);
    expect(prompted.recovery).toMatchObject({
      content: "恢复的正文",
      deviceName: "测试电脑",
      fromOtherDevice: false,
      stale: false,
    });
    expect(prompted.hasUnsaved).toBe(false);
    expect(store.saved).toHaveLength(0);

    documents.restoreRecovery(CHAPTER_A);
    expect(documents.getText(CHAPTER_A)).toBe("恢复的正文");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      recovery: null,
      hasUnsaved: true,
      saveState: "dirty",
    });
    expect(events).toContain(`reload:${CHAPTER_A}`);
    // The restored text is saved through the normal autosave path.
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.saved).toEqual([
      {
        relPath: CHAPTER_A,
        content: "恢复的正文",
        expectedMtimeMs: 1000,
        expectedHash: hashOf("磁盘内容"),
      },
    ]);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
    });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    expect(events).toContain(`save:${CHAPTER_A}:saved`);
    await kernel.dispose();
  });

  it("discards or dismisses a recovery prompt without overwriting the disk file", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "磁盘内容" } },
      { [CHAPTER_A]: recoveryOf({ content: "旧恢复内容" }) },
    );
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    // Dismiss keeps the log on disk for the next open.
    documents.dismissRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toBeNull();
    expect(store.logs[CHAPTER_A]?.content).toBe("旧恢复内容");
    expect(store.cleared).toHaveLength(0);

    // Reopening prompts again.
    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery?.content).toBe("旧恢复内容");
    documents.discardRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect(documents.getText(CHAPTER_A)).toBe("磁盘内容");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      recovery: null,
      saveState: "saved",
      hasUnsaved: false,
    });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    expect(store.saved).toHaveLength(0);
    expect(store.files[CHAPTER_A]?.content).toBe("磁盘内容");
    await kernel.dispose();
  });

  it("keeps a dismissed recovery log across close and re-prompts when the tab is opened again", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "磁盘内容" } },
      { [CHAPTER_A]: recoveryOf({ content: "旧恢复内容" }) },
    );
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    documents.dismissRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toBeNull();
    expect(store.logs[CHAPTER_A]?.content).toBe("旧恢复内容");
    expect(store.cleared).toHaveLength(0);

    // Re-opening the already open tab brings the deferred prompt back.
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery?.content).toBe("旧恢复内容");
    documents.dismissRecovery(CHAPTER_A);
    await flushMicrotasks();

    // Closing the clean tab must not silently delete the other draft.
    await documents.close(CHAPTER_A);
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(store.logs[CHAPTER_A]?.content).toBe("旧恢复内容");
    expect(store.cleared).toHaveLength(0);

    // Opening the file again prompts with the preserved log.
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery?.content).toBe("旧恢复内容");
    expect(store.logs[CHAPTER_A]?.content).toBe("旧恢复内容");
    await kernel.dispose();
  });

  it("does not overwrite or clear an undecided recovery log while it is deferred", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "磁盘内容" } },
      { [CHAPTER_A]: recoveryOf({ content: "另一台设备的草稿" }) },
    );
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.dismissRecovery(CHAPTER_A);
    await flushMicrotasks();

    // Editing while the prompt is deferred must not replace the discovered log.
    documents.updateContent(CHAPTER_A, "本地新编辑");
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();
    expect(store.records.size).toBe(2);
    expect(store.records.get(CHAPTER_A)?.content).toBe("另一台设备的草稿");
    expect(store.logs[CHAPTER_A]?.content).toBe("本地新编辑");

    // A conflicting external change must not overwrite it either.
    store.files[CHAPTER_A] = {
      content: "外部冲突",
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
      lossy: false,
      mtimeMs: 5000,
    };
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    await flushMicrotasks();
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("error");
    expect(documents.getText(CHAPTER_A)).toBe("本地新编辑");
    expect(store.records.size).toBe(2);
    expect(store.records.get(CHAPTER_A)?.content).toBe("另一台设备的草稿");
    expect(store.logs[CHAPTER_A]?.content).toBe("本地新编辑");

    // Discarding the conflicting local edits keeps the discovered log.
    await documents.close(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).pending).toBe("discard");
    documents.discardAndClose(CHAPTER_A);
    await flushMicrotasks();
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(store.logs[CHAPTER_A]?.content).toBe("另一台设备的草稿");
    expect(store.records.size).toBe(1);
    await kernel.dispose();
  });

  it("keeps the latest edit and deferred originals across a slow save, conflict and vault switch", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "原文" } },
      { [CHAPTER_A]: recoveryOf({ content: "未决旧稿" }) },
    );
    const save = store.save.bind(store);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    store.save = async (input) => {
      if (input.content === "第一稿") await held;
      else throw { code: "conflict", message: "文件已被改写" };
      return save(input);
    };
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.dismissRecovery(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "第一稿");
    await vi.advanceTimersByTimeAsync(400);
    const saving = documents.save(CHAPTER_A);
    await flushMicrotasks();
    documents.updateContent(CHAPTER_A, "保存期间的新稿");
    await vi.advanceTimersByTimeAsync(400);
    release();
    expect(await saving).toBe(false);
    await flushMicrotasks();
    expect(store.files[CHAPTER_A]?.content).toBe("第一稿");
    expect([...store.records.values()].map((item) => item.content)).toEqual([
      "未决旧稿",
      "保存期间的新稿",
    ]);
    expect(documents.detachIfSettled()).toBe(false);
    await documents.reload(CHAPTER_A);
    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/other", createStore({ [CHAPTER_A]: { content: "其他书库" } }));
    await documents.open(CHAPTER_A);
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(documents.detachIfSettled()).toBe(true);
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(documents.snapshot().tabs[0]?.recovery?.content).toBe("保存期间的新稿");
    documents.dismissRecovery(CHAPTER_A);
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    expect(documents.snapshot().tabs[0]?.recoveryError).toContain("书库恢复");
    documents.discardRecovery(CHAPTER_A);
    await flushMicrotasks();
    // A prior baseline is not a candidate, even after dismissing the matching one.
    expect([...store.records.values()].map((item) => item.content)).toEqual([
      "未决旧稿",
      "保存期间的新稿",
    ]);
    await documents.open(CHAPTER_A);
    documents.discardRecovery(CHAPTER_A);
    await flushMicrotasks();
    expect([...store.records.values()].map((item) => item.content)).toEqual(["未决旧稿"]);
    await kernel.dispose();
  });

  it("exposes other-device stale recovery info and leaves normalization decisions to the user", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore(
      { [CHAPTER_A]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" } },
      {
        [CHAPTER_A]: recoveryOf({
          content: "# 夜雨恢复",
          deviceName: "另一台电脑",
          deviceId: "device-other",
          fromOtherDevice: true,
          stale: true,
        }),
      },
    );
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).recovery).toMatchObject({
      content: "# 夜雨恢复",
      deviceName: "另一台电脑",
      fromOtherDevice: true,
      stale: true,
    });

    documents.restoreRecovery(CHAPTER_A);
    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    const pending = statusOf(documents.snapshot().tabs, CHAPTER_A);
    expect(pending).toMatchObject({ pending: "normalize", hasUnsaved: true });
    expect(documents.getText(CHAPTER_A)).toBe("# 夜雨恢复");
    expect(store.saved).toHaveLength(0);
    expect(store.logs[CHAPTER_A]?.content).toBe("# 夜雨恢复");

    const refused = await documents.flushAll("exit");
    expect(refused.ok).toBe(false);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).pending).toBe("normalize");
    expect(documents.getText(CHAPTER_A)).toBe("# 夜雨恢复");

    expect(await documents.acceptNormalization(CHAPTER_A)).toBe(true);
    await flushMicrotasks();
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]).toMatchObject({
      content: "# 夜雨恢复",
      expectedMtimeMs: 1000,
      expectedHash: hashOf("# 夜雨"),
    });
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      pending: null,
    });
    expect(store.logs[CHAPTER_A]).toBeUndefined();
    await kernel.dispose();
  });
});
