import { mockExchange } from "./fixtures/exchange";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createHostBridge, type SaveMode } from "../index";
import { buildFrame, validHeader } from "./fixtures/open-file";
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
const localInput = { relPath, content: "稿", mode: { checked: baseline } };
const providerInput = {
  relPath,
  content: "稿",
  mode: { checked: remote },
  providerIdentity: identity,
};
const next = {
  mtimeMs: 1001,
  hash: "acaaba4b3c9402431f0dd2c253592209ec6be24d7c4eb33770ccdb87b82bf277",
  fileKey: "d".repeat(64),
};
const providers = [
  { name: "local", ...local, input: localInput, version: next },
  { name: "SAF", ...provider, input: providerInput, version: { ...remote, hash: next.hash } },
];

beforeEach(() => {
  ipc.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: mockExchange(ipc) });
});

describe("binding documents to a vault", () => {
  it.each(providers)(
    "keeps image reads in the attached $name vault",
    async ({ vaultPath, vaultId }) => {
      const storage = createHostBridge().bindVault(vaultPath, vaultId);
      await expect(storage.readImage("../a.png")).rejects.toMatchObject({ code: "protocol" });
      await expect(storage.readImage("notes.md")).rejects.toMatchObject({
        code: "unsupported-format",
      });
      expect(ipc).not.toHaveBeenCalled();
      ipc.mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer);
      await expect(storage.readImage("图片/灯.jpg")).resolves.toBe("data:image/jpeg;base64,AQID");
      expect(ipc).toHaveBeenCalledWith("read_document_image", {
        vaultPath,
        relPath: "图片/灯.jpg",
      });
    },
  );
  it("rejects delayed responses bound to another document and a missing provider identity", async () => {
    const frame = buildFrame({ ...validHeader, relPath: "B.md", kind: "document" }, "正文");
    ipc.mockResolvedValueOnce(frame).mockResolvedValueOnce(frame);
    const bridge = createHostBridge();
    await expect(
      bridge.bindVault(local.vaultPath, local.vaultId).open("A.md"),
    ).rejects.toMatchObject({ code: "protocol" });
    await expect(
      bridge.bindVault(provider.vaultPath, provider.vaultId).open("B.md"),
    ).rejects.toMatchObject({ code: "protocol" });
    expect(ipc).toHaveBeenNthCalledWith(1, "open_file", {
      vaultPath: local.vaultPath,
      relPath: "A.md",
    });
    expect(ipc).toHaveBeenNthCalledWith(2, "open_file", {
      vaultPath: provider.vaultPath,
      relPath: "B.md",
    });
  });

  it.each(providers)(
    "preserves raw version clues and provider identities on $name",
    async ({ vaultPath, vaultId, input }) => {
      const meta = {
        ...validHeader,
        relPath,
        ...input.mode.checked,
        ...(vaultPath === provider.vaultPath ? { providerIdentity: identity } : {}),
      };
      ipc.mockResolvedValueOnce(new Uint8Array(buildFrame(meta, "正文")));
      await expect(createHostBridge().bindVault(vaultPath, vaultId).open(relPath)).resolves.toEqual(
        { meta, content: "正文" },
      );
      expect(ipc).toHaveBeenCalledExactlyOnceWith("open_file", { vaultPath, relPath });
    },
  );

  it.each([
    { hash: "abc" },
    { hash: "z".repeat(64) },
    { mtimeMs: -1 },
    { fileKey: null },
    { fileKey: "not-a-digest" },
  ])("rejects an invalid on-disk version before opening (%j)", async (bad) => {
    ipc.mockResolvedValueOnce(buildFrame({ ...validHeader, relPath, ...bad }, "正文"));
    await expect(
      createHostBridge().bindVault(local.vaultPath, local.vaultId).open(relPath),
    ).rejects.toMatchObject({ code: "protocol" });
  });

  it.each([null, {}, { vaultId: "" }, { vaultId: 1 }])(
    "does not invent a missing registration (%j)",
    async (registration) => {
      ipc.mockResolvedValueOnce(registration);
      await expect(createHostBridge().registerVault(local.vaultPath)).rejects.toMatchObject({
        code: "protocol",
      });
      expect(ipc).toHaveBeenCalledExactlyOnceWith("register_vault", { vaultPath: local.vaultPath });
    },
  );
});

describe("checked and explicit saves", () => {
  it("requires the accepted provider identity even on overwrite and never leaks it into a desktop save", async () => {
    const bridge = createHostBridge();
    const saf = bridge.bindVault(provider.vaultPath, provider.vaultId);
    const desktop = bridge.bindVault(local.vaultPath, local.vaultId);
    const input = { relPath, content: "稿", mode: { overwrite: remote } };
    for (const invalid of [undefined, "", " ", 42, "opaque", "A".repeat(64)]) {
      await expect(
        saf.save({ ...input, providerIdentity: invalid as string }),
      ).rejects.toMatchObject({ code: "conflict" });
    }
    expect(ipc).not.toHaveBeenCalled();
    const receipt = { version: { ...remote, hash: next.hash }, warning: null };
    ipc
      .mockResolvedValueOnce(committed(receipt))
      .mockResolvedValueOnce(committed({ version: next, warning: null }));
    expect(await saf.save({ ...input, providerIdentity: identity })).toEqual(receipt);
    expect(ipc).toHaveBeenCalledExactlyOnceWith("save_file", {
      ...provider,
      ...input,
      expectedIdentity: identity,
    });
    const explicit = { ...input, mode: { overwrite: baseline } };
    await desktop.save({ ...explicit, providerIdentity: "should-not-leak" });
    expect(ipc).toHaveBeenLastCalledWith("save_file", { ...local, ...explicit });
    expect(ipc).toHaveBeenCalledTimes(2);
  });

  it.each(providers)(
    "refuses implicit modes and broken baselines before dispatch on $name",
    async ({ vaultPath, vaultId, input }) => {
      const storage = createHostBridge().bindVault(vaultPath, vaultId);
      for (const mode of [
        undefined,
        null,
        {},
        "overwrite",
        { checked: baseline, overwrite: baseline },
        { checked: { mtimeMs: 1 } },
        { overwrite: { hash: baseline.hash } },
        { checked: { ...baseline, mtimeMs: -1 } },
        { checked: { ...baseline, mtimeMs: 0.2 } },
        { checked: { ...baseline, fileKey: "bad" } },
        { overwrite: { ...baseline, hash: "x".repeat(64) } },
        { overwrite: null },
      ]) {
        await expect(storage.save({ ...input, mode: mode as SaveMode })).rejects.toMatchObject({
          code: "protocol",
        });
      }
      expect(ipc).not.toHaveBeenCalled();
    },
  );

  it.each(providers)(
    "keeps a commit separate from cleanup warnings on $name",
    async ({ vaultPath, vaultId, input, version }) => {
      const receipt = { version, warning: "正文已保存，清理未确认。" };
      ipc.mockResolvedValueOnce(committed(receipt));
      const storage = createHostBridge().bindVault(vaultPath, vaultId);
      await expect(storage.save(input)).resolves.toEqual(receipt);
      expect(ipc).toHaveBeenCalledExactlyOnceWith("save_file", {
        vaultPath,
        vaultId,
        relPath,
        content: "稿",
        mode: input.mode,
        ...(vaultPath === provider.vaultPath ? { expectedIdentity: identity } : {}),
      });
    },
  );

  it.each(providers)(
    "keeps confirmed rejections distinct from missing replies on $name",
    async ({ vaultPath, vaultId, input }) => {
      const storage = createHostBridge().bindVault(vaultPath, vaultId);
      const failure = { code: "io", message: "磁盘已满" };
      ipc.mockResolvedValueOnce({ status: "rejected", ...failure });
      await expect(storage.save(input)).rejects.toMatchObject(failure);
      const notStarted = {
        code: "write-not-started",
        message: "尚未开始写入：无法打开提供方输出流。",
      };
      ipc.mockResolvedValueOnce({ status: "rejected", ...notStarted });
      await expect(storage.save(input)).rejects.toMatchObject(notStarted);
      ipc.mockRejectedValueOnce(failure);
      await expect(storage.save(input)).rejects.toMatchObject({ code: "unconfirmed" });
      ipc.mockResolvedValueOnce({ status: "unconfirmed", message: "回读失败" });
      await expect(storage.save(input)).rejects.toMatchObject({
        code: "unconfirmed",
        message: "回读失败",
      });
      expect(ipc).toHaveBeenCalledTimes(4);
    },
  );

  it.each(providers)(
    "treats empty, incomplete and mistyped receipts as unconfirmed on $name",
    async ({ vaultPath, vaultId, input, version }) => {
      const storage = createHostBridge().bindVault(vaultPath, vaultId);
      const badVersions = [
        null,
        {},
        { mtimeMs: 0 },
        { hash: "only" },
        { mtimeMs: 0, hash: "" },
        { ...version, mtimeMs: -1 },
        { ...version, mtimeMs: Number.MAX_SAFE_INTEGER + 1 },
        { ...version, hash: 123 },
        { ...version, hash: "f".repeat(63) },
        { ...version, fileKey: 123 },
      ];
      const replies = [
        undefined,
        null,
        {},
        { version, warning: null },
        committed(null),
        committed({ version }),
        committed({ version, warning: false }),
        committed({ relPath, effect: { kind: "created" }, warning: null }),
        ...badVersions.map((invalid) => committed({ version: invalid, warning: null })),
      ];
      for (const reply of replies) {
        ipc.mockResolvedValueOnce(reply);
        await expect(storage.save(input)).rejects.toMatchObject({ code: "unconfirmed" });
      }
      expect(ipc).toHaveBeenCalledTimes(replies.length);
    },
  );

  it("requires the provider's raw-byte version throughout open, save and source review", async () => {
    const saf = createHostBridge().bindVault(provider.vaultPath, provider.vaultId);
    const bad = [
      { ...remote, mtimeMs: 1 },
      { ...remote, fileKey: baseline.fileKey },
      { ...remote, hash: "A".repeat(64) },
    ];
    for (const version of bad) {
      ipc.mockResolvedValueOnce(
        buildFrame({ ...validHeader, relPath, ...version, providerIdentity: identity }, "正文"),
      );
      await expect(saf.open(relPath)).rejects.toMatchObject({ code: "protocol" });
      await expect(
        saf.save({ ...providerInput, mode: { checked: version } }),
      ).rejects.toMatchObject({ code: "protocol" });
      await expect(
        saf.sourceToken(
          { kind: "document", relPath, entryKey: identity, title: "条目", files: [] },
          [{ relPath, version, providerIdentity: identity }],
        ),
      ).rejects.toMatchObject({ code: "protocol" });
      ipc.mockResolvedValueOnce(committed({ version, warning: null }));
      await expect(saf.save(providerInput)).rejects.toMatchObject({ code: "unconfirmed" });
    }
    expect(ipc).toHaveBeenCalledTimes(2 * bad.length);
  });

  it("keeps the submitted identity requirement during a delayed save", async () => {
    ipc.mockResolvedValueOnce(committed({ version: remote, warning: null }));
    const desktop = createHostBridge().bindVault(local.vaultPath, local.vaultId);
    const accepted = { ...baseline };
    const pending = desktop.save({ ...localInput, mode: { checked: accepted } });
    Reflect.deleteProperty(accepted, "fileKey");
    await expect(pending).rejects.toMatchObject({ code: "unconfirmed" });
    expect(ipc).toHaveBeenCalledTimes(1);
  });

  it("does not lose a previously known file key on publication", async () => {
    ipc.mockResolvedValueOnce(committed({ version: remote, warning: null }));
    const desktop = createHostBridge().bindVault(local.vaultPath, local.vaultId);
    await expect(desktop.save(localInput)).rejects.toMatchObject({ code: "unconfirmed" });
    expect(ipc).toHaveBeenCalledTimes(1);
  });
});
