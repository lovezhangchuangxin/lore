import { describe, expect, it, vi } from "vitest";

import { HostError, type HostBridge } from "@loreapp/host";
import type { DocumentId, DocumentStatus } from "@loreapp/mod-api";

import { createVaultActions, type VaultActionsDeps } from "../vault-actions";
import { createVaultState } from "../vault-state";

function tab(id: string, overrides: Partial<DocumentStatus> = {}): DocumentStatus {
  return {
    id,
    title: id,
    kind: "document",
    saveState: "saved",
    hasUnsaved: false,
    wordCount: 0,
    encoding: "UTF-8",
    newline: "lf",
    bom: false,
    lossy: false,
    needsNormalization: false,
    saveError: null,
    conflict: false,
    pending: null,
    recovery: null,
    recoveryError: null,
    ...overrides,
  };
}

function setup(initialTabs: DocumentStatus[]) {
  let tabs = [...initialTabs];
  let activeId: DocumentId | null = initialTabs.at(-1)?.id ?? null;
  const documents = {
    getDiskVersion: vi.fn(() => ({ mtimeMs: 42, hash: "accepted" })),
    waitForPendingOpens: vi.fn(async () => undefined),
    withClosedPaths: (_affected: unknown, rename: () => Promise<unknown>) => rename(),
    snapshot: vi.fn(() => ({ tabs: [...tabs], activeId, revision: 0 })),
    save: vi.fn(async () => true),
    close: vi.fn(async (id: DocumentId) => {
      tabs = tabs.filter((entry) => entry.id !== id);
      if (activeId === id) {
        activeId = tabs.at(-1)?.id ?? null;
      }
    }),
    open: vi.fn(async (id: DocumentId, options?: { title?: string }) => {
      if (!tabs.some((entry) => entry.id === id)) {
        tabs.push(tab(id, { title: options?.title ?? id }));
      }
    }),
    activate: vi.fn(async (id: DocumentId) => {
      activeId = id;
    }),
  };
  const bridge = {
    renameEntry: vi.fn(async () => ({
      relPath: "notes/renamed.md",
    })),
    deleteEntry: vi.fn(async () => undefined),
  } as unknown as HostBridge;
  const state = createVaultState();
  state.current.value = { path: "/vault", id: "local-vault" };
  const deferred = vi.fn();
  const deps: VaultActionsDeps = {
    bridge,
    documents: documents as unknown as VaultActionsDeps["documents"],
    editorCore: { flushPendingChanges: vi.fn(async () => undefined) },
    state,
    sessions: {
      deferPersistence(action) {
        deferred();
        return action();
      },
    },
    openEntry: vi.fn(async () => true),
  };
  return {
    deps,
    bridge,
    documents,
    deferred,
    errorMessage: state.errorMessage,
    pathChange: state.pathChange,
  };
}

describe("createVaultActions", () => {
  it("submits the accepted editor baseline for title changes and reopens on conflict", async () => {
    const id = "书/正文/初稿.md";
    const context = setup([tab(id, { kind: "chapter" })]);
    context.bridge.renameChapterTitle = vi
      .fn()
      .mockRejectedValue(new HostError("conflict", "章节已修改"));
    const actions = createVaultActions(context.deps);
    expect(await actions.renameChapterTitle(id, "新标题")).toBe(false);
    expect(context.bridge.renameChapterTitle).toHaveBeenCalledExactlyOnceWith(
      "/vault",
      id,
      "新标题",
      { mtimeMs: 42, hash: "accepted" },
    );
    expect(context.documents.open).toHaveBeenCalledOnce();
    expect(context.errorMessage.value).toContain("章节已修改");
  });

  it.each(["rename", "title", "delete"] as const)(
    "keeps the committed %s when refresh fails",
    async (operation) => {
      const id = "书/正文/章.md";
      const context = setup([tab(id, { kind: "chapter" })]);
      const { bridge, documents } = context;
      bridge.scanVault = vi.fn().mockRejectedValue(new Error("offline"));
      bridge.renameChapterTitle = vi.fn().mockResolvedValue({ mtimeMs: 43, hash: "new" });
      const actions = createVaultActions(context.deps);
      const ok = await {
        rename: () => actions.renameEntry(id, "renamed.md"),
        title: () => actions.renameChapterTitle(id, "新标题"),
        delete: () => actions.deleteEntry(id),
      }[operation]();
      expect(ok).toBe(true);
      expect(bridge.scanVault).toHaveBeenCalledOnce();
      expect(context.errorMessage.value).toContain("列表刷新失败");
      if (operation === "delete") {
        expect(bridge.deleteEntry).toHaveBeenCalledOnce();
        expect(documents.open).not.toHaveBeenCalled();
      } else {
        expect(
          operation === "rename" ? bridge.renameEntry : bridge.renameChapterTitle,
        ).toHaveBeenCalledOnce();
        expect(documents.open).toHaveBeenCalledExactlyOnceWith(
          operation === "rename" ? "notes/renamed.md" : id,
          expect.anything(),
        );
      }
    },
  );

  it("cancels deletion when an affected tab cannot be saved first", async () => {
    const context = setup([tab("notes/a.md", { hasUnsaved: true, saveState: "dirty" })]);
    context.documents.save.mockResolvedValueOnce(false);
    const actions = createVaultActions(context.deps);

    await expect(actions.deleteEntry("notes/a.md")).resolves.toBe(false);

    expect(context.bridge.deleteEntry).not.toHaveBeenCalled();
    expect(context.documents.close).not.toHaveBeenCalled();
    expect(context.deferred).not.toHaveBeenCalled();
    expect(context.errorMessage.value).toContain("未能保存");
  });

  it("restores tabs and session state when a tab fails to close before deletion", async () => {
    const context = setup([tab("notes/a.md")]);
    context.documents.close.mockImplementationOnce(async () => undefined);
    const actions = createVaultActions(context.deps);

    await expect(actions.deleteEntry("notes/a.md")).resolves.toBe(false);

    expect(context.bridge.deleteEntry).not.toHaveBeenCalled();
    expect(context.deferred).toHaveBeenCalledTimes(1);
    expect(context.documents.open).toHaveBeenCalledWith(
      "notes/a.md",
      expect.objectContaining({ activate: false }),
    );
    expect(context.errorMessage.value).toBe("有标签未能关闭，已取消操作。");
  });

  it("reopens affected tabs at their old path when renaming fails", async () => {
    const context = setup([tab("notes/a.md")]);
    vi.mocked(context.bridge.renameEntry).mockRejectedValueOnce(new Error("disk full"));
    const actions = createVaultActions(context.deps);

    await expect(actions.renameEntry("notes/a.md", "renamed.md")).resolves.toBe(false);

    expect(context.pathChange.value).toBeNull();
    expect(context.deferred).toHaveBeenCalledTimes(1);
    expect(context.documents.open).toHaveBeenCalledWith(
      "notes/a.md",
      expect.objectContaining({ activate: false }),
    );
    expect(context.errorMessage.value).toBe("重命名失败：disk full");
  });

  it.each(["operation-uncertain", "unknown"])(
    "rescans once and never reopens a guessed path after a %s response",
    async (code) => {
      const context = setup([tab("notes/a.md")]);
      context.deps.state.current.value = { path: "content://provider/tree/1", id: "test" };
      const tree = { books: [], directories: [], documents: [], notices: [] };
      context.bridge.scanVault = vi.fn().mockResolvedValue(tree);
      vi.mocked(context.bridge.renameEntry).mockRejectedValueOnce(new HostError(code, "需核对"));
      await expect(createVaultActions(context.deps).renameEntry("notes/a.md", "new")).resolves.toBe(
        false,
      );
      expect(context.documents.open).not.toHaveBeenCalled();
      expect(context.bridge.renameEntry).toHaveBeenCalledOnce();
      expect(context.bridge.scanVault).toHaveBeenCalledOnce();
      expect(context.deps.state.tree.value).toBe(tree);
      expect(context.deps.state.operationUncertain.value).toBe(true);
      expect(context.errorMessage.value).toContain("已重新扫描");
    },
  );
});
