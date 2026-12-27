import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { chapter, original, start } from "./workbench-ipc";

it.each(["truncated", "equal length", "old frame"])(
  "refuses a %s response before creating an editable tab",
  async (fault) => {
    const { store, docs, hooks, read, writes } = await start();
    vi.useFakeTimers();
    const before = read(original);
    let old: unknown;
    if (fault === "old frame") {
      hooks.set("open_file", (run) => (old = run()));
      expect(await store.openEntry(original, original)).toBe(true);
      await docs.close(original);
    }
    hooks.set("open_file", (run) => {
      const frame = run() as number[];
      if (fault === "truncated") return frame.slice(0, -6);
      if (fault === "old frame") return old;
      frame.splice(-3, 3, ...new TextEncoder().encode("字"));
      return frame;
    });
    expect(await store.openEntry(original, original)).toBe(false);
    expect(store.tabs.value).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(writes()).toEqual([]);
    expect(read(original)).toBe(before);
  },
);

it.each(["stale", "wrong hash", "wrong target"])(
  "retains edits and refuses to acknowledge a %s save reply",
  async (fault) => {
    const { store, docs, hooks, read } = await start();
    vi.useFakeTimers();
    expect(await store.openEntry(original, original)).toBe(true);
    let first: unknown;
    hooks.set("save_file", (run) => (first = run()));
    docs.updateContent(original, "第一次提交");
    expect(await docs.save(original)).toBe(true);
    hooks.set("save_file", (run) => {
      if (fault === "stale") return first;
      const response = run() as {
        relPath: string;
        result: { value: { version: { hash: string } } };
      };
      if (fault === "wrong target") response.relPath = chapter;
      else response.result.value.version.hash = "b".repeat(64);
      return response;
    });
    const text = "第二次提交，只有这里有本句。";
    docs.updateContent(original, text);
    await vi.advanceTimersByTimeAsync(2500);
    expect(read(original)).toBe(fault === "stale" ? "第一次提交" : text);
    expect(store.docFor(original)).toBe(text);
    expect(store.activeTab.value).toMatchObject({
      unconfirmed: true,
      hasUnsaved: true,
      saveState: "error",
    });
    expect((await docs.flushAll("exit")).ok).toBe(false);
    const drafts = await store.listDrafts();
    expect(drafts.entries.length).toBeGreaterThan(0);
    expect((await store.inspectDraft(drafts.entries[0]!.id)).content).toBe(text);
  },
);

it("ignores a real earlier commit for the same import and does not replay it", async () => {
  const { hooks, store, source, read, writes } = await start();
  let first: unknown;
  hooks.set("mutate_vault", (run) => (first = run()));
  expect(await store.importDocument(source, null, null)).toBe(true);
  hooks.set("mutate_vault", () => first);
  expect(await store.importDocument(source, null, null)).toBe(false);
  expect(store.operationUncertain.value).toBe(true);
  expect(store.lastCreatedPath.value).toBeNull();
  expect(await store.importDocument(source, null, null)).toBe(false);
  expect(writes()).toEqual(["mutate_vault", "mutate_vault"]);
  expect(read("来稿.md")).toContain("来信");
});

it.each(["missing", "replaced", "preservation failed"])(
  "keeps the last edit if the owned chapter draft is %s before accepting an external replacement",
  async (fault) => {
    const { store, docs, root, hooks } = await start();
    vi.useFakeTimers();
    expect(await store.openEntry(chapter, chapter)).toBe(true);
    const content = "最新编辑";
    docs.updateContent(chapter, content);
    await vi.advanceTimersByTimeAsync(500);
    const owned = (await store.listDrafts()).entries[0]!;
    if (fault === "replaced") writeFileSync(owned.location, "未知原件");
    else unlinkSync(owned.location);
    const foreign = join(root, "同步盘书稿.md");
    writeFileSync(foreign, "别的书稿");
    renameSync(foreign, join(root, chapter));
    await docs.applyExternalChanges([{ relPath: chapter, kind: "modified" }]);
    await vi.advanceTimersByTimeAsync(0);
    if (fault === "preservation failed") {
      hooks.set("write_recovery", () => {
        throw new Error("no room");
      });
      await expect(docs.reload(chapter)).rejects.toThrow();
      expect(store.docFor(chapter)).toBe(content);
      expect(store.activeTab.value?.hasUnsaved).toBe(true);
      expect((await docs.flushAll("exit")).ok).toBe(false);
    } else {
      await docs.reload(chapter);
      await vi.advanceTimersByTimeAsync(0);
      expect(store.docFor(chapter)).toBe("别的书稿");
      const drafts = (await store.listDrafts()).entries;
      const saved = drafts.find((entry) => entry.id !== owned.id && entry.state === "changed");
      expect(saved).toBeDefined();
      expect((await store.inspectDraft(saved!.id)).content).toBe(content);
      if (fault === "replaced") expect(readFileSync(owned.location, "utf8")).toBe("未知原件");
    }
  },
);
