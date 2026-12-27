import { spawnSync } from "node:child_process";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, expect, it, vi } from "vitest";

import { cargoExecutable, chapter, original, start, writeDraft } from "./workbench-ipc";

let child: string;
const renamed = "新稿.md";

beforeAll(() => {
  child = cargoExecutable("lore_vault");
}, 300_000);

function interrupt(root: string, at = "after-move-1", resume = false) {
  const result = spawnSync(child, ["--exact", "journal::tests::restart_matrix", "--nocapture"], {
    encoding: "utf8",
    env: {
      ...process.env,
      TMPDIR: dirname(dirname(root)),
      LORE_TEST_RENAME_ROOT: dirname(root),
      LORE_TEST_RENAME_SOURCE: original,
      LORE_TEST_RENAME_NAME: renamed,
      LORE_TEST_RENAME_RESUME: resume ? "yes" : "no",
      LORE_TEST_RENAME_INTERRUPT: at,
    },
  });
  expect(result.status, result.stdout + result.stderr).toBe(77);
}

function reviewMarker(): string | null {
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith("lore.write-review.")) return key;
  }
  return null;
}

it.each([false, true])(
  "exports a full draft while an unresolvable rename is pending (sticky marker: %s)",
  async (sticky) => {
    const body = "甲".repeat(8200) + "结尾";
    const fixture = await writeDraft(original, body);
    const { root, hooks, attach, trace } = fixture;
    if (sticky) {
      const session = await attach();
      session.store.dismissRecovery(original);
      const operation = await session.store.prepareEntry(original, "rename");
      expect(operation).not.toBeNull();
      hooks.set("mutate_vault", () => {
        interrupt(root);
        throw new Error("process stopped");
      });
      expect(await operation!.apply("新稿")).toBe(false);
      await session.close();
    } else interrupt(root);
    writeFileSync(join(root, "新稿.md"), "同步盘的其他稿件。");
    const { store } = await attach();
    const pending = store.pendingRename.value;
    expect(pending?.token).toBeNull();
    expect(pending).toMatchObject({ from: original, to: renamed });
    const { entries } = await store.listDrafts();
    expect(entries.length).toBeGreaterThan(0);
    const id = entries[0]!.id;
    const preview = await store.inspectDraft(id);
    expect(preview.truncated).toBe(true);
    const markerKey = reviewMarker();
    const markerBefore = markerKey ? localStorage.getItem(markerKey) : null;
    expect(markerBefore !== null).toBe(sticky);
    expect(await store.acknowledgeUncertain()).toBe(false);
    trace.length = 0;
    expect(await store.saveDraftAs(id, "另存的完整稿")).toBe(true);
    expect(readFileSync(join(root, "另存的完整稿.md"), "utf8")).toBe(body);
    if (sticky) {
      expect(reviewMarker()).toBe(markerKey);
      expect(localStorage.getItem(markerKey!)).toBe(markerBefore);
      expect(store.operationUncertain.value).toBe(true);
    } else {
      expect(reviewMarker()).toBeNull();
    }
    expect((await store.listDrafts()).entries.some((entry) => entry.id === id)).toBe(true);
    expect(join(root, renamed)).toBeTruthy();
  },
);

it.each([false, true])(
  "keeps the latest edit recoverable when its owned draft disappears before accepting a replacement (%s)",
  async (missing) => {
    const { store, docs, root, trace } = await start();
    vi.useFakeTimers();
    expect(await store.openEntry(chapter, chapter)).toBe(true);
    docs.updateContent(chapter, "最新编辑");
    await vi.advanceTimersByTimeAsync(500);
    const owned = (await store.listDrafts()).entries[0]!;
    if (missing) unlinkSync(owned.location);
    const foreign = join(root, "同步盘书稿.md");
    writeFileSync(foreign, "别的书稿");
    renameSync(foreign, join(root, chapter));
    await docs.applyExternalChanges([{ relPath: chapter, kind: "modified" }]);
    await vi.advanceTimersByTimeAsync(0);
    await docs.reload(chapter);
    await vi.advanceTimersByTimeAsync(0);
    const drafts = (await store.listDrafts()).entries;
    expect(store.docFor(chapter)).toBe("别的书稿");
    expect(store.activeTab.value?.recoveryError).toContain("另存");
    expect(drafts).toHaveLength(1);
    expect((await store.inspectDraft(drafts[0]!.id)).content).toBe("最新编辑");
    if (missing) {
      expect(drafts[0]!.id).not.toBe(owned.id);
      expect(trace.filter((name) => name === "write_recovery")).toHaveLength(2);
    } else {
      expect(drafts[0]!.id).toBe(owned.id);
    }
  },
);
