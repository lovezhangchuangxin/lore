import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

import { deleteConfirmOptions, documentTarget } from "../src/workbench/actions";
import { chapter, original, start } from "./workbench-ipc";

it.each(["before", "after"] as const)(
  "refuses deleting a document whose closed path was replaced by a directory %s source_token",
  async (when) => {
    const { store, root, trace } = await start();
    const target = documentTarget(
      store.tree.value!.documents.find((entry) => entry.relPath === original)!,
    );
    const path = join(root, original);
    const child = join(path, "不应删除的书稿.md");
    function replace() {
      renameSync(path, join(root, "移开的原件.md"));
      mkdirSync(path);
      writeFileSync(child, "这份稿件不属于原文档。");
    }
    if (when === "before") replace();
    const operation = await store.prepareEntry(target.relPath, "delete");
    const dialog = deleteConfirmOptions(target);
    expect(dialog.title).toBe("删除文档");
    if (when === "after") replace();
    const outcome = await (operation ? operation.apply() : false);
    expect(outcome).toBe(false);
    expect(existsSync(child)).toBe(true);
    expect(readFileSync(child, "utf8")).toBe("这份稿件不属于原文档。");
    expect(trace).toContain("source_token");
    expect(store.errorMessage.value).toMatch(/无法核对|身份|标题|文稿范围|核对/u);
  },
);

it.each(["chapter-only", "whole-book", "whole-vault"] as const)(
  "keeps the local edit recoverable and allows an explicit overwrite after a %s replacement",
  async (mode) => {
    const { store, docs, root } = await start();
    vi.useFakeTimers();
    expect(await store.openEntry(chapter, chapter)).toBe(true);
    docs.updateContent(chapter, "原书的未公开文字");
    if (mode === "chapter-only") {
      renameSync(join(root, chapter), join(root, "旧稿件副本.md"));
    } else {
      if (mode === "whole-book") renameSync(join(root, "样书"), root + "-oldbook");
      else renameSync(root, root + "-old");
      mkdirSync(join(root, "样书/.lore"), { recursive: true });
      mkdirSync(join(root, "样书/正文"));
      writeFileSync(
        join(root, "样书/.lore/book.json"),
        JSON.stringify({ version: 1, title: "另一部书" }),
      );
    }
    await vi.advanceTimersByTimeAsync(2500);
    const { entries } = await store.listDrafts();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.location.startsWith(join(root, "样书/.lore/recovery"))).toBe(true);
    expect((await store.inspectDraft(entries[0]!.id)).content).toBe("原书的未公开文字");
    expect(await docs.save(chapter, { overwrite: true })).toBe(true);
    expect(readFileSync(join(root, chapter), "utf8")).toBe("原书的未公开文字");
  },
);
