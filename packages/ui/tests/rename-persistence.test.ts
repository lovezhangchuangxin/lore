import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, expect, it } from "vitest";

import { cargoExecutable, draft, dropReply, original, snapshot, writeDraft } from "./workbench-ipc";

let child: string;
const renamed = "新稿.md";

beforeAll(() => {
  child = cargoExecutable("lore_vault");
}, 300_000);

// Reuse the Rust unit-test process so interruption points are absent from both
// the app and the IPC example. Its exit code distinguishes a simulated stop
// from an assertion failure, a failed rename, or the wrong test filter.
function interrupt(root: string, at: string, resume = false) {
  const result = spawnSync(child, ["--exact", "journal::tests::restart_matrix", "--nocapture"], {
    encoding: "utf8",
    env: {
      ...process.env,
      // macOS exposes /var through a symlink to /private/var. The app data
      // path must have the same spelling in both independently started hosts.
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

it.each([
  { at: "prepared-0", bodyAt: original, draftAt: original },
  { at: "after-move-1", bodyAt: original, draftAt: renamed },
  { at: "after-move-2", bodyAt: renamed, draftAt: renamed },
  { at: "retiring-0", bodyAt: renamed, draftAt: renamed },
])(
  "requires review of a real restart at $at and consumes the token once",
  async ({ at, bodyAt, draftAt }) => {
    const { attach, root, data, read, body, trace, writes } = await writeDraft(original);
    interrupt(root, at);
    const before = snapshot(root);
    const records = snapshot(data);
    const { store, docs } = await attach();
    expect(store.pendingRename.value).toMatchObject({ from: original, to: renamed });
    const token = store.pendingRename.value!.token!;
    expect(token).toBeTruthy();
    expect(await store.reconcileRename("stale")).toBe(false);
    expect(await store.acknowledgeUncertain()).toBe(false);
    expect(await store.openEntry(bodyAt, bodyAt)).toBe(true);
    expect(store.docFor(bodyAt)).toBe(body);
    expect(store.recoveryPrompt.value).toBeNull();
    expect(await store.reconcileRename(token)).toBe(false);
    await docs.close(bodyAt);
    const { entries } = await store.listDrafts();
    expect(entries).toMatchObject([{ relPath: draftAt, state: "unverified" }]);
    expect(await store.inspectDraft(entries[0]!.id)).toMatchObject({ content: draft });
    expect(writes()).toEqual([]);
    expect(snapshot(root)).toEqual(before);
    expect(snapshot(data)).toEqual(records);

    expect(await store.reconcileRename(token)).toBe(true);
    expect(store.pendingRename.value).toBeNull();
    expect(await store.reconcileRename(token)).toBe(false);
    expect(writes()).toEqual(["reconcile_rename"]);
    expect(store.pathChange.value).toEqual(
      bodyAt === renamed ? { from: original, to: renamed } : null,
    );
    expect(read(bodyAt)).toBe(body);
    expect(existsSync(join(root, bodyAt === original ? renamed : original))).toBe(false);
    expect((await store.listDrafts()).entries).toMatchObject([
      { relPath: bodyAt, state: "matching" },
    ]);
    expect(await store.openEntry(bodyAt, bodyAt)).toBe(true);
    expect(store.recoveryPrompt.value?.recovery?.content).toBe(draft);
    expect(trace).not.toContain("clear_recovery");
  },
);

it("invalidates the earlier review after a second interruption during rollback", async () => {
  const { root, attach, read, body, hooks, writes } = await writeDraft(original);
  interrupt(root, "after-move-1");
  const { store, docs, close } = await attach();
  await docs.close(original);
  const token = store.pendingRename.value!.token!;
  hooks.set("reconcile_rename", () => {
    interrupt(root, "after-undo-1", true);
    throw new Error("process stopped");
  });
  expect(await store.reconcileRename(token)).toBe(false);
  expect(store.operationUncertain.value).toBe(true);
  expect(await store.acknowledgeUncertain()).toBe(false);
  await close();
  const next = await attach();
  const fresh = next.store.pendingRename.value!.token!;
  expect(fresh).toBeTruthy();
  expect(fresh).not.toBe(token);
  expect(await next.store.reconcileRename(token)).toBe(false);
  expect(writes()).toEqual(["reconcile_rename"]);
  expect(await next.store.reconcileRename(fresh)).toBe(true);
  expect(next.store.pendingRename.value).toBeNull();
  expect(writes()).toEqual(["reconcile_rename", "reconcile_rename"]);
  expect(read(original)).toBe(body);
  expect((await next.store.listDrafts()).entries).toMatchObject([
    { relPath: original, state: "matching" },
  ]);
});

it("leaves both names and the plan intact when an external file appears during review", async () => {
  const { root, data, attach, writes } = await writeDraft(original);
  interrupt(root, "after-move-1");
  const { store, docs } = await attach();
  const token = store.pendingRename.value!.token!;
  await docs.close(original);
  writeFileSync(join(root, renamed), "同步盘写入的新稿。");
  const before = snapshot(root);
  const records = snapshot(data);
  expect(await store.reconcileRename(token)).toBe(false);
  expect(store.pendingRename.value).toMatchObject({ from: original, to: renamed, token: null });
  expect(await store.reconcileRename(token)).toBe(false);
  expect(writes()).toEqual(["reconcile_rename"]);
  expect(snapshot(root)).toEqual(before);
  expect(snapshot(data)).toEqual(records);
});

it("does not retry a completed rollback when its receipt is lost", async () => {
  const { root, attach, hooks, read, body, writes } = await writeDraft(original);
  interrupt(root, "after-move-1");
  const { store, docs } = await attach();
  const token = store.pendingRename.value!.token!;
  await docs.close(original);
  hooks.set("reconcile_rename", dropReply);
  expect(await store.reconcileRename(token)).toBe(false);
  expect(store.operationUncertain.value).toBe(true);
  expect(store.pendingRename.value).toBeNull();
  expect(await store.reconcileRename(token)).toBe(false);
  expect(await store.acknowledgeUncertain()).toBe(true);
  expect(writes()).toEqual(["reconcile_rename"]);
  expect(read(original)).toBe(body);
  expect((await store.listDrafts()).entries).toMatchObject([
    { relPath: original, state: "matching" },
  ]);
});

it("abandons an unreconcilable rename only after its offer and unblocks later path operations", async () => {
  const { root, data, attach, read, writes, trace } = await writeDraft(original);
  interrupt(root, "after-move-1");
  writeFileSync(join(root, renamed), "同步盘写入的外部稿件。");
  const before = snapshot(root);
  const { store, docs } = await attach();
  const pending = store.pendingRename.value;
  expect(pending?.token).toBeNull();
  expect(pending?.abandon?.token).toBeTruthy();
  expect(pending?.abandon?.message).toContain("保留");
  expect(await store.abandonRename("stale")).toBeNull();
  expect(await store.abandonRename(pending!.abandon!.token)).not.toBeNull();
  expect(store.pendingRename.value).toBeNull();
  expect(store.errorMessage.value).toContain("已放弃");
  expect(snapshot(root)).toEqual(before);
  expect(read(original)).toBe("第一份正文。");
  expect(read(renamed)).toBe("同步盘写入的外部稿件。");
  const catalog = await store.listRenameAbandons();
  expect(catalog.warnings).toEqual([]);
  expect(catalog.entries).toHaveLength(1);
  expect(catalog.entries[0]).toMatchObject({
    source: "plan.json",
    from: original,
    to: renamed,
    evidenceBytes: expect.any(Number),
    evidenceSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  const vaultId = JSON.parse(readFileSync(join(data, "config.json"), "utf8")).vaults[0]
    .id as string;
  const evidence = join(data, "rename-abandoned", vaultId, `${catalog.entries[0]!.id}.bin`);
  expect(existsSync(evidence)).toBe(true);
  expect(await store.createDocument(null, "放弃后新建")).toBe(true);
  expect(read("放弃后新建.md")).toBe("");
  expect(trace).toContain("abandon_rename");
  expect(writes()).toEqual(["abandon_rename", "mutate_vault"]);
  // The original draft remains recoverable at its renamed location.
  const drafts = await store.listDrafts();
  expect(drafts.entries).toMatchObject([{ relPath: renamed }]);
  expect((await store.inspectDraft(drafts.entries[0]!.id)).content).toBe(draft);
  await docs.close(renamed);
});

it("archives a damaged owned preparation but preserves foreign or unknown slot files without abandon", async () => {
  const damaged = await writeDraft(original);
  const vaultId = JSON.parse(damaged.bytes.toString()).vaultId as string;
  const slot = join(damaged.data, "rename", vaultId);
  mkdirSync(slot, { recursive: true });
  writeFileSync(join(slot, "preparing.json"), "");
  const { store } = await damaged.attach();
  expect(store.pendingRename.value?.token).toBeNull();
  expect(store.pendingRename.value?.abandon?.token).toBeTruthy();
  expect(await store.createDocument(null, "放弃前新建")).toBe(false);
  expect(existsSync(join(damaged.root, "放弃前新建.md"))).toBe(false);
  expect(await store.abandonRename(store.pendingRename.value!.abandon!.token)).not.toBeNull();
  expect(store.pendingRename.value).toBeNull();
  expect(await store.createDocument(null, "损坏准备放弃后")).toBe(true);
  expect((await store.listRenameAbandons()).entries).toMatchObject([
    { source: "preparing.json", evidenceBytes: 0 },
  ]);

  const foreign = await writeDraft(original);
  const foreignId = JSON.parse(foreign.bytes.toString()).vaultId as string;
  const foreignSlot = join(foreign.data, "rename", foreignId);
  mkdirSync(foreignSlot, { recursive: true });
  const foreignBytes = Buffer.from(
    JSON.stringify({
      format: "lore.local.rename",
      version: 1,
      sha256: "unused",
      plan: { root: join(foreign.root, "..", "other"), vault_id: foreignId },
    }),
  );
  writeFileSync(join(foreignSlot, "plan.json"), foreignBytes);
  const next = await foreign.attach();
  expect(next.store.pendingRename.value).toMatchObject({ from: null, to: null, token: null });
  expect(next.store.pendingRename.value?.abandon).toBeUndefined();
  expect(await next.store.abandonRename("anything")).toBeNull();
  expect(readFileSync(join(foreignSlot, "plan.json"))).toEqual(foreignBytes);
  expect((await next.store.listRenameAbandons()).entries).toEqual([]);
  expect(await next.store.createDocument(null, "仍被隔离")).toBe(false);
  expect(existsSync(join(foreign.root, "仍被隔离.md"))).toBe(false);
});
