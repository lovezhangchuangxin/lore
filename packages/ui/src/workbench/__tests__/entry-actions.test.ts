import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EntryTarget } from "../actions";
import { useEntryActions } from "../useEntryActions";
import { setup } from "./fixtures/setup";
import { CHAPTER_A, committed, rejected } from "./fixtures/workbench";

const chapter: EntryTarget = { kind: "chapter", relPath: CHAPTER_A, title: "新标题" };

describe("shared workbench entry actions", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it.each(["/b", "/a"])(
    "expires a creation form on reattachment to %s, even at the same path",
    async (path) => {
      const { store, host, shell } = setup();
      await store.chooseVault();
      const mutate = vi
        .spyOn(host.storage, "mutate")
        .mockResolvedValue(committed("示例书/大纲.md", { kind: "created" }));
      const entries = shell.run(() => useEntryActions(store))!;
      entries.newDocument("示例书");
      const old = entries.prompt.value!;

      host.setPicker(path);
      await store.chooseVault();
      expect(store.vaultPath.value).toBe(path);
      expect(entries.prompt.value).toBeNull();
      await expect(old.apply("大纲")).resolves.toBe(false);
      await entries.submitPrompt("大纲");
      expect(mutate).not.toHaveBeenCalled();

      entries.newDocument("示例书");
      await entries.submitPrompt("大纲");
      expect(mutate).toHaveBeenCalledOnce();
      expect(entries.prompt.value).toBeNull();
    },
  );

  it.each([null, "/b"])(
    "keeps the original form if the switch to %s is cancelled or fails",
    async (path) => {
      const { store, host, shell } = setup();
      await store.chooseVault();
      const mutate = vi
        .spyOn(host.storage, "mutate")
        .mockResolvedValue(committed("新书", { kind: "created" }));
      const entries = shell.run(() => useEntryActions(store))!;
      entries.newBook();
      const original = entries.prompt.value;
      host.setPicker(path);
      if (path) vi.spyOn(host.bridge, "scanVault").mockRejectedValueOnce(new Error("预扫失败"));
      const switching = store.chooseVault();
      entries.newDirectory(null);
      await entries.submitPrompt("新书");
      await switching;
      expect(store.vaultPath.value).toBe("/a");
      if (path) expect(store.errorMessage.value).toContain("预扫失败");
      expect(entries.prompt.value).toBe(original);
      expect(mutate).not.toHaveBeenCalled();
      await entries.submitPrompt("新书");
      expect(mutate.mock.calls.map(([change]) => change)).toEqual([
        { kind: "createBook", name: "新书" },
      ]);
    },
  );

  it("drops a prepared delete and its menu when the same vault is reopened", async () => {
    const { store, host, shell } = setup();
    await store.chooseVault();
    const mutate = vi.spyOn(host.storage, "mutate");
    const closeMenu = vi.fn();
    const entries = shell.run(() => useEntryActions(store, { closeMenu }))!;
    await entries.performAction(chapter, "delete");
    const original = entries.confirm.value!;
    await store.chooseVault();
    expect(closeMenu).toHaveBeenCalled();
    expect(entries.confirm.value).toBeNull();
    await expect(original.apply()).resolves.toBe(false);
    await entries.submitConfirm();
    expect(mutate).not.toHaveBeenCalled();
  });

  it.each([
    ["rename", "新标题", "retitle"],
    ["rename-file", "第1章 初入", "rename"],
  ] as const)(
    "binds %s to its original source until the prompt closes",
    async (action, initial, kind) => {
      const { store, host } = setup();
      await store.chooseVault();
      const source = vi.spyOn(host.storage, "sourceToken");
      const mutate = vi.spyOn(host.storage, "mutate").mockResolvedValue(rejected("名称重复"));
      const entries = useEntryActions(store);

      await entries.performAction(chapter, action);
      expect(entries.prompt.value?.initial).toBe(initial);
      expect(source).toHaveBeenCalledOnce();
      expect(mutate).not.toHaveBeenCalled();
      await entries.submitPrompt("第一次");
      expect(entries.prompt.value).not.toBeNull();
      await entries.submitPrompt("第二次");
      expect(source).toHaveBeenCalledOnce();
      expect(mutate.mock.calls.map(([change]) => change.kind)).toEqual([kind, kind]);
      expect(mutate.mock.calls[1]?.[0]).toMatchObject(
        kind === "retitle" ? { title: "第二次" } : { newName: "第二次" },
      );
    },
  );

  it("dismisses the delete confirmation when the host cannot confirm the result", async () => {
    const { store, host } = setup();
    await store.chooseVault();
    const mutate = vi.spyOn(host.storage, "mutate").mockResolvedValue({
      status: "unconfirmed",
      message: "未收到回执",
    });
    const entries = useEntryActions(store);
    await entries.performAction(chapter, "delete");
    expect(mutate).not.toHaveBeenCalled();
    await entries.submitConfirm();
    expect(store.operationUncertain.value).toBe(true);
    expect(entries.confirm.value).toBeNull();
    await entries.submitConfirm();
    expect(mutate).toHaveBeenCalledOnce();
  });

  it("navigates on mobile only after document creation succeeds", async () => {
    const { store, host } = setup({ shellKind: "mobile" });
    await store.chooseVault();
    const openCreatedDocument = vi.fn();
    const entries = useEntryActions(store, { openCreatedDocument });
    vi.spyOn(host.storage, "mutate")
      .mockResolvedValueOnce(rejected("文件已存在"))
      .mockResolvedValueOnce(committed("修订.md", { kind: "created" }));

    entries.newDocument(null);
    await entries.submitPrompt("旧稿");
    expect(openCreatedDocument).not.toHaveBeenCalled();
    await entries.submitPrompt("修订");
    expect(entries.prompt.value).toBeNull();
    expect(store.activeId.value).toBe("修订.md");
    expect(openCreatedDocument).toHaveBeenCalledOnce();
  });

  it("keeps an Android document's URI and parent across name conflicts without reopening the picker", async () => {
    const { store, host } = setup({ shellKind: "mobile" });
    await store.chooseVault();
    const source = "content://provider/document/opaque%3A523";
    const pick = vi.spyOn(store, "pickImportFile").mockResolvedValue(source);
    const mutate = vi.spyOn(host.storage, "mutate").mockResolvedValue(rejected("文件已存在"));
    const entries = useEntryActions(store, { needsImportName: () => true });
    await entries.importDocumentInto("设定");
    expect(entries.prompt.value?.initial).toBe("");
    expect(mutate).not.toHaveBeenCalled();
    await entries.submitPrompt("地图");
    expect(entries.prompt.value).not.toBeNull();
    await entries.submitPrompt("地图修订版");
    expect(pick).toHaveBeenCalledOnce();
    expect(mutate.mock.calls.map(([change]) => change)).toEqual(
      ["地图", "地图修订版"].map((name) => ({
        kind: "importDocument",
        parentRelPath: "设定",
        sourcePath: source,
        name,
      })),
    );
  });
});
