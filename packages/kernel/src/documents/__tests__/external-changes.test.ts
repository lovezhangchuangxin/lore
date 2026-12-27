import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAPTER_A, CHAPTER_B, statusOf } from "./fixtures/documents";
import { createStore, setup } from "./fixtures/chapter-store";

afterEach(() => vi.useRealTimers());

describe("DocumentsService external changes", () => {
  it("treats the deletion of a folder above an open document as deleting the document", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);

    await documents.applyExternalChanges([{ relPath: "示例书/正文", kind: "deleted" }]);

    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "error",
      conflict: true,
      hasUnsaved: true,
      saveError: expect.stringContaining("删除"),
    });
    expect(documents.getText(CHAPTER_A)).toBe("原文");
    await kernel.dispose();
  });

  it("keeps the document as it is when an external change cannot be read", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    store.files[CHAPTER_A] = {
      content: "外部",
      encoding: "UTF-8",
      newline: "lf",
      mtimeMs: 2000,
    };
    const read = store.open.bind(store);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    store.open = async () => {
      throw { code: "permission", message: "denied" };
    };

    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);

    // Not a deletion and not a reload: the tab waits for the next notification.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(documents.getText(CHAPTER_A)).toBe("原文");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      conflict: false,
    });
    store.open = read;
    warn.mockRestore();
    await kernel.dispose();
  });

  it("reports a failed manual load and leaves the document as it is", async () => {
    vi.useFakeTimers();
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地");
    await vi.advanceTimersByTimeAsync(150);
    const denied = { code: "permission", message: "denied" };
    store.open = async () => {
      throw denied;
    };

    await expect(documents.reload(CHAPTER_A)).rejects.toBe(denied);

    expect(documents.getText(CHAPTER_A)).toBe("本地");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "dirty",
      hasUnsaved: true,
      conflict: false,
    });
    await kernel.dispose();
  });

  it("treats the disk matching the local text as saved when an external change is reported", async () => {
    const { kernel, documents } = setup();
    const store = createStore({ [CHAPTER_A]: { content: "原文" } });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地");
    store.files[CHAPTER_A] = {
      content: "本地",
      encoding: "UTF-8",
      newline: "lf",
      mtimeMs: 2000,
    };
    const events: string[] = [];
    documents.events.on("reload", () => events.push("reload"));
    documents.events.on("save", (_id, result) => events.push(`save:${result}`));

    await documents.applyExternalChanges([{ relPath: CHAPTER_A, kind: "modified" }]);

    // Someone else wrote the same text: no conflict, no reload of the editor.
    expect(statusOf(documents.snapshot().tabs, CHAPTER_A)).toMatchObject({
      saveState: "saved",
      hasUnsaved: false,
      conflict: false,
    });
    expect(events).toEqual(["save:saved"]);
    documents.updateContent(CHAPTER_A, "本地再改");
    expect(await documents.save(CHAPTER_A)).toBe(true);
    expect(store.saved.at(-1)?.expectedMtimeMs).toBe(2000);
    await kernel.dispose();
  });

  it("raises a conflict instead of reloading when a conversion confirmation is pending", async () => {
    const { kernel, documents } = setup();
    const store = createStore({
      [CHAPTER_B]: { content: "# 夜雨", encoding: "GBK", newline: "crlf" },
    });
    documents.attachVault("/vault", store);
    await documents.open(CHAPTER_B, { title: "第2章 夜雨" });
    documents.updateContent(CHAPTER_B, "# 夜雨改");
    expect(await documents.save(CHAPTER_B)).toBe(false);
    store.files[CHAPTER_B] = {
      content: "外部改过的夜雨",
      encoding: "GBK",
      newline: "crlf",
      mtimeMs: 5000,
    };

    await documents.applyExternalChanges([{ relPath: CHAPTER_B, kind: "modified" }]);

    // The text is not reloaded and the question is not answered on the user's behalf.
    expect(documents.getText(CHAPTER_B)).toBe("# 夜雨改");
    expect(statusOf(documents.snapshot().tabs, CHAPTER_B)).toMatchObject({
      saveState: "error",
      conflict: true,
      pending: "normalize",
    });
    expect(store.saved).toHaveLength(0);
    await kernel.dispose();
  });
});
