import { beforeEach, describe, expect, it, vi } from "vitest";

import { HostError, type VaultStorage } from "@loreapp/host";
import { createBridge, committed, rejected, sourceToken } from "./fixtures/workbench";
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
    unconfirmed: false,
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
    waitForPendingOpens: vi.fn(async () => undefined),
    withClosedPaths: (_affected: unknown, change: (paths: string[]) => Promise<unknown>) =>
      change(tabs.map((entry) => entry.id)),
    withReservedPaths: (change: (paths: string[]) => Promise<unknown>) =>
      change(tabs.map((entry) => entry.id)),
    snapshot: vi.fn(() => ({ tabs: [...tabs], activeId, revision: 0 })),
    prepareSources: vi.fn(async (ids: readonly string[]) =>
      ids.map((relPath) => ({ relPath, version: { mtimeMs: 42, hash: "accepted" } })),
    ),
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
    getText: vi.fn(() => ""),
  };
  const { bridge, storage } = createBridge();
  const mutate = vi.fn<VaultStorage["mutate"]>(async (change) => {
    switch (change.kind) {
      case "rename":
        return committed("notes/renamed.md", { kind: "renamed" });
      case "delete":
        return committed(change.relPath, { kind: "deleted" });
      case "retitle":
        return committed(change.relPath, {
          kind: "retitled",
          version: { mtimeMs: 43, hash: "new" },
        });
      default:
        throw new Error("unexpected change");
    }
  });
  storage.mutate = mutate;
  const state = createVaultState();
  state.current.value = {
    path: "/vault",
    id: "local-vault",
    storage: bridge.bindVault("/vault", "local-vault"),
  };
  state.tree.value = {
    books: [],
    directories: [],
    documents: initialTabs.map((entry) => ({
      entryKey: "e".repeat(64),
      title: entry.id.slice(entry.id.lastIndexOf("/") + 1).replace(/\.md$/u, ""),
      relPath: entry.id,
      fileName: entry.id.slice(entry.id.lastIndexOf("/") + 1),
    })),
    notices: [],
  };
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
    mutate,
    bridge,
    documents,
    deferred,
    errorMessage: state.errorMessage,
    pathChange: state.pathChange,
  };
}

describe("createVaultActions", () => {
  beforeEach(() => localStorage.clear());
  it("saves conflicted editor text as a fresh document without closing the old tab", async () => {
    const id = "书/正文/初稿.md";
    const context = setup([
      tab(id, { kind: "chapter", conflict: true, saveState: "error", hasUnsaved: true }),
    ]);
    context.documents.getText.mockReturnValue("本地待保存正文");
    context.mutate.mockResolvedValueOnce(committed("副本.md", { kind: "exported" }));
    const actions = createVaultActions(context.deps);
    expect(await actions.saveAsTab(id, "副本")).toBe(true);
    expect(context.mutate).toHaveBeenCalledExactlyOnceWith(
      { kind: "saveDocumentAs", title: "副本", content: "本地待保存正文" },
      [id],
    );
    expect(context.documents.close).not.toHaveBeenCalled();
    expect(context.deps.openEntry).toHaveBeenCalledExactlyOnceWith("副本.md", "副本");
    expect(context.deps.state.lastCreatedPath.value).toBe("副本.md");
    expect(context.deps.state.tree.value).not.toBeNull();
    expect(context.documents.snapshot().tabs.map((entry) => entry.id)).toEqual([id]);
  });

  it("does not submit save-as after its source tab was closed", async () => {
    const context = setup([]);
    const actions = createVaultActions(context.deps);
    expect(await actions.saveAsTab("已关闭.md", "副本")).toBe(false);
    expect(context.mutate).not.toHaveBeenCalled();
    expect(context.errorMessage.value).toContain("已关闭");
  });

  it("submits the accepted editor baseline for title changes and reopens on conflict", async () => {
    const id = "书/正文/初稿.md";
    const context = setup([tab(id, { kind: "chapter" })]);
    context.mutate.mockResolvedValueOnce(rejected("章节已修改", "conflict"));
    const actions = createVaultActions(context.deps);
    const prepared = await actions.prepareEntry(id, "retitle");
    expect(prepared).not.toBeNull();
    expect(await prepared!.apply("新标题")).toBe(false);
    expect(context.mutate).toHaveBeenCalledExactlyOnceWith(
      {
        kind: "retitle",
        relPath: id,
        title: "新标题",
        expected: { mtimeMs: 42, hash: "accepted" },
        sourceToken,
      },
      [],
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

      const actions = createVaultActions(context.deps);
      const prepared = await actions.prepareEntry(
        id,
        operation === "title" ? "retitle" : operation,
      );
      expect(prepared).not.toBeNull();
      const ok = await {
        rename: () => prepared!.apply("renamed.md"),
        title: () => prepared!.apply("新标题"),
        delete: () => prepared!.apply(),
      }[operation]();
      expect(ok).toBe(true);
      expect(bridge.scanVault).toHaveBeenCalledOnce();
      expect(context.errorMessage.value).toContain("列表刷新失败");
      expect(context.mutate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          kind: operation === "title" ? "retitle" : operation,
          relPath: id,
        }),
        [],
      );
      if (operation === "delete") {
        expect(documents.open).not.toHaveBeenCalled();
      } else {
        expect(documents.open).toHaveBeenCalledExactlyOnceWith(
          operation === "rename" ? "notes/renamed.md" : id,
          expect.anything(),
        );
      }
    },
  );

  it("cancels deletion when an affected tab cannot be saved first", async () => {
    const context = setup([tab("notes/a.md", { hasUnsaved: true, saveState: "dirty" })]);
    context.documents.prepareSources.mockRejectedValueOnce(new Error("该文档未能保存"));
    const actions = createVaultActions(context.deps);

    await expect(actions.prepareEntry("notes/a.md", "delete")).resolves.toBeNull();

    expect(context.mutate).not.toHaveBeenCalled();
    expect(context.documents.close).not.toHaveBeenCalled();
    expect(context.deferred).not.toHaveBeenCalled();
    expect(context.errorMessage.value).toContain("未能保存");
  });

  it("restores tabs and session state when a tab fails to close before deletion", async () => {
    const context = setup([tab("notes/a.md")]);
    context.documents.close.mockImplementationOnce(async () => undefined);
    const actions = createVaultActions(context.deps);
    const prepared = await actions.prepareEntry("notes/a.md", "delete");
    expect(prepared).not.toBeNull();
    await expect(prepared!.apply()).resolves.toBe(false);

    expect(context.mutate).not.toHaveBeenCalled();
    expect(context.deferred).toHaveBeenCalledTimes(1);
    expect(context.documents.open).toHaveBeenCalledWith(
      "notes/a.md",
      expect.objectContaining({ activate: false }),
    );
    expect(context.errorMessage.value).toBe("有标签未能关闭，已取消操作。");
  });

  it("reopens affected tabs at their old path when renaming fails", async () => {
    const context = setup([tab("notes/a.md")]);
    context.mutate.mockResolvedValueOnce(rejected("disk full"));
    const actions = createVaultActions(context.deps);
    const prepared = await actions.prepareEntry("notes/a.md", "rename");
    expect(prepared).not.toBeNull();

    await expect(prepared!.apply("renamed.md")).resolves.toBe(false);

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
      const path = "content://provider/tree/1";
      context.deps.state.current.value = {
        path,
        id: "test",
        storage: context.bridge.bindVault(path, "test"),
      };
      const tree = {
        books: [],
        directories: [],
        documents: [
          {
            entryKey: "e".repeat(64),
            title: "a",
            relPath: "notes/a.md",
            fileName: "a.md",
          },
        ],
        notices: [],
      };
      context.deps.state.applyTree(tree);
      context.bridge.scanVault = vi.fn().mockResolvedValue(tree);
      vi.mocked(context.mutate).mockRejectedValueOnce(new HostError(code, "需核对"));
      const actions = createVaultActions(context.deps);
      const prepared = await actions.prepareEntry("notes/a.md", "rename");
      expect(prepared).not.toBeNull();
      await expect(prepared!.apply("new")).resolves.toBe(false);
      expect(context.documents.open).not.toHaveBeenCalled();
      expect(context.mutate).toHaveBeenCalledOnce();
      expect(context.bridge.scanVault).toHaveBeenCalledOnce();
      expect(context.deps.state.tree.value).toBe(tree);
      expect(context.deps.state.operationUncertain.value).toBe(true);
      expect(context.errorMessage.value).toContain("已重新扫描");
    },
  );
});
