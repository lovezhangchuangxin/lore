import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EntryTarget } from "../actions";
import { useEntryActions } from "../useEntryActions";
import { setup } from "./fixtures/setup";
import { CHAPTER_A, committed, rejected } from "./fixtures/workbench";

const chapter: EntryTarget = { kind: "chapter", relPath: CHAPTER_A, title: "新标题" };

describe("shared workbench entry actions", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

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
