import { mockExchange } from "./fixtures/exchange";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createHostBridge,
  type ImportReport,
  type MutationEffect,
  type VaultMutation,
} from "../index";
import {
  baseline,
  committed,
  identity,
  local,
  provider,
  relPath,
  remote,
} from "./fixtures/storage";

const ipc = vi.fn();
const bridge = createHostBridge();
const desktop = bridge.bindVault(local.vaultPath, local.vaultId);
const saf = bridge.bindVault(provider.vaultPath, provider.vaultId);
const occupied = Object.freeze(["已打开.md", "另一页.md"]);
const report: ImportReport = {
  sourceEncoding: "UTF-8",
  sourceNewline: "crlf",
  sourceBom: false,
  lossy: false,
  chapters: 1,
  volumes: 0,
  isBook: false,
  usedFallback: false,
  warnings: ["请核对来源"],
};
const created = { kind: "created" } as const;
const chapter = "示例/正文/上卷/第一章.md";
const selectionFor = (rel: string) => ({
  kind: "document" as const,
  relPath: rel,
  entryKey: "e".repeat(64),
  title: "条目",
  files: [] as Array<[string, string]>,
});
const next = { ...baseline, mtimeMs: 1001, fileKey: "4".repeat(64) };
const retitle = {
  kind: "retitle",
  relPath: chapter,
  title: "新标题",
  expected: baseline,
  sourceToken: "b".repeat(64),
} as const;
const create = { kind: "createDocument", parentRelPath: "草稿", title: "新文档" } as const;
const expected = "a1".repeat(32);
const rename = { kind: "rename", relPath: "草稿/旧名.md", newName: "新名", expected } as const;
const remove = { kind: "delete", relPath, expected } as const;
const cases: Array<{ change: VaultMutation; effect: MutationEffect; path: string; wrong: string }> =
  [
    {
      change: { kind: "createBook", name: "示例" },
      effect: created,
      path: "示例",
      wrong: "另一本",
    },
    {
      change: { kind: "createVolume", bookRelPath: "示例", name: "上卷" },
      effect: created,
      path: "示例/正文/上卷",
      wrong: "示例/正文/下卷",
    },
    {
      change: { kind: "createChapter", bookRelPath: "示例", volume: "上卷", title: "第一章" },
      effect: created,
      path: chapter,
      wrong: "示例/正文/下卷/第一章.md",
    },
    {
      change: { kind: "createDirectory", parentRelPath: "草稿", name: "目录" },
      effect: created,
      path: "草稿/目录",
      wrong: "草稿/其他目录",
    },
    { change: create, effect: created, path: "草稿/新文档.md", wrong: "其他/新文档.md" },
    {
      change: {
        kind: "importDocument",
        parentRelPath: "草稿",
        sourcePath: "/inbox/稿.txt",
        name: null,
      },
      effect: { kind: "imported", report },
      path: "草稿/稿 (2).md",
      wrong: "草稿/稿.txt",
    },
    {
      change: { kind: "importBook", sourcePath: "/inbox/书.txt", name: "书" },
      effect: { kind: "imported", report: { ...report, isBook: true } },
      path: "书",
      wrong: "子目录/书",
    },
    { change: rename, effect: { kind: "renamed" }, path: "草稿/新名.md", wrong: "其他/新名.md" },
    {
      change: retitle,
      effect: { kind: "retitled", version: next },
      path: chapter,
      wrong: "示例/正文/上卷/另一章.md",
    },
    { change: remove, effect: { kind: "deleted" }, path: relPath, wrong: "另一个.md" },
    {
      change: { kind: "saveDraftAs", id: "opaque-1", title: "复原" },
      effect: { kind: "exported" },
      path: "复原.md",
      wrong: "子目录/复原.md",
    },
    {
      change: { kind: "discardDraft", id: "opaque-1", draftRelPath: "旧稿.md" },
      effect: { kind: "discarded" },
      path: "旧稿.md",
      wrong: "子目录/旧稿.md",
    },
    {
      change: { kind: "saveDocumentAs", title: "独立副本", content: "冲突时的本地正文" },
      effect: { kind: "exported" },
      path: "独立副本.md",
      wrong: "子目录/独立副本.md",
    },
  ];

beforeEach(() => {
  ipc.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: mockExchange(ipc) });
});

describe.each(cases)("vault publication for $change.kind", ({ change, effect, path, wrong }) => {
  it("reports the confirmed effect once and preserves its warning and occupied paths", async () => {
    const reply = committed({ relPath: path, effect, warning: "操作已完成，清理待核实" });
    ipc.mockResolvedValueOnce(reply);
    expect(await desktop.mutate(change, occupied)).toEqual(reply);
    expect(ipc).toHaveBeenCalledExactlyOnceWith("mutate_vault", {
      ...local,
      change,
      openPaths: occupied,
    });
  });

  it("rejects a receipt for a different operation or destination without retrying", async () => {
    const wrongEffect = effect.kind === "deleted" ? created : { kind: "deleted" };
    ipc.mockResolvedValueOnce(committed({ relPath: path, effect: wrongEffect, warning: null }));
    expect(await desktop.mutate(change, occupied)).toMatchObject({ status: "unconfirmed" });
    ipc.mockResolvedValueOnce(committed({ relPath: wrong, effect, warning: null }));
    expect(await desktop.mutate(change, occupied)).toMatchObject({ status: "unconfirmed" });
    expect(ipc).toHaveBeenCalledTimes(2);
  });
});

describe("structural command boundary", () => {
  it.each([local, provider])(
    "requires an observed source token before rename or delete on $vaultPath",
    async ({ vaultPath, vaultId }) => {
      const storage = bridge.bindVault(vaultPath, vaultId);
      ipc.mockResolvedValueOnce(expected);
      expect(await storage.sourceToken(selectionFor(relPath), [])).toBe(expected);
      expect(ipc).toHaveBeenCalledExactlyOnceWith("source_token", {
        vaultPath,
        vaultId,
        selection: selectionFor(relPath),
        accepted: [],
      });
      for (const bad of [undefined, null, "", "a".repeat(63), "A".repeat(64), "Z".repeat(64), 1]) {
        ipc.mockResolvedValueOnce(bad);
        await expect(storage.sourceToken(selectionFor(relPath), [])).rejects.toMatchObject({
          code: "protocol",
        });
        const count = ipc.mock.calls.length;
        for (const operation of [remove, rename]) {
          const change = { ...operation, expected: bad as string };
          expect(await storage.mutate(change, [])).toMatchObject({
            status: "rejected",
            code: "protocol",
          });
        }
        expect(ipc).toHaveBeenCalledTimes(count);
      }
      await expect(storage.sourceToken(selectionFor("../非书库.md"), [])).rejects.toMatchObject({
        code: "protocol",
      });
      expect(ipc).toHaveBeenCalledTimes(8);
    },
  );

  it.each([
    { ...local, evidence: { relPath: "草稿/一.md", version: baseline } },
    {
      ...provider,
      evidence: { relPath: "草稿/一.md", version: remote, providerIdentity: identity },
    },
  ])(
    "submits the exact accepted versions of open descendants on $vaultPath",
    async ({ vaultPath, vaultId, evidence }) => {
      const storage = bridge.bindVault(vaultPath, vaultId);
      const accepted = Object.freeze([evidence, { ...evidence, relPath: "草稿/二.md" }]);
      ipc.mockResolvedValueOnce(expected);
      expect(await storage.sourceToken(selectionFor("草稿"), accepted)).toBe(expected);
      expect(ipc).toHaveBeenCalledExactlyOnceWith("source_token", {
        vaultPath,
        vaultId,
        selection: selectionFor("草稿"),
        accepted,
      });
      for (const invalid of [
        [evidence, evidence],
        [{ ...evidence, relPath: "../越界.md" }],
        [{ ...evidence, version: { ...evidence.version, hash: "" } }],
        [
          {
            ...evidence,
            providerIdentity: vaultPath === provider.vaultPath ? undefined : identity,
          },
        ],
      ]) {
        await expect(storage.sourceToken(selectionFor("草稿"), invalid)).rejects.toMatchObject({
          code: "protocol",
        });
      }
      expect(ipc).toHaveBeenCalledTimes(1);
    },
  );

  it.each([desktop, saf])(
    "handles a negative receipt without inferring rejection from transport errors",
    async (storage) => {
      const rejection = { status: "rejected", code: "io", message: "磁盘已满" };
      const uncertain = { status: "unconfirmed", message: "回执丢失，请先核对" };
      ipc
        .mockResolvedValueOnce(rejection)
        .mockRejectedValueOnce(rejection)
        .mockResolvedValueOnce(uncertain);
      expect(await storage.mutate(create, occupied)).toEqual(rejection);
      expect(await storage.mutate(create, occupied)).toMatchObject({ status: "unconfirmed" });
      expect(await storage.mutate(create, occupied)).toEqual(uncertain);
      expect(ipc).toHaveBeenCalledTimes(3);
    },
  );

  it("treats absent or malformed outcomes and contradictory rejection codes as unconfirmed", async () => {
    const ok = { relPath: "草稿/新文档.md", effect: created, warning: null };
    const replies = [
      null,
      undefined,
      {},
      ok,
      committed(null),
      committed({ ...ok, warning: undefined }),
      committed({ ...ok, warning: 0 }),
      committed({ ...ok, effect: null }),
      { status: "unknown", message: "?" },
      { status: "rejected", message: "missing code" },
      { status: "rejected", code: "io", message: " " },
      ...["unknown", "unconfirmed", "write-uncertain", "operation-uncertain", " ", 123].map(
        (code) => ({ status: "rejected", code, message: "?" }),
      ),
    ];
    for (const reply of replies) {
      ipc.mockResolvedValueOnce(reply);
      expect(await desktop.mutate(create, occupied)).toMatchObject({
        status: "unconfirmed",
        message: expect.any(String),
      });
    }
    expect(ipc).toHaveBeenCalledTimes(replies.length);
  });

  it("validates retitle's expected version before dispatch and its returned version after publication", async () => {
    const bad = { ...baseline, hash: "malformed" };
    expect(await desktop.mutate({ ...retitle, expected: bad }, [])).toMatchObject({
      status: "rejected",
      code: "protocol",
    });
    expect(ipc).not.toHaveBeenCalled();
    for (const version of [bad, null, undefined, { ...baseline, fileKey: undefined }]) {
      ipc.mockResolvedValueOnce(
        committed({ relPath: chapter, warning: null, effect: { kind: "retitled", version } }),
      );
      expect(await desktop.mutate(retitle, [])).toMatchObject({ status: "unconfirmed" });
    }
    expect(ipc).toHaveBeenCalledTimes(4);
  });

  it("checks a delayed receipt against the original request even if the caller mutates it", async () => {
    const change = { ...create };
    ipc.mockResolvedValueOnce(
      committed({ relPath: "另一处/新文档.md", effect: created, warning: null }),
    );
    const write = desktop.mutate(change, []);
    Object.assign(change, { parentRelPath: "另一处" });
    expect(await write).toMatchObject({ status: "unconfirmed" });
    const mutable = { ...retitle, expected: { ...baseline } };
    ipc.mockResolvedValueOnce(
      committed({
        relPath: chapter,
        effect: { kind: "retitled", version: { ...next, fileKey: undefined } },
        warning: null,
      }),
    );
    const renameTitle = desktop.mutate(mutable, []);
    Reflect.deleteProperty(mutable.expected, "fileKey");
    expect(await renameTitle).toMatchObject({ status: "unconfirmed" });
    expect(ipc).toHaveBeenCalledTimes(2);
  });

  it("does not accept an invalid import report or the other import kind", async () => {
    const change = {
      kind: "importDocument",
      sourcePath: "/a.txt",
      parentRelPath: null,
      name: null,
    } as const;
    const malformed = [
      null,
      {},
      { ...report, isBook: true },
      { ...report, chapters: -1 },
      { ...report, volumes: 0.5 },
      { ...report, warnings: [false] },
      { ...report, sourceNewline: "mixed" },
      { ...report, sourceEncoding: "" },
      { ...report, lossy: 1 },
    ];
    for (const wrong of malformed) {
      ipc.mockResolvedValueOnce(
        committed({ relPath, effect: { kind: "imported", report: wrong }, warning: null }),
      );
      expect(await desktop.mutate(change, [])).toMatchObject({ status: "unconfirmed" });
    }
    expect(ipc).toHaveBeenCalledTimes(malformed.length);
  });

  it("does not dispatch invalid relative paths or an empty draft id", async () => {
    for (const invalid of [
      "",
      "/file.md",
      "../outside.md",
      "x//file.md",
      ".lore/index.md",
      "x\\y.md",
      "x\u007f.md",
    ]) {
      expect(await desktop.mutate({ ...remove, relPath: invalid }, [])).toMatchObject({
        status: "rejected",
        code: "protocol",
      });
      expect(await desktop.mutate({ ...create, parentRelPath: invalid }, [])).toMatchObject({
        status: "rejected",
        code: "protocol",
      });
      expect(await desktop.mutate(create, [invalid])).toMatchObject({
        status: "rejected",
        code: "protocol",
      });
    }
    expect(await desktop.mutate({ kind: "saveDraftAs", id: " ", title: "稿" }, [])).toMatchObject({
      status: "rejected",
      code: "protocol",
    });
    expect(
      await desktop.mutate({ kind: "discardDraft", id: " ", draftRelPath: "旧稿.md" }, []),
    ).toMatchObject({
      status: "rejected",
      code: "protocol",
    });
    expect(
      await desktop.mutate(
        { kind: "discardDraft", id: "a".repeat(64), draftRelPath: "../越界.md" },
        [],
      ),
    ).toMatchObject({ status: "rejected", code: "protocol" });
    for (const bad of [
      { kind: "saveDocumentAs", title: " ", content: "" },
      { kind: "saveDocumentAs", title: "副本", content: null },
    ]) {
      expect(await desktop.mutate(bad as unknown as VaultMutation, [])).toMatchObject({
        status: "rejected",
        code: "protocol",
      });
    }
    expect(ipc).not.toHaveBeenCalled();
  });

  it("keeps sibling opens available only when local rename leaves are predictable", async () => {
    const book = { ...rename, relPath: "旧书", newName: "新书" };
    expect(desktop.affectedPaths(book)).toEqual(["旧书", "新书", "新书.md"]);
    const upperCase = { ...rename, newName: " 新-名01.MD " };
    expect(desktop.affectedPaths(upperCase)).toEqual([
      rename.relPath,
      "草稿/新-名01.MD",
      "草稿/新-名01.md",
    ]);
    expect(saf.affectedPaths(upperCase)).toEqual([
      rename.relPath,
      "草稿/新-名01.MD",
      "草稿/新-名01.MD.md",
    ]);
    for (const name of [
      "é\u0301",
      ".md",
      "路径/需要净化",
      "字".repeat(61),
      "NUL",
      "com2.MD",
      "CON",
    ]) {
      expect(desktop.affectedPaths({ ...rename, newName: name })).toBeNull();
    }
    ipc.mockResolvedValueOnce(
      committed({ relPath: "草稿/同级.md", effect: { kind: "renamed" }, warning: null }),
    );
    expect(await desktop.mutate(rename, occupied)).toMatchObject({ status: "unconfirmed" });
    ipc.mockResolvedValueOnce(
      committed({ relPath: "草稿/路径_需要净化.md", effect: { kind: "renamed" }, warning: null }),
    );
    expect(await desktop.mutate({ ...rename, newName: "路径/需要净化" }, occupied)).toMatchObject({
      status: "committed",
    });
  });

  it("uses the opaque provider tree and exact candidate paths for SAF operations", async () => {
    expect(desktop.affectedPaths(rename)).toEqual([rename.relPath, "草稿/新名", "草稿/新名.md"]);
    expect(desktop.affectedPaths(create)).toBeNull();
    expect(desktop.affectedPaths(retitle)).toEqual([chapter]);
    expect(desktop.affectedPaths(remove)).toEqual([relPath]);
    expect(
      desktop.affectedPaths({ kind: "saveDocumentAs", title: "独立副本", content: "" }),
    ).toBeNull();
    expect(saf.affectedPaths(rename)).toEqual([rename.relPath, "草稿/新名", "草稿/新名.md"]);
    expect(saf.affectedPaths(create)).toEqual(["草稿/新文档.md"]);
    expect(saf.affectedPaths({ kind: "saveDocumentAs", title: "独立副本", content: "" })).toEqual([
      "独立副本.md",
    ]);
    const receipt = committed({
      relPath: "草稿/新名.md",
      effect: { kind: "renamed" },
      warning: null,
    });
    ipc.mockResolvedValueOnce(receipt);
    expect(await saf.mutate(rename, occupied)).toEqual(receipt);
    expect(ipc).toHaveBeenCalledExactlyOnceWith("mutate_vault", {
      ...provider,
      change: rename,
      openPaths: occupied,
    });
    ipc.mockResolvedValueOnce(committed({ ...receipt.value, relPath: "草稿/无关.md" }));
    expect(await saf.mutate(rename, occupied)).toMatchObject({ status: "unconfirmed" });
    ipc.mockResolvedValueOnce(
      committed({ relPath: "草稿/无关.md", effect: created, warning: null }),
    );
    expect(await saf.mutate(create, occupied)).toMatchObject({ status: "unconfirmed" });
    expect(ipc).toHaveBeenCalledTimes(3);
  });
});
