import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  chapter,
  draft,
  original,
  replaceAtFixedTime,
  snapshot,
  start,
  writeDraft,
} from "./workbench-ipc";

describe.each([original, chapter])("recovery across restarts · %s", (rel) => {
  it("keeps the restored text recoverable until autosave succeeds", async () => {
    const { attach, read, writes, trace } = await writeDraft(rel);
    const { store, close } = await attach();
    expect(store.recoveryPrompt.value?.recovery?.content).toBe(draft);
    expect((await store.listDrafts()).entries).toMatchObject([{ relPath: rel, state: "matching" }]);
    store.restoreRecovery(rel);
    expect(store.docFor(rel)).toBe(draft);
    expect(store.activeTab.value?.hasUnsaved).toBe(true);
    expect(writes()).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    const { entries } = await store.listDrafts();
    expect(entries).toMatchObject([{ relPath: rel, state: "matching" }]);
    expect(await store.inspectDraft(entries[0]!.id)).toMatchObject({ content: draft });
    expect(writes()).toEqual([]);
    await vi.advanceTimersByTimeAsync(2500);
    expect(read(rel)).toBe(draft);
    expect(store.activeTab.value).toMatchObject({ saveState: "saved", recoveryError: null });
    expect(writes()).toEqual(["save_file"]);
    expect(trace).toContain("clear_recovery");
    expect((await store.listDrafts()).entries).toEqual([]);
    await close();
    const next = await attach();
    expect(next.store.recoveryPrompt.value).toBeNull();
    expect(next.store.docFor(rel)).toBe(draft);
  });

  it("refuses reuse after deletion, offers a preview and publishes a separate copy", async () => {
    const { root, read, attach, file, bytes, trace } = await writeDraft(rel);
    const { store } = await attach();
    expect(store.recoveryPrompt.value?.recovery?.content).toBe(draft);
    store.dismissRecovery(rel);
    const removing = await store.prepareEntry(rel, "delete");
    expect(removing).not.toBeNull();
    expect(await removing!.apply()).toBe(true);
    expect(existsSync(join(root, rel))).toBe(false);
    expect(readFileSync(file)).toEqual(bytes);
    const { entries } = await store.listDrafts();
    expect(entries).toMatchObject([{ relPath: rel, state: "orphan" }]);
    const id = entries[0]!.id;
    expect(await store.inspectDraft(id)).toMatchObject({ content: draft });
    const recreated =
      rel === chapter
        ? await store.createChapter("样书", "原章", null)
        : await store.createDocument(null, "旧稿");
    expect(recreated).toBe(false);
    expect(store.errorMessage.value).toContain("恢复");
    expect(existsSync(join(root, rel))).toBe(false);
    expect(await store.saveDraftAs(id, "抢救稿")).toBe(true);
    expect(read("抢救稿.md")).toBe(draft);
    expect(store.recoveryPrompt.value).toBeNull();
    expect(readFileSync(file)).toEqual(bytes);
    expect(trace).not.toContain("clear_recovery");
    expect((await store.listDrafts()).entries).toEqual(entries);
  });

  it("moves the association on rename and leaves the old name reusable", async () => {
    const { attach, root, read, body, trace } = await writeDraft(rel);
    const { store } = await attach();
    const renamed = rel === chapter ? "样书/正文/新版.md" : "新版.md";
    const renaming = await store.prepareEntry(rel, "rename");
    expect(renaming).not.toBeNull();
    expect(await renaming!.apply("新版")).toBe(true);
    expect(read(renamed)).toBe(body);
    expect(existsSync(join(root, rel))).toBe(false);
    expect(store.activeId.value).toBe(renamed);
    expect(store.recoveryPrompt.value?.recovery?.content).toBe(draft);
    expect((await store.listDrafts()).entries).toMatchObject([
      { relPath: renamed, state: "matching" },
    ]);
    const recreated =
      rel === chapter
        ? await store.createChapter("样书", "原章", null)
        : await store.createDocument(null, "旧稿");
    expect(recreated).toBe(true);
    expect(store.activeId.value).toBe(rel);
    expect(store.recoveryPrompt.value).toBeNull();
    expect(trace).not.toContain("clear_recovery");
  });

  it("never attaches a draft to an external replacement, even with matching bytes and time on Unix", async () => {
    const { root, attach, file, bytes } = await writeDraft(rel);
    const external = replaceAtFixedTime(root, rel);
    const { store } = await attach();
    expect(store.docFor(rel)).toBe(external);
    expect(store.activeTab.value?.recoveryError).toContain("核对");
    expect(store.recoveryPrompt.value).toBeNull();
    store.restoreRecovery(rel);
    expect(store.docFor(rel)).toBe(external);
    const { entries } = await store.listDrafts();
    expect(entries).toMatchObject([{ relPath: rel, state: "changed" }]);
    expect(await store.inspectDraft(entries[0]!.id)).toMatchObject({ content: draft });
    expect(readFileSync(file)).toEqual(bytes);
  });

  it("preserves unfamiliar records, even if one replaces a record pending cleanup", async () => {
    const { root, file, attach, read, hooks } = await writeDraft(rel);
    const { store, docs } = await attach();
    const { entries } = await store.listDrafts();
    expect(entries).toMatchObject([{ state: "matching" }]);
    const old = entries[0]!.id;
    const future = Buffer.from('{"version":9999,"content":"以后版本"}\r\n');
    hooks.set("clear_recovery", (run) => {
      writeFileSync(file, future);
      return run();
    });
    store.discardRecovery(rel);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.activeTab.value?.recoveryError).toContain("清理");
    docs.updateContent(rel, "另外一次修改");
    await vi.advanceTimersByTimeAsync(2500);
    expect(read(rel)).toBe("另外一次修改");
    expect(store.activeTab.value?.saveState).toBe("saved");
    expect((await store.listDrafts()).entries).toMatchObject([{ state: "unknown" }]);
    expect(await store.saveDraftAs(old, "不应生成")).toBe(false);
    expect(existsSync(join(root, "不应生成.md"))).toBe(false);
    const removing = await store.prepareEntry(rel, "delete");
    expect(removing ? await removing.apply() : false).toBe(false);
    expect(read(rel)).toBe("另外一次修改");
    expect(readFileSync(file)).toEqual(future);
    unlinkSync(join(root, rel));
    docs.updateContent(rel, "已删除文档的后续输入");
    expect(await docs.save(rel, { overwrite: true })).toBe(false);
    expect(existsSync(join(root, rel))).toBe(false);
    expect(readFileSync(file)).toEqual(future);
  });
});

it("checks the normalized import and rename targets against a draft, including automatic suffixes", async () => {
  const { root, data, file, bytes, attach, source, read } = await writeDraft("来稿.md");
  unlinkSync(join(root, "来稿.md"));
  writeFileSync(join(root, "来稿 (2).md"), "另一份原件");
  const { store } = await attach();
  const before = snapshot(root);
  const previous = snapshot(data);
  expect(await store.importDocument(source, null, " 来稿 ")).toBe(false);
  const renaming = await store.prepareEntry(original, "rename");
  expect(renaming ? await renaming.apply(" 来稿.md") : false).toBe(false);
  expect(snapshot(root)).toEqual(before);
  expect(snapshot(data)).toEqual(previous);
  expect(await store.importDocument(source, null, null)).toBe(true);
  expect(store.activeId.value).toBe("来稿 (3).md");
  expect(store.recoveryPrompt.value).toBeNull();
  expect(existsSync(join(root, "来稿.md"))).toBe(false);
  expect(read("来稿 (2).md")).toBe("另一份原件");
  expect(read("来稿 (3).md")).toBe("第1章 来信\n第二段。");
  expect(readFileSync(file)).toEqual(bytes);
});

it("does not release an undecided draft while saving a new edit", async () => {
  const { attach, file, bytes, read, trace } = await writeDraft(original);
  const { store, docs, close } = await attach();
  store.dismissRecovery(original);
  docs.updateContent(original, "新的编辑");
  await vi.advanceTimersByTimeAsync(2500);
  expect(read(original)).toBe("新的编辑");
  expect(trace).toContain("clear_recovery");
  expect(readFileSync(file)).toEqual(bytes);
  const { entries } = await store.listDrafts();
  expect(entries).toMatchObject([{ relPath: original, state: "changed" }]);
  expect(await store.inspectDraft(entries[0]!.id)).toMatchObject({ content: draft });
  await close();
  const next = await attach();
  expect(next.store.recoveryPrompt.value).toBeNull();
  expect(next.store.docFor(original)).toBe("新的编辑");
});

it("deletes a verified stale draft and then releases the deleted name", async () => {
  const { root, attach, file, bytes, read } = await writeDraft(original);
  const { store, docs } = await attach();
  const staleId = (await store.listDrafts()).entries[0]!.id;
  store.dismissRecovery(original);
  docs.updateContent(original, "新版本");
  await vi.advanceTimersByTimeAsync(2500);
  expect(read(original)).toBe("新版本");
  expect((await store.listDrafts()).entries).toMatchObject([{ id: staleId, state: "changed" }]);
  unlinkSync(join(root, original));
  docs.updateContent(original, "准备重建的正文");
  expect(await docs.save(original)).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(await docs.save(original, { overwrite: true })).toBe(false);
  expect(existsSync(join(root, original))).toBe(false);
  expect(store.docFor(original)).toBe("准备重建的正文");
  expect(readFileSync(file)).toEqual(bytes);
  expect((await store.listDrafts()).entries).toContainEqual(
    expect.objectContaining({ id: staleId, state: "orphan" }),
  );

  expect(
    await store.discardDraft(
      staleId,
      (await store.listDrafts()).entries.find((entry) => entry.id === staleId)!.relPath,
    ),
  ).toBe(true);
  expect((await store.listDrafts()).entries.some((entry) => entry.id === staleId)).toBe(false);
  expect(await docs.save(original, { overwrite: true })).toBe(true);
  expect(read(original)).toBe("准备重建的正文");
  expect((await store.listDrafts()).entries).toEqual([]);
});

it("saves the whole record independently of a truncated Unicode preview", async () => {
  const text = "月🌕".repeat(5000) + "\n全文完。";
  const { attach, read, file, bytes } = await writeDraft(original, text);
  const { store } = await attach();
  const { entries } = await store.listDrafts();
  const id = entries[0]!.id;
  expect(await store.inspectDraft(id)).toMatchObject({
    content: "月🌕".repeat(4096),
    truncated: true,
  });
  expect(await store.saveDraftAs(id, "长稿")).toBe(true);
  expect(read("长稿.md")).toBe(text);
  expect(readFileSync(file)).toEqual(bytes);
});

it("never clears an unacknowledged draft when a later edit is saved", async () => {
  const { store, docs, hooks, trace, read } = await start();
  vi.useFakeTimers();
  expect(await store.openEntry(original, original)).toBe(true);
  hooks.set("write_recovery", (run) => {
    run();
    throw new Error("draft receipt lost");
  });
  docs.updateContent(original, "回执丢失的草稿");
  await vi.advanceTimersByTimeAsync(500);
  expect(store.activeTab.value?.recoveryError).toContain("恢复");
  const { entries } = await store.listDrafts();
  expect(entries).toMatchObject([{ relPath: original, state: "matching" }]);
  const id = entries[0]!.id;
  docs.updateContent(original, "另一次输入");
  await vi.advanceTimersByTimeAsync(2500);
  expect(read(original)).toBe("另一次输入");
  expect(trace.filter((cmd) => cmd === "clear_recovery")).toHaveLength(1);
  expect((await store.listDrafts()).entries).toMatchObject([{ id, state: "changed" }]);
  expect(await store.inspectDraft(id)).toMatchObject({ content: "回执丢失的草稿" });
});

it("requires review when the same book and chapter move to a different registered vault", async () => {
  const { root, other, attach, body, bytes, file, trace } = await writeDraft(chapter);
  // A same-volume move deliberately preserves the document and draft object keys.
  renameSync(join(root, "样书"), join(other, "样书"));
  const { store } = await attach(other);
  expect(await store.openEntry(chapter, "原章")).toBe(true);
  expect(store.activeTab.value?.recoveryError).toContain("核对");
  expect(store.recoveryPrompt.value).toBeNull();
  expect((await store.listDrafts()).entries).toMatchObject([
    { relPath: chapter, state: "unverified" },
  ]);
  store.restoreRecovery(chapter);
  store.discardRecovery(chapter);
  await vi.advanceTimersByTimeAsync(2500);
  expect(store.docFor(chapter)).toBe(body);
  expect(readFileSync(join(other, chapter), "utf8")).toBe(body);
  expect(readFileSync(file.replace(root, other))).toEqual(bytes);
  expect(trace).not.toContain("clear_recovery");
});

it.each(["list_drafts", "inspect_draft"])(
  "does not present stale %s results to a new attachment of the same path",
  async (command) => {
    const { root, other, attach, file, bytes, holdReply, writes } = await writeDraft(original);
    const { store, bridge } = await attach();
    const { entries } = await store.listDrafts();
    const gate = holdReply(command);
    const pending =
      command === "list_drafts" ? store.listDrafts() : store.inspectDraft(entries[0]!.id);
    await gate.ready;
    for (const path of [other, root]) {
      bridge.pickVaultFolder = async () => path;
      await store.chooseVault();
      expect(store.vaultPath.value).toBe(path);
    }
    gate.resume();
    await expect(pending).rejects.toThrow("书库已切换");
    expect(store.recoveryPrompt.value?.recovery?.content).toBe(draft);
    expect(readFileSync(file)).toEqual(bytes);
    expect(writes()).toEqual([]);
  },
);

it("withdraws a chapter draft when a missing book marker changes the editor kind", async () => {
  const { root, attach, body, bytes, file, trace } = await writeDraft(chapter);
  unlinkSync(join(root, "样书/.lore/book.json"));
  const { store } = await attach();
  expect(await store.openEntry(chapter, "原章")).toBe(true);
  expect(store.activeTab.value?.kind).toBe("document");
  expect(store.recoveryPrompt.value).toBeNull();
  expect(store.activeTab.value?.recoveryError).toContain("核对");
  expect((await store.listDrafts()).entries).toMatchObject([
    { relPath: chapter, state: "unverified" },
  ]);
  store.restoreRecovery(chapter);
  store.discardRecovery(chapter);
  await vi.advanceTimersByTimeAsync(2500);
  expect(store.docFor(chapter)).toBe(body);
  expect(readFileSync(file)).toEqual(bytes);
  expect(trace).not.toContain("clear_recovery");
});

it("does not grant a fallback registration authority over old drafts or vacant names", async () => {
  const { root, data, attach, read, file, bytes } = await writeDraft(original);
  const config = join(data, "config.json");
  const future = Buffer.from('{"version":9999}\r\n');
  writeFileSync(config, future);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  const { store, docs } = await attach();
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    "[lore:workbench] failed to register vault",
    expect.objectContaining({ code: "unsupported-format" }),
  );
  expect(store.errorMessage.value).toContain("注册失败");
  expect(store.recoveryPrompt.value).toBeNull();
  expect(await store.createDocument(null, "新文档")).toBe(false);
  expect(existsSync(join(root, "新文档.md"))).toBe(false);
  docs.updateContent(original, "核过版本的正文");
  expect(await docs.save(original)).toBe(true);
  expect(read(original)).toBe("核过版本的正文");
  expect(readFileSync(config)).toEqual(future);
  expect(readFileSync(file)).toEqual(bytes);
});

it("discovers an unknown rename plan on restart without replaying it or adopting a draft", async () => {
  const { data, root, attach, bytes, writes, trace } = await writeDraft(original);
  const directory = join(data, "rename", JSON.parse(bytes.toString()).vaultId);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "plan.json"), '{"format":"lore.local.rename","version":999}');
  const before = snapshot(root);
  const records = snapshot(data);
  const { store } = await attach();
  expect(trace).toContain("pending_rename");
  expect(writes()).toEqual([]);
  expect(store.recoveryPrompt.value).toBeNull();
  const { entries } = await store.listDrafts();
  expect(entries).toMatchObject([{ relPath: original, state: "unverified" }]);
  expect(await store.inspectDraft(entries[0]!.id)).toMatchObject({ content: draft });
  expect(await store.createDirectory(null, "不能新建")).toBe(false);
  expect(trace).not.toContain("reconcile_rename");
  expect(trace).not.toContain("clear_recovery");
  expect(snapshot(root)).toEqual(before);
  expect(snapshot(data)).toEqual(records);
});

it("refuses recursive deletion of a book containing unrecognized marker data", async () => {
  const { root, store } = await start();
  const marker = join(root, "样书/.lore/book.json");
  writeFileSync(marker, '{"version":1,"title":"样书","future":{"未同步":"资料"}}\n');
  const before = snapshot(root);
  const removing = await store.prepareEntry("样书", "delete");
  expect(removing ? await removing.apply() : false).toBe(false);
  expect(store.errorMessage.value).toContain("核对");
  expect(snapshot(root)).toEqual(before);
});

it.each(["array baseline", "negative timestamp"])(
  "preserves a malformed draft with %s",
  async (fault) => {
    const { attach, file, bytes, body, trace } = await writeDraft(original);
    const record = JSON.parse(bytes.toString());
    if (fault === "array baseline") record.baseline = Object.values(record.baseline);
    else record.savedAtMs = -1;
    const malformed = Buffer.from(JSON.stringify(record));
    writeFileSync(file, malformed);
    const { store } = await attach();
    expect(store.docFor(original)).toBe(body);
    expect(store.recoveryPrompt.value).toBeNull();
    expect(store.activeTab.value?.recoveryError).toContain("保留");
    expect((await store.listDrafts()).entries).toMatchObject([{ state: "unknown" }]);
    store.discardRecovery(original);
    await vi.advanceTimersByTimeAsync(0);
    expect(trace).not.toContain("clear_recovery");
    expect(readFileSync(file)).toEqual(malformed);
  },
);
