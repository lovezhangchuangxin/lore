import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createHostBridge, type CheckpointRead } from "@loreapp/host";
import { Kernel } from "@loreapp/kernel";

import { createDocumentStore } from "../document-store";

const ipc = vi.fn();
const scope = { vaultPath: "content://tree/1", vaultId: "vault" };
const relPath = "原文.md";
const identity = "4".repeat(64);
const baseline = { mtimeMs: 0, hash: "a".repeat(64) };
const version = {
  mtimeMs: 0,
  hash: "9f88420585397649cf55c94ebaf7706ac514979a39a0b7a98e59beb2fda80a18",
};
const source = { ...scope, relPath, providerIdentity: identity, baseline };
const empty = { draft: null, pending: null };
const previous = { draft: "1".repeat(64), pending: "2".repeat(64) };
const next = { ...previous, draft: "3".repeat(64) };
const warning = "旧版检查点已保留，请在本机恢复中心核对。";
const clean = { info: null, revision: empty, warning: null };
const unknown = { info: null, revision: previous, warning };
const committed = { status: "committed", value: { version, warning: null } };
let kernel: Kernel;

function frame(providerIdentity = identity, body = "磁盘") {
  return (requestId: string) => {
    const encoder = new TextEncoder();
    const text = encoder.encode(body);
    const header = encoder.encode(
      JSON.stringify({
        relPath,
        requestId,
        bodyBytes: text.length,
        bodyHash: createHash("sha256").update(text).digest("hex"),
        providerIdentity,
        ...baseline,
        kind: "document",
        encoding: "UTF-8",
        newline: "lf",
        bom: false,
        lossy: false,
      }),
    );
    const result = new Uint8Array(4 + header.length + text.length);
    new DataView(result.buffer).setUint32(0, header.length, true);
    result.set(header, 4);
    result.set(text, 4 + header.length);
    return result;
  };
}

async function open(checkpoint: CheckpointRead) {
  const storage = createHostBridge().bindVault(scope.vaultPath, scope.vaultId);
  const { documents } = kernel;
  documents.attachVault(scope.vaultPath, createDocumentStore(storage));
  ipc.mockResolvedValueOnce(frame()).mockResolvedValueOnce(checkpoint);
  await documents.open(relPath);
  expect(ipc).toHaveBeenNthCalledWith(2, "read_recovery", source);
  return documents;
}

beforeEach(() => {
  vi.useFakeTimers();
  ipc.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: async (name: string, { request, requestId, ...args }: Record<string, unknown>) => {
      const result = await ipc(name, args);
      return request
        ? { requestId: (request as { id: string }).id, relPath: args.relPath, result }
        : result(requestId);
    },
  });
  kernel = new Kernel();
});
afterEach(async () => {
  await kernel.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("checkpoint receipts across the document store, kernel and host", () => {
  it.each([false, true])(
    "archives an unbound draft before saving and resets both slots after clear (%s)",
    async (cleared) => {
      const documents = await open(unknown);
      expect(documents.snapshot().tabs[0]).toMatchObject({
        recovery: null,
        recoveryError: warning,
      });
      documents.discardRecovery(relPath);
      documents.updateContent(relPath, "撤销");
      documents.updateContent(relPath, "磁盘");
      await vi.advanceTimersByTimeAsync(1);
      expect(ipc).toHaveBeenCalledTimes(2);
      ipc
        .mockResolvedValueOnce(next)
        .mockResolvedValueOnce(committed)
        .mockResolvedValueOnce(cleared);
      documents.updateContent(relPath, "快存");
      expect(await documents.save(relPath)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(ipc).toHaveBeenNthCalledWith(3, "write_recovery", {
        ...source,
        content: "快存",
        revision: previous,
        preservePrevious: true,
      });
      expect(ipc).toHaveBeenNthCalledWith(4, "save_file", {
        ...scope,
        relPath,
        content: "快存",
        mode: { checked: baseline },
        expectedIdentity: identity,
      });
      expect(ipc).toHaveBeenNthCalledWith(5, "clear_recovery", {
        ...scope,
        relPath,
        providerIdentity: identity,
        revision: next,
      });
      ipc.mockResolvedValueOnce({ draft: "5".repeat(64), pending: null });
      documents.updateContent(relPath, "后续");
      await vi.advanceTimersByTimeAsync(400);
      expect(ipc).toHaveBeenNthCalledWith(6, "write_recovery", {
        ...source,
        content: "后续",
        baseline: version,
        revision: empty,
        preservePrevious: false,
      });
      expect(ipc).toHaveBeenCalledTimes(6);
    },
  );

  it("does not clear an unrelated pending slot after discarding the matched draft or undoing a later edit", async () => {
    const info: NonNullable<CheckpointRead["info"]> = {
      log: {
        relPath,
        version: 1,
        kind: "document",
        content: "可核对草稿",
        deviceId: "1",
        deviceName: "本机",
        savedAtMs: 2000,
      },
      stale: false,
      fromOtherDevice: false,
    };
    const documents = await open({ ...unknown, info });
    expect(documents.snapshot().tabs[0]?.recovery?.content).toBe("可核对草稿");
    expect(documents.snapshot().tabs[0]?.recoveryError).toBe(warning);
    documents.discardRecovery(relPath);
    ipc.mockResolvedValueOnce(next);
    documents.updateContent(relPath, "后续");
    await vi.advanceTimersByTimeAsync(400);
    documents.updateContent(relPath, "磁盘");
    await vi.advanceTimersByTimeAsync(3000);
    expect(ipc).toHaveBeenCalledTimes(3);
    expect(ipc).toHaveBeenLastCalledWith("write_recovery", {
      ...source,
      content: "后续",
      revision: previous,
      preservePrevious: true,
    });
  });

  it.each(["write", "clear"])(
    "revokes a lost %s reply until the slots are read again, preserving any replacement",
    async (fault) => {
      const documents = await open(clean);
      const first = { draft: next.draft, pending: null };
      if (fault === "clear") ipc.mockResolvedValueOnce(first);
      ipc.mockRejectedValueOnce(new Error("回执丢失"));
      documents.updateContent(relPath, "新稿");
      await vi.advanceTimersByTimeAsync(400);
      documents.updateContent(relPath, "磁盘");
      await vi.advanceTimersByTimeAsync(1);
      documents.updateContent(relPath, "快速编辑");
      documents.updateContent(relPath, "磁盘");
      await vi.advanceTimersByTimeAsync(1);
      expect(ipc.mock.calls.filter(([name]) => name === "clear_recovery")).toHaveLength(
        fault === "clear" ? 1 : 0,
      );
      expect(documents.snapshot().tabs[0]?.recoveryError).toContain("核对");
      ipc.mockResolvedValueOnce(unknown).mockResolvedValueOnce(next);
      documents.updateContent(relPath, "新一轮");
      await vi.advanceTimersByTimeAsync(400);
      expect(ipc.mock.calls.slice(-2)).toEqual([
        ["read_recovery", source],
        [
          "write_recovery",
          { ...source, revision: previous, content: "新一轮", preservePrevious: true },
        ],
      ]);
    },
  );

  it("cannot transfer stale authority to another provider object at the same path", async () => {
    const documents = await open(unknown);
    const replacement = "7".repeat(64);
    ipc.mockResolvedValueOnce(frame(replacement));
    await documents.applyExternalChanges([{ relPath, kind: "modified" }]);
    expect(documents.snapshot().tabs[0]?.recovery).toBeNull();
    ipc.mockResolvedValueOnce(unknown).mockResolvedValueOnce(next);
    documents.updateContent(relPath, "新对象的草稿");
    await vi.advanceTimersByTimeAsync(400);
    expect(ipc).toHaveBeenNthCalledWith(4, "read_recovery", {
      ...source,
      providerIdentity: replacement,
    });
    expect(ipc).toHaveBeenNthCalledWith(5, "write_recovery", {
      ...source,
      providerIdentity: replacement,
      content: "新对象的草稿",
      revision: previous,
      preservePrevious: true,
    });
    expect(ipc).toHaveBeenCalledTimes(5);
  });

  it.each(["clear", "write"])(
    "rejects a delayed %s receipt after loading another object at the same path",
    async (kind) => {
      const documents = await open(clean);
      const first = { draft: next.draft, pending: null };
      let finish!: () => void;
      const delayed = new Promise((resolve) => {
        finish = () => resolve(kind === "write" ? first : true);
      });
      if (kind === "clear") ipc.mockResolvedValueOnce(first);
      ipc.mockReturnValueOnce(delayed);
      documents.updateContent(relPath, "旧对象的内容");
      await vi.advanceTimersByTimeAsync(400);
      if (kind === "clear") {
        documents.updateContent(relPath, "磁盘");
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(ipc.mock.calls.at(-1)?.[0]).toBe(kind + "_recovery");
      const replacement = "7".repeat(64);
      // The replacement carries the same text so the explicit load does not
      // need to drain the delayed write before offering the new object.
      ipc.mockResolvedValueOnce(frame(replacement, kind === "write" ? "旧对象的内容" : "磁盘"));
      await documents.reload(relPath);
      finish();
      await Promise.resolve();
      ipc.mockResolvedValueOnce(unknown).mockResolvedValueOnce(next);
      documents.updateContent(relPath, "替换后的编辑");
      await vi.advanceTimersByTimeAsync(400);
      expect(ipc.mock.calls.slice(-3)).toEqual([
        ["open_file", { vaultPath: scope.vaultPath, relPath }],
        ["read_recovery", { ...source, providerIdentity: replacement }],
        [
          "write_recovery",
          {
            ...source,
            providerIdentity: replacement,
            content: "替换后的编辑",
            revision: previous,
            preservePrevious: true,
          },
        ],
      ]);
    },
  );

  it.each([0, 400])(
    "protects the latest edit when reloading a partial provider write (debounce %d)",
    async (delay) => {
      const documents = await open(clean);
      const first = { draft: next.draft, pending: null };
      const latest = { draft: "5".repeat(64), pending: null };
      const reviewed = { draft: "6".repeat(64), pending: null };
      const rebased = { draft: "7".repeat(64), pending: null };
      ipc.mockRejectedValueOnce(new Error("回执丢失")).mockResolvedValueOnce(first);
      documents.updateContent(relPath, "发出稿");
      expect(await documents.save(relPath)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(true);
      documents.updateContent(relPath, "最后输入");
      if (delay) ipc.mockResolvedValueOnce(latest);
      await vi.advanceTimersByTimeAsync(delay);
      ipc.mockResolvedValueOnce(frame());
      ipc.mockResolvedValueOnce(delay ? reviewed : latest);
      await documents.reload(relPath);
      await vi.advanceTimersByTimeAsync(1000);
      expect(documents.getText(relPath)).toBe("磁盘");
      expect(documents.snapshot().tabs[0]?.unconfirmed).toBe(false);
      expect(documents.snapshot().tabs[0]?.recoveryError).toContain("另存");
      expect(ipc.mock.calls.filter(([name]) => name === "write_recovery")).toEqual([
        [
          "write_recovery",
          { ...source, revision: empty, content: "发出稿", preservePrevious: true },
        ],
        ...(delay
          ? [
              [
                "write_recovery",
                { ...source, revision: first, content: "最后输入", preservePrevious: true },
              ],
              [
                "write_recovery",
                { ...source, revision: latest, content: "最后输入", preservePrevious: false },
              ],
            ]
          : [
              [
                "write_recovery",
                { ...source, revision: first, content: "最后输入", preservePrevious: true },
              ],
            ]),
      ]);
      expect(ipc).toHaveBeenCalledTimes(delay ? 7 : 6);
      ipc.mockResolvedValueOnce(rebased);
      documents.updateContent(relPath, "再编辑");
      await vi.advanceTimersByTimeAsync(400);
      expect(ipc).toHaveBeenLastCalledWith("write_recovery", {
        ...source,
        revision: delay ? reviewed : latest,
        content: "再编辑",
        preservePrevious: true,
      });
    },
  );
});
