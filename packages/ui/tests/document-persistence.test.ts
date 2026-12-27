import {
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

import {
  chapter,
  dropReply,
  fixedTime,
  injectCleanupWarning,
  original,
  replaceAtFixedTime,
  start,
  warning,
} from "./workbench-ipc";

it.each([false, true])(
  "waits for IME composition on a foreground refresh (new input: %s)",
  async (typed) => {
    const { store, docs, root, holdReply, startComposition, endComposition, read, writes } =
      await start();
    vi.useFakeTimers();
    expect(await store.openEntry(original, original)).toBe(true);
    writeFileSync(join(root, original), "同步盘更新");
    const gate = holdReply("open_file");
    document.dispatchEvent(new Event("visibilitychange"));
    await gate.ready;
    startComposition();
    gate.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.docFor(original)).toBe("第一份正文。");
    if (typed) docs.updateContent(original, "输入法刚刚提交的汉字");
    endComposition();
    await vi.advanceTimersByTimeAsync(2500);
    expect(store.docFor(original)).toBe(typed ? "输入法刚刚提交的汉字" : "同步盘更新");
    expect(store.activeTab.value?.conflict).toBe(typed);
    expect(read(original)).toBe("同步盘更新");
    expect(writes()).toEqual([]);
  },
);

it("a late read from one vault cannot replace a same-name edit in another", async () => {
  const { store, bridge, docs, other, holdReply, read, writes } = await start();
  const gate = holdReply("open_file");
  const old = store.openEntry(original, original);
  await gate.ready;
  bridge.pickVaultFolder = async () => other;
  await store.chooseVault();
  expect(await store.openEntry(original, original)).toBe(true);
  expect(store.docFor(original)).toBe("另一书库。");
  docs.updateContent(original, "编辑第二份。");
  gate.resume();
  expect(await old).toBe(false);
  expect(store.docFor(original)).toBe("编辑第二份。");
  expect(await docs.save(original)).toBe(true);
  expect(writes()).toEqual(["save_file"]);
  expect(read(original)).toBe("第一份正文。");
  expect(readFileSync(join(other, original), "utf8")).toBe("编辑第二份。");
});

it("checks a second save against the committed version when edits continue during IPC", async () => {
  const { store, docs, read, holdReply, writes } = await start();
  expect(await store.openEntry(original, original)).toBe(true);
  const gate = holdReply("save_file");
  docs.updateContent(original, "已发出");
  const first = docs.save(original);
  await gate.ready;
  expect(read(original)).toBe("已发出");
  docs.updateContent(original, "等待期间的新输入");
  gate.resume();
  expect(await first).toBe(true);
  expect(read(original)).toBe("等待期间的新输入");
  expect(store.activeTab.value?.saveState).toBe("saved");
  expect(writes()).toEqual(["save_file", "save_file"]);
});

it("keeps a save committed when the host reports a cleanup warning", async () => {
  const { store, docs, hooks, read, writes } = await start();
  expect(await store.openEntry(original, original)).toBe(true);
  hooks.set("save_file", injectCleanupWarning);
  docs.updateContent(original, "提交成功，清理失败");
  expect(await docs.save(original)).toBe(true);
  expect(store.activeTab.value).toMatchObject({
    saveState: "saved",
    unconfirmed: false,
    saveError: null,
    hasUnsaved: false,
  });
  expect(store.activeTab.value?.recoveryError).toContain(warning);
  expect((await docs.flushAll("exit")).ok).toBe(true);
  expect(writes()).toEqual(["save_file"]);
  expect(read(original)).toBe("提交成功，清理失败");
});

it("keeps both versions after a real save conflict, including through exit and vault switch", async () => {
  const { store, bridge, docs, root, other, read, writes } = await start();
  vi.useFakeTimers();
  expect(await store.openEntry(original, original)).toBe(true);
  docs.updateContent(original, "本地修改");
  writeFileSync(join(root, original), "外部写入\r\n");
  await vi.advanceTimersByTimeAsync(2500);
  expect(store.activeTab.value).toMatchObject({
    conflict: true,
    unconfirmed: false,
    saveState: "error",
  });
  expect((await docs.flushAll("exit")).ok).toBe(false);
  bridge.pickVaultFolder = async () => other;
  await store.chooseVault();
  expect(store.vaultPath.value).toBe(root);
  expect(store.docFor(original)).toBe("本地修改");
  expect(read(original)).toBe("外部写入\r\n");
  expect(writes()).toEqual(["save_file"]);
  const { entries } = await store.listDrafts();
  expect(entries).toMatchObject([{ relPath: original, state: "changed" }]);
  expect(await store.inspectDraft(entries[0]!.id)).toMatchObject({ content: "本地修改" });
  await vi.advanceTimersByTimeAsync(0);
  expect(await docs.save(original, { overwrite: true })).toBe(true);
  expect(read(original)).toBe("本地修改");
  expect(writes()).toEqual(["save_file", "save_file"]);
});

it("checks file identity before saving when a same-name replacement preserves the timestamp", async () => {
  const { store, docs, root, read, writes } = await start();
  utimesSync(join(root, original), fixedTime, fixedTime);
  expect(await store.openEntry(original, original)).toBe(true);
  const external = replaceAtFixedTime(root, original);
  docs.updateContent(original, "本次输入");
  expect(await docs.save(original)).toBe(false);
  expect(store.activeTab.value).toMatchObject({ conflict: true, unconfirmed: false });
  expect(store.docFor(original)).toBe("本次输入");
  expect(read(original)).toBe(external);
  expect(writes()).toEqual(["save_file"]);
  expect(await docs.save(original, { overwrite: true })).toBe(false);
  expect(read(original)).toBe(external);
  expect(store.docFor(original)).toBe("本次输入");
  expect(store.activeTab.value?.hasUnsaved).toBe(true);
});

it("allows explicit recreation after deletion with only drafts owned by this version", async () => {
  const { store, docs, root, read, writes } = await start();
  vi.useFakeTimers();
  expect(await store.openEntry(original, original)).toBe(true);
  docs.updateContent(original, "删除前尚未保存的编辑");
  await vi.advanceTimersByTimeAsync(500);
  unlinkSync(join(root, original));
  expect(await docs.save(original)).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(store.activeTab.value?.conflict).toBe(true);
  expect(existsSync(join(root, original))).toBe(false);
  expect((await store.listDrafts()).entries).toMatchObject([
    { relPath: original, state: "orphan" },
  ]);
  expect(await docs.save(original, { overwrite: true })).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(read(original)).toBe("删除前尚未保存的编辑");
  expect((await store.listDrafts()).entries).toEqual([]);
  expect(writes()).toEqual(["save_file", "save_file"]);
});

it("cannot recreate a missing parent directory with overwrite approval", async () => {
  const { store, docs, root, read } = await start();
  expect(await store.openEntry(chapter, chapter)).toBe(true);
  renameSync(join(root, "样书/正文"), join(root, "样书/外部移走"));
  docs.updateContent(chapter, "内存里的编辑");
  expect(await docs.save(chapter)).toBe(false);
  expect(await docs.save(chapter, { overwrite: true })).toBe(false);
  expect(existsSync(join(root, "样书/正文"))).toBe(false);
  expect(read("样书/外部移走/原章.md")).toBe("# 原章\n正文。\n");
  expect(store.docFor(chapter)).toBe("内存里的编辑");
});

it("keeps original BOM and CRLF bytes until the writer confirms normalization", async () => {
  const { store, docs, root, read, writes } = await start();
  const bytes = "\uFEFF保留首行\r\n第二行\r\n";
  writeFileSync(join(root, original), bytes);
  expect(await store.openEntry(original, original)).toBe(true);
  expect(store.activeTab.value).toMatchObject({
    bom: true,
    newline: "crlf",
    needsNormalization: true,
  });
  expect(store.docFor(original)).toBe("保留首行\n第二行\n");
  docs.updateContent(original, "保留首行\n新的输入\n");
  expect(await docs.save(original)).toBe(false);
  expect(store.normalizePrompt.value?.id).toBe(original);
  expect(read(original)).toBe(bytes);
  expect(writes()).toEqual([]);
  expect(await docs.acceptNormalization(original)).toBe(true);
  expect(read(original)).toBe("保留首行\n新的输入\n");
  expect(writes()).toEqual(["save_file"]);
  expect(store.activeTab.value).toMatchObject({
    bom: false,
    newline: "lf",
    needsNormalization: false,
  });
});

it.each(["lost", "malformed"])(
  "requires review after a %s save receipt, including through exit and rescan",
  async (fault) => {
    const { store, hooks, docs, read, writes, trace } = await start();
    vi.useFakeTimers();
    expect(await store.openEntry(original, original)).toBe(true);
    hooks.set(
      "save_file",
      fault === "lost"
        ? dropReply
        : (run) => {
            const response = run() as object;
            return { ...response, result: { status: "committed", value: { mtimeMs: 42 } } };
          },
    );
    docs.updateContent(original, "回执丢失前的文字");
    expect(await docs.save(original)).toBe(false);
    expect(read(original)).toBe("回执丢失前的文字");
    expect(store.activeTab.value).toMatchObject({
      unconfirmed: true,
      hasUnsaved: true,
      saveState: "error",
    });
    docs.updateContent(original, "继续输入");
    store.rescanVault();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await docs.retry(original)).toBe(false);
    expect((await docs.flushAll("exit")).ok).toBe(false);
    expect(store.activeTab.value?.unconfirmed).toBe(true);
    expect(store.docFor(original)).toBe("继续输入");
    expect(read(original)).toBe("回执丢失前的文字");
    expect(writes()).toEqual(["save_file"]);
    expect(trace).toContain("write_recovery");
    const drafts = (await store.listDrafts()).entries;
    expect(drafts).toHaveLength(2);
    const texts = await Promise.all(
      drafts.map(async ({ id }) => (await store.inspectDraft(id)).content),
    );
    expect(texts.toSorted()).toEqual(["回执丢失前的文字", "继续输入"]);
    await docs.reload(original);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.activeTab.value).toMatchObject({ unconfirmed: false, hasUnsaved: false });
    expect(store.docFor(original)).toBe("回执丢失前的文字");
    expect(writes()).toEqual(["save_file"]);
    const retained = (await store.listDrafts()).entries;
    expect(retained.map(({ id }) => id).toSorted()).toEqual(drafts.map(({ id }) => id).toSorted());
    for (const [index, entry] of drafts.entries()) {
      const title = "保全副本" + index;
      const bytes = readFileSync(entry.location);
      expect((await store.inspectDraft(entry.id)).content).toBe(texts[index]);
      expect(await store.saveDraftAs(entry.id, title)).toBe(true);
      expect(read(title + ".md")).toBe(texts[index]);
      expect(readFileSync(entry.location)).toEqual(bytes);
    }
    expect(read(original)).toBe("回执丢失前的文字");
  },
);
