import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, CHAPTER_B, statusOf } from "./fixtures/documents";
import { createStore, setup } from "./fixtures/chapter-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService save decisions", () => {
  it("keeps the conflict when an overwrite fails for another reason", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地");
    store.files[CHAPTER_A] = {
      content: "外部",
      encoding: "UTF-8",
      newline: "lf",
      mtimeMs: 2000,
    };
    expect(await documents.save(CHAPTER_A)).toBe(false);
    const save = store.save.bind(store);
    store.save = async (input) => {
      store.saved.push(input);
      throw { code: "io", message: "disk full" };
    };

    expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(false);
    // The file on disk still differs from the baseline, so a plain retry would be
    // refused again: the conflict stays and carries the actual reason.
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "error",
      conflict: true,
      saveError: "disk full",
    });

    store.save = save;
    expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(true);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      conflict: false,
      saveError: null,
    });
    await kernel.dispose();
  });

  it("surfaces the concrete overwrite refusal while keeping the external conflict retry blocked", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地");
    const open = store.open;
    store.open = async (relPath) => ({
      ...(await open(relPath)),
      content: "外部",
      mtimeMs: 2000,
      fileKey: "replacement",
    });
    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "error",
      conflict: true,
      hasUnsaved: true,
    });
    store.save = async (input) => {
      store.saved.push(input);
      throw { code: "conflict", message: "原位置已是另一文件，不能覆盖。请另存或重新打开核对。" };
    };
    expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(false);
    const failed = statusOf(documents.snapshot().tabs, CHAPTER_A);
    expect(failed).toMatchObject({
      saveState: "error",
      conflict: true,
      hasUnsaved: true,
    });
    expect(failed.saveError).toContain("文件身份已变化");
    expect(failed.saveError).toContain(
      "覆盖失败：原位置已是另一文件，不能覆盖。请另存或重新打开核对。",
    );
    expect(await documents.retry(CHAPTER_A)).toBe(false);
    expect(store.saved).toHaveLength(1);
    await kernel.dispose();
  });

  it("does not ask again about a conversion whose accepted write failed", async () => {
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_B]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });
    documents.updateContent(CHAPTER_B, "# 夜雨改");
    expect(await documents.save(CHAPTER_B)).toBe(false);
    const save = store.save.bind(store);
    store.save = async (input) => {
      store.saved.push(input);
      throw { code: "io", message: "disk full" };
    };
    expect(await documents.acceptNormalization(CHAPTER_B)).toBe(false);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B)).toMatchObject({
      saveState: "error",
      pending: null,
      needsNormalization: true,
    });

    // "Retry" writes the conversion the user already agreed to.
    store.save = save;
    expect(await documents.retry(CHAPTER_B)).toBe(true);
    expect(store.saved.map((input) => input.content)).toEqual(["# 夜雨改", "# 夜雨改"]);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B)).toMatchObject({
      saveState: "saved",
      encoding: "UTF-8",
    });

    // The answer is about one version of the file: read again from disk, it asks anew.
    store.files[CHAPTER_B] = {
      content: "# 夜雨",
      encoding: "GBK",
      newline: "crlf",
      mtimeMs: 5000,
    };
    await documents.reload(CHAPTER_B);
    documents.updateContent(CHAPTER_B, "# 夜雨再改");
    expect(await documents.save(CHAPTER_B)).toBe(false);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");
    await kernel.dispose();
  });

  it("carries an accepted overwrite through the conversion confirmation", async () => {
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_B]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });
    documents.updateContent(CHAPTER_B, "# 夜雨改");
    store.files[CHAPTER_B] = {
      content: "外部改过的夜雨",
      encoding: "GBK",
      newline: "crlf",
      mtimeMs: 5000,
    };

    // "Keep mine" has to convert the file first; the question is not the answer to
    // the conflict, so the overwrite waits behind it.
    expect(await documents.save(CHAPTER_B, { overwrite: true })).toBe(false);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B)).toMatchObject({
      pending: "normalize",
      conflict: false,
    });
    expect(await documents.acceptNormalization(CHAPTER_B)).toBe(true);
    expect(store.saved.at(-1)).toMatchObject({ expectedMtimeMs: null, expectedHash: null });
    expect(store.files[CHAPTER_B]?.content).toBe("# 夜雨改");
    await kernel.dispose();
  });

  it("asks before converting a non UTF-8 / LF file and saves once accepted", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_B]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B)).toMatchObject({
      needsNormalization: true,
      encoding: "GBK",
      newline: "crlf",
    });

    documents.updateContent(CHAPTER_B, "# 夜雨改");
    await vi.advanceTimersByTimeAsync(2000);
    // The save is blocked until the user decides.
    expect(store.saved).toHaveLength(0);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B)).toMatchObject({
      saveState: "dirty",
      pending: "normalize",
    });

    documents.cancelPending(CHAPTER_B);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBeNull();
    expect(await documents.save(CHAPTER_B)).toBe(false);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");

    expect(await documents.acceptNormalization(CHAPTER_B)).toBe(true);
    expect(store.saved).toHaveLength(1);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B)).toMatchObject({
      saveState: "saved",
      pending: null,
      encoding: "UTF-8",
      newline: "lf",
      needsNormalization: false,
    });
    await kernel.dispose();
  });

  it("closes the tab after the conversion prompt when the user asked to close it", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_B]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });
    documents.updateContent(CHAPTER_B, "# 夜雨改");

    await documents.close(CHAPTER_B);
    expect(documents.snapshot().tabs).toHaveLength(1);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");

    await documents.acceptNormalization(CHAPTER_B);
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(documents.getActiveId()).toBeNull();
    await kernel.dispose();
  });

  it("closes a non UTF-8 tab without saving when the user drops the edits", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_B]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });

    // Prompted by autosave.
    documents.updateContent(CHAPTER_B, "# 夜雨改");
    await vi.advanceTimersByTimeAsync(2000);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");
    documents.discardAndClose(CHAPTER_B);
    expect(documents.snapshot().tabs).toHaveLength(0);

    // Prompted by closing the tab.
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });
    documents.updateContent(CHAPTER_B, "# 夜雨再改");
    await documents.close(CHAPTER_B);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B).pending).toBe("normalize");
    documents.discardAndClose(CHAPTER_B);

    // Nothing was written: the file is as it was, the edits are gone.
    expect(documents.snapshot().tabs).toHaveLength(0);
    expect(documents.getActiveId()).toBeNull();
    expect(store.saved).toHaveLength(0);
    expect(store.files[CHAPTER_B]?.content).toBe("# 夜雨");
    expect(documents.getText(CHAPTER_B)).toBe("");
    await kernel.dispose();
  });

  it("reports a conflict and resolves it by overwriting or reloading from disk", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    const results: string[] = [];
    documents.events.on("save", (_id, result) => results.push(result));

    // Someone edits the file outside the app.
    store.files[CHAPTER_A] = {
      content: "外部修改",
      encoding: "UTF-8",
      newline: "lf",
      mtimeMs: 2000,
    };
    documents.updateContent(CHAPTER_A, "本地修改");
    await vi.advanceTimersByTimeAsync(2000);

    const conflicted = statusOf(documents.snapshot().tabs, CHAPTER_A);
    expect(conflicted).toMatchObject({
      saveState: "error",
      hasUnsaved: true,
      conflict: true,
      pending: null,
    });
    expect(conflicted.saveError).toContain("外部修改");
    expect(results).toEqual(["failed"]);
    // A plain retry keeps failing: it still compares against the stale mtime.
    expect(await documents.save(CHAPTER_A)).toBe(false);
    expect(store.saved).toHaveLength(2);
    expect(store.saved.every((input) => input.expectedMtimeMs === 1000)).toBe(true);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).conflict).toBe(true);

    // "Load from disk" drops local edits and picks up the new mtime.
    await documents.reload(CHAPTER_A);
    expect(documents.getText(CHAPTER_A)).toBe("外部修改");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
      conflict: false,
      saveError: null,
    });
    documents.updateContent(CHAPTER_A, "外部修改再加一句");
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.saved.at(-1)?.expectedMtimeMs).toBe(2000);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("saved");

    // "Keep mine" writes without the mtime check and continues from the new mtime.
    store.files[CHAPTER_A] = {
      content: "外部第二次",
      encoding: "UTF-8",
      newline: "lf",
      mtimeMs: 9000,
    };
    documents.updateContent(CHAPTER_A, "本地第二次");
    await vi.advanceTimersByTimeAsync(2000);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "error",
      conflict: true,
    });
    expect(await documents.save(CHAPTER_A, { overwrite: true })).toBe(true);
    expect(store.saved.at(-1)).toEqual({
      relPath: CHAPTER_A,
      content: "本地第二次",
      baseline: { mtimeMs: 2001, hash: "hash-2001" },
      expectedMtimeMs: null,
      expectedHash: null,
    });
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      conflict: false,
      hasUnsaved: false,
    });
    documents.updateContent(CHAPTER_A, "本地第三次");
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.saved.at(-1)?.expectedMtimeMs).toBe(9001);
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A).saveState).toBe("saved");
    await kernel.dispose();
  });
});
