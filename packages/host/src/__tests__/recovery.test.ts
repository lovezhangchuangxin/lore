import { mockExchange } from "./fixtures/exchange";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createHostBridge } from "../index";
import {
  baseline,
  committed,
  identity,
  local,
  provider,
  recoveryInfo,
  relPath,
  remote,
} from "./fixtures/storage";

const ipc = vi.fn();
const record = { token: "receipt", verified: true, baseline, info: recoveryInfo() };
const abandonRecord = {
  id: "a".repeat(32),
  source: "plan.json",
  from: "旧名.md",
  to: "新名.md",
  abandonedAtMs: 1000,
  evidenceSha256: "b".repeat(64),
  evidenceBytes: 42,
  message: "无法核对，已保留原件。",
};
const bridge = createHostBridge();

function localRecords() {
  const recovery = bridge.bindVault(local.vaultPath, local.vaultId).recovery;
  if (recovery.kind !== "records") throw new Error("Expected independent local records");
  return recovery;
}

function checkpoints() {
  const recovery = bridge.bindVault(provider.vaultPath, provider.vaultId).recovery;
  if (recovery.kind !== "checkpoint") throw new Error("Expected a provider checkpoint");
  return recovery;
}

beforeEach(() => {
  ipc.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: mockExchange(ipc) });
});

describe("independent local recovery records", () => {
  it("sends the accepted baseline and only clears the exact opaque receipt", async () => {
    const recovery = localRecords();
    ipc.mockResolvedValueOnce(record.token).mockResolvedValueOnce(true);
    const token = await recovery.write(relPath, "内容", baseline);
    expect(ipc).toHaveBeenCalledExactlyOnceWith("write_recovery", {
      ...local,
      relPath,
      content: "内容",
      baseline,
    });
    expect(token).toBe(record.token);
    expect(await recovery.clear(relPath, token)).toBe(true);
    expect(ipc).toHaveBeenLastCalledWith("clear_recovery", {
      ...local,
      relPath,
      token: record.token,
    });
    expect(ipc).toHaveBeenCalledTimes(2);
  });

  it("refuses a missing local release receipt or an invalid draft baseline before contacting Rust", async () => {
    const recovery = localRecords();
    for (const token of [null, undefined, "", " ", 1, {}]) {
      await expect(recovery.clear(relPath, token as string)).rejects.toMatchObject({
        code: "protocol",
      });
    }
    for (const bad of [{ hash: "" }, { fileKey: "abc" }, { mtimeMs: Number.NaN }]) {
      await expect(recovery.write(relPath, "稿", { ...baseline, ...bad })).rejects.toMatchObject({
        code: "protocol",
      });
    }
    expect(ipc).not.toHaveBeenCalled();
  });

  it.each([null, undefined, "", " ", 1, {}])(
    "never fabricates a release receipt from a broken write result (%j)",
    async (token) => {
      const recovery = localRecords();
      ipc.mockResolvedValueOnce(token);
      await expect(recovery.write(relPath, "内容", baseline)).rejects.toMatchObject({
        code: "unconfirmed",
      });
      expect(ipc).toHaveBeenCalledExactlyOnceWith("write_recovery", {
        ...local,
        relPath,
        content: "内容",
        baseline,
      });
    },
  );

  it("keeps matching verified receipts and reports records of unknown ownership", async () => {
    const recovery = localRecords();
    const records = [record, { ...record, verified: false, token: "someone-else" }];
    ipc
      .mockResolvedValueOnce({ records, warnings: [] })
      .mockResolvedValueOnce({ records, warnings: ["归属待核对"] });
    const discovered = await recovery.read(relPath);
    expect(discovered.records).toEqual([record]);
    expect(discovered.warnings.join("")).toContain("核对");
    expect(await recovery.read(relPath)).toEqual({ records: [record], warnings: ["归属待核对"] });
    expect(ipc).toHaveBeenCalledTimes(2);
    expect(ipc).toHaveBeenLastCalledWith("read_recovery", { ...local, relPath });
  });

  it("rejects malformed and ambiguous sets without clearing any originals", async () => {
    const recovery = localRecords();
    const broken = [
      null,
      {},
      { records: [], warnings: [null] },
      { records: [record, record], warnings: [] },
      ...[
        ...[null, "", " ", 1, {}].map((token) => ({ ...record, token })),
        { ...record, verified: 1 },
        { ...record, baseline: { mtimeMs: 0 } },
        { ...record, info: recoveryInfo(4, "另一稿.md") },
        { ...record, info: recoveryInfo(1) },
        { ...record, info: recoveryInfo(999) },
        { ...record, info: { log: { relPath, content: "内容" } } },
      ].map((entry) => ({ records: [entry], warnings: [] })),
    ];
    for (const result of broken) {
      ipc.mockResolvedValueOnce(result);
      await expect(recovery.read(relPath)).rejects.toMatchObject({ code: "protocol" });
    }
    expect(ipc).toHaveBeenCalledTimes(broken.length);
    expect(ipc.mock.calls.every(([command]) => command === "read_recovery")).toBe(true);
  });

  it("keeps unknown files visible without granting a preview or treating them as a document", async () => {
    const recovery = localRecords();
    const entry = {
      id: "unknown-1",
      relPath: ".broken",
      state: "unknown",
      location: "records/.broken",
      savedAtMs: null,
      deviceName: null,
    };
    const catalog = { entries: [entry], warnings: [] };
    const preview = { entry, content: null, truncated: false };
    ipc.mockResolvedValueOnce(catalog).mockResolvedValueOnce(preview);
    expect(await recovery.list()).toEqual(catalog);
    expect(await recovery.inspect(entry.id)).toEqual(preview);
    for (const bad of [
      { ...preview, content: "伪造" },
      { ...preview, truncated: true },
      { ...preview, truncated: 0 },
      { ...preview, entry: { ...entry, state: "changed" } },
    ]) {
      ipc.mockResolvedValueOnce(bad);
      await expect(recovery.inspect(entry.id)).rejects.toMatchObject({ code: "protocol" });
    }
    await expect(recovery.inspect(" ")).rejects.toMatchObject({ code: "protocol" });
    expect(ipc).toHaveBeenCalledTimes(6);
  });

  it("blocks ambiguous selections and unsupported inventory states before opening a draft", async () => {
    const recovery = localRecords();
    const entry = {
      id: "orphan-1",
      relPath,
      state: "orphan",
      location: "records/1.json",
      savedAtMs: 0,
      deviceName: "本机",
    };
    const broken = [
      null,
      {},
      { entries: [entry], warnings: [null] },
      { entries: [entry, entry], warnings: [] },
      ...[
        { id: " " },
        { state: "future" },
        { location: null },
        { savedAtMs: 0.1 },
        { deviceName: [] },
        { relPath: "../outside.md" },
      ].map((patch) => ({ entries: [{ ...entry, ...patch }], warnings: [] })),
    ];
    for (const catalog of broken) {
      ipc.mockResolvedValueOnce(catalog);
      await expect(recovery.list()).rejects.toMatchObject({ code: "protocol" });
    }
    expect(ipc.mock.calls.every(([command]) => command === "list_drafts")).toBe(true);
  });

  it("rechecks the selected preview and preserves an opaque identifier through list and inspect", async () => {
    const recovery = localRecords();
    const entry = {
      id: "orphan-1",
      relPath,
      state: "orphan",
      location: "records/1.json",
      savedAtMs: 2000,
      deviceName: "本机",
    };
    const listing = { entries: [entry], warnings: ["原件已保留"] };
    const preview = { entry, content: "孤立草稿", truncated: false };
    ipc
      .mockResolvedValueOnce(listing)
      .mockResolvedValueOnce(preview)
      .mockResolvedValueOnce(preview);
    expect(await recovery.list()).toEqual(listing);
    expect(await recovery.inspect(entry.id)).toEqual(preview);
    await expect(recovery.inspect("orphan-2")).rejects.toMatchObject({ code: "protocol" });
    expect(ipc).toHaveBeenNthCalledWith(1, "list_drafts", local);
    expect(ipc).toHaveBeenNthCalledWith(2, "inspect_draft", { ...local, id: entry.id });
    expect(ipc).toHaveBeenCalledTimes(3);
  });
});

const source = { relPath, providerIdentity: identity, baseline: remote };
const revision = { draft: "a".repeat(64), pending: "b".repeat(64) };
const written = { ...revision, draft: "c".repeat(64) };
const empty = { draft: null, pending: null };
const release = { relPath, providerIdentity: identity, revision: written };
const writeInput = { ...source, revision, content: "新稿", preservePrevious: true };

describe("provider checkpoints", () => {
  it("binds both slot receipts to the accepted object, using its baseline only for reads and writes", async () => {
    const recovery = checkpoints();
    const clean = { info: null, warning: null, revision: empty };
    const recordSet = { info: recoveryInfo(1), warning: "有旧稿待核对", revision };
    ipc
      .mockResolvedValueOnce(clean)
      .mockResolvedValueOnce(recordSet)
      .mockResolvedValueOnce(written)
      .mockResolvedValueOnce(false);
    expect(await recovery.read(source)).toEqual(clean);
    expect(await recovery.read(source)).toEqual(recordSet);
    expect(await recovery.write(writeInput)).toEqual(written);
    expect(await recovery.clear(release)).toBe(false);
    expect(ipc).toHaveBeenNthCalledWith(1, "read_recovery", { ...provider, ...source });
    expect(ipc).toHaveBeenNthCalledWith(3, "write_recovery", { ...provider, ...writeInput });
    expect(ipc).toHaveBeenNthCalledWith(4, "clear_recovery", { ...provider, ...release });
    expect(ipc).toHaveBeenCalledTimes(4);
    expect(recovery).not.toHaveProperty("reconcile");
  });

  it("surfaces an unbound slot as a warning without offering it as a recovery candidate", async () => {
    const unreadable = {
      info: null,
      warning: "旧版草稿已保留",
      revision: { draft: null, pending: revision.pending },
    };
    ipc.mockResolvedValueOnce(unreadable);
    expect(await checkpoints().read(source)).toEqual(unreadable);
  });

  it("rejects unknown, local and other-path records without taking over the slot", async () => {
    const recovery = checkpoints();
    const info = recoveryInfo(1);
    const bad = [
      undefined,
      null,
      info,
      { records: [record], warnings: [] },
      { info, warning: null, revision: empty },
      { info: null, warning: null, revision },
      { info, warning: false, revision },
      { info, warning: " ", revision },
      ...[undefined, recoveryInfo(2), recoveryInfo(4), recoveryInfo(1, "另一个.md")].map(
        (item) => ({ info: item, warning: null, revision }),
      ),
    ];
    for (const result of bad) {
      ipc.mockResolvedValueOnce(result);
      await expect(recovery.read(source)).rejects.toMatchObject({ code: "protocol" });
    }
    expect(ipc).toHaveBeenCalledTimes(bad.length);
    expect(ipc.mock.calls.every(([command]) => command === "read_recovery")).toBe(true);
  });

  it("requires both canonical digests before use and after every slot mutation", async () => {
    const recovery = checkpoints();
    const invalid = [
      null,
      undefined,
      {},
      ...["", 0, "A".repeat(64), "g".repeat(64), "a".repeat(63), undefined].flatMap((key) => [
        { ...revision, pending: key },
        { ...revision, draft: key },
      ]),
    ];
    for (const value of invalid) {
      const broken = value as typeof revision;
      ipc.mockResolvedValueOnce({ info: recoveryInfo(1), warning: null, revision: broken });
      await expect(recovery.read(source)).rejects.toMatchObject({ code: "protocol" });
      await expect(recovery.clear({ ...release, revision: broken })).rejects.toMatchObject({
        code: "protocol",
      });
      await expect(recovery.write({ ...writeInput, revision: broken })).rejects.toMatchObject({
        code: "protocol",
      });
      ipc.mockResolvedValueOnce(broken);
      await expect(recovery.write(writeInput)).rejects.toMatchObject({ code: "unconfirmed" });
    }
    expect(ipc).toHaveBeenCalledTimes(invalid.length * 2);
  });

  it("never accepts a missing draft or an unread pending receipt even for a syntactically valid reply", async () => {
    const recovery = checkpoints();
    const replies = [
      "unexpected token",
      empty,
      { ...revision, draft: null },
      revision,
      { ...written, pending: null },
      { ...written, pending: "1".repeat(64) },
    ];
    for (const result of replies) {
      ipc.mockResolvedValueOnce(result);
      await expect(recovery.write(writeInput)).rejects.toMatchObject({ code: "unconfirmed" });
    }
    ipc.mockResolvedValueOnce(written);
    const mutable = { ...revision };
    const writing = recovery.write({ ...writeInput, revision: mutable });
    mutable.pending = "f".repeat(64);
    await expect(writing).resolves.toEqual(written);
    expect(ipc).toHaveBeenCalledTimes(replies.length + 1);
    expect(ipc).toHaveBeenLastCalledWith("write_recovery", { ...provider, ...writeInput });
  });

  it("rejects missing identity, baseline and preservation choices before dispatch", async () => {
    const recovery = checkpoints();
    for (const providerIdentity of [undefined, null, "", " ", 0]) {
      const patch = { providerIdentity: providerIdentity as string };
      await expect(recovery.write({ ...writeInput, ...patch })).rejects.toMatchObject({
        code: "protocol",
      });
      await expect(recovery.read({ ...source, ...patch })).rejects.toMatchObject({
        code: "protocol",
      });
      await expect(recovery.clear({ ...release, ...patch })).rejects.toMatchObject({
        code: "protocol",
      });
    }
    for (const bad of [
      null,
      {},
      { ...remote, mtimeMs: 1 },
      { ...remote, hash: "" },
      { ...remote, fileKey: revision.draft },
    ]) {
      const patch = { baseline: bad as typeof remote };
      await expect(recovery.write({ ...writeInput, ...patch })).rejects.toMatchObject({
        code: "protocol",
      });
      await expect(recovery.read({ ...source, ...patch })).rejects.toMatchObject({
        code: "protocol",
      });
    }
    await expect(
      recovery.write({ ...writeInput, preservePrevious: undefined as unknown as boolean }),
    ).rejects.toMatchObject({ code: "protocol" });
    expect(ipc).not.toHaveBeenCalled();
  });
});

it.each([null, undefined, 0, 1, "true", {}])(
  "does not retry an ambiguous clear receipt on either storage kind (%j)",
  async (receipt) => {
    ipc.mockResolvedValueOnce(receipt).mockResolvedValueOnce(receipt);
    await expect(localRecords().clear(relPath, record.token)).rejects.toMatchObject({
      code: "unconfirmed",
    });
    await expect(checkpoints().clear(release)).rejects.toMatchObject({ code: "unconfirmed" });
    expect(ipc).toHaveBeenCalledTimes(2);
    expect(ipc).toHaveBeenNthCalledWith(1, "clear_recovery", {
      ...local,
      relPath,
      token: record.token,
    });
    expect(ipc).toHaveBeenNthCalledWith(2, "clear_recovery", { ...provider, ...release });
  },
);

describe("rename review", () => {
  it("allows abandoning only an explicit offer and validates its evidence receipts", async () => {
    const recovery = localRecords();
    const offer = { token: "c".repeat(64), message: "确认放弃会保存原计划字节。" };
    ipc.mockResolvedValueOnce({
      from: null,
      to: null,
      token: null,
      message: "无法核实改名计划",
      abandon: offer,
    });
    const plan = await recovery.pendingRename();
    expect(plan?.abandon).toEqual(offer);
    expect(await recovery.abandon(" ")).toMatchObject({ status: "rejected", code: "protocol" });
    expect(ipc).toHaveBeenCalledTimes(1);
    const receipt = { record: abandonRecord, warning: "原件已保留" };
    ipc
      .mockResolvedValueOnce({ status: "committed", value: receipt })
      .mockResolvedValueOnce({ status: "rejected", code: "conflict", message: "凭据已过期" })
      .mockResolvedValueOnce({ status: "unconfirmed", message: "回执丢失" });
    expect(await recovery.abandon(offer.token)).toEqual({ status: "committed", value: receipt });
    expect(await recovery.abandon(offer.token)).toEqual({
      status: "rejected",
      code: "conflict",
      message: "凭据已过期",
    });
    expect(await recovery.abandon(offer.token)).toEqual({
      status: "unconfirmed",
      message: "回执丢失",
    });
    expect(ipc).toHaveBeenNthCalledWith(2, "abandon_rename", {
      ...local,
      token: offer.token,
    });
    for (const reply of [
      { status: "committed", value: { ...receipt, warning: undefined } },
      { status: "committed", value: { ...receipt, record: { ...abandonRecord, id: "short" } } },
      {
        status: "committed",
        value: { ...receipt, record: { ...abandonRecord, source: "other.json" } },
      },
      {
        status: "committed",
        value: { ...receipt, record: { ...abandonRecord, evidenceBytes: -1 } },
      },
      receipt,
    ]) {
      ipc.mockResolvedValueOnce(reply);
      expect(await recovery.abandon(offer.token)).toMatchObject({ status: "unconfirmed" });
    }
    const catalog = { entries: [abandonRecord], warnings: ["另有未知原件保留"] };
    ipc.mockResolvedValueOnce(catalog);
    expect(await recovery.renameAbandons()).toEqual(catalog);
    expect(ipc).toHaveBeenLastCalledWith("list_rename_abandons", local);
    for (const bad of [
      null,
      {},
      { entries: [abandonRecord, abandonRecord], warnings: [] },
      { entries: [], warnings: [1] },
      { entries: [{ ...abandonRecord, evidenceSha256: "A".repeat(64) }], warnings: [] },
      { entries: [{ ...abandonRecord, from: "../越界.md" }], warnings: [] },
    ]) {
      ipc.mockResolvedValueOnce(bad);
      await expect(recovery.renameAbandons()).rejects.toMatchObject({ code: "protocol" });
    }
  });

  it("rejects malformed abandon offers and contradictory authority in pending plans", async () => {
    const recovery = localRecords();
    for (const offer of [
      null,
      {},
      { token: "", message: "说明" },
      { token: "c".repeat(64), message: " " },
      { token: 1, message: "说明" },
    ]) {
      ipc.mockResolvedValueOnce({
        from: "a.md",
        to: "b.md",
        token: "reviewed",
        message: "核对",
        abandon: offer,
      });
      await expect(recovery.pendingRename()).rejects.toMatchObject({ code: "protocol" });
    }
    ipc.mockResolvedValueOnce({
      from: "a.md",
      to: "b.md",
      token: "reviewed",
      message: "核对",
      abandon: { token: "c".repeat(64), message: "说明" },
    });
    await expect(recovery.pendingRename()).rejects.toMatchObject({ code: "protocol" });
  });

  it("does not mint authority for a missing or damaged plan", async () => {
    const recovery = localRecords();
    const damaged = { token: null, from: null, to: null, message: "保留原件" };
    ipc.mockResolvedValueOnce(null).mockResolvedValueOnce(damaged);
    expect(await recovery.pendingRename()).toBeNull();
    expect(await recovery.pendingRename()).toEqual(damaged);
    for (const token of ["", " ", 123, undefined]) {
      ipc.mockResolvedValueOnce({ from: "a.md", to: "b.md", message: "核对", token });
      await expect(recovery.pendingRename()).rejects.toMatchObject({ code: "protocol" });
      expect(await recovery.reconcile(token as string, [])).toMatchObject({
        status: "rejected",
        code: "protocol",
      });
    }
    expect(ipc.mock.calls.every(([command]) => command === "pending_rename")).toBe(true);
  });

  it("sends a reviewed plan once with the occupied paths and never repeats a lost reply", async () => {
    const recovery = localRecords();
    const plan = { from: "a.md", to: "b.md", message: "已改名", token: "reviewed" };
    const receipt = committed({ relPath: plan.to, warning: "独立副本需要核对" });
    ipc
      .mockResolvedValueOnce(plan)
      .mockResolvedValueOnce(receipt)
      .mockRejectedValueOnce({ code: "io" })
      .mockResolvedValueOnce(committed({ relPath: "../wrong.md", warning: null }));
    expect(await recovery.pendingRename()).toEqual(plan);
    expect(await recovery.reconcile(plan.token, [relPath])).toEqual(receipt);
    expect(ipc).toHaveBeenNthCalledWith(2, "reconcile_rename", {
      ...local,
      token: plan.token,
      openPaths: [relPath],
    });
    expect(await recovery.reconcile(plan.token, [])).toMatchObject({ status: "unconfirmed" });
    expect(await recovery.reconcile(plan.token, [])).toMatchObject({ status: "unconfirmed" });
    expect(ipc).toHaveBeenCalledTimes(4);
  });
});
