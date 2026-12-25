import { ref } from "vue";

import { describe, expect, it, vi } from "vitest";

import type { HostBridge, VaultTree } from "@loreapp/host";
import type { DocumentId, DocumentStatus } from "@loreapp/mod-api";

import { createVaultActions, type PathChange, type VaultActionsDeps } from "../vault-actions";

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
    waitForPendingOpens: vi.fn(async () => undefined),
    withClosedPaths: (_affected: unknown, rename: () => Promise<unknown>) => rename(),
    snapshot: vi.fn(() => ({ tabs: [...tabs], activeId, revision: 0 })),
    getActiveId: vi.fn(() => activeId),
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
      tree: {} as VaultTree,
      relPath: "notes/renamed.md",
    })),
    deleteEntry: vi.fn(async () => ({ tree: {} as VaultTree })),
  } as unknown as HostBridge;
  const errorMessage = ref<string | null>(null);
  const pathChange = ref<PathChange | null>(null);
  const deps: VaultActionsDeps = {
    bridge,
    documents: documents as unknown as VaultActionsDeps["documents"],
    editorCore: {
      flushPendingChanges: vi.fn(async () => undefined),
    } as unknown as VaultActionsDeps["editorCore"],
    vaultPath: ref<string | null>("/vault"),
    vaultId: ref("local-vault"),
    busy: ref(false),
    loading: ref(false),
    tree: ref<VaultTree | null>(null),
    expandedBooks: ref<Record<string, boolean>>({}),
    expandedVolumes: ref<Record<string, boolean>>({}),
    errorMessage,
    pathChange,
    lastCreatedPath: ref<string | null>(null),
    importReport: ref(null),
    applyTree: vi.fn(),
    openEntry: vi.fn(async () => true),
    persistSession: vi.fn(),
    suspendSession: vi.fn(),
    resumeSession: vi.fn(),
  };
  return { deps, bridge, documents, errorMessage, pathChange };
}

describe("createVaultActions", () => {
  it("cancels deletion when an affected tab cannot be saved first", async () => {
    const context = setup([tab("notes/a.md", { hasUnsaved: true, saveState: "dirty" })]);
    context.documents.save.mockResolvedValueOnce(false);
    const actions = createVaultActions(context.deps);

    await expect(actions.deleteEntry("notes/a.md")).resolves.toBe(false);

    expect(context.bridge.deleteEntry).not.toHaveBeenCalled();
    expect(context.documents.close).not.toHaveBeenCalled();
    expect(context.deps.suspendSession).not.toHaveBeenCalled();
    expect(context.errorMessage.value).toContain("未能保存");
  });

  it("restores tabs and session state when a tab fails to close before deletion", async () => {
    const context = setup([tab("notes/a.md")]);
    context.documents.close.mockImplementationOnce(async () => undefined);
    const actions = createVaultActions(context.deps);

    await expect(actions.deleteEntry("notes/a.md")).resolves.toBe(false);

    expect(context.bridge.deleteEntry).not.toHaveBeenCalled();
    expect(context.deps.suspendSession).toHaveBeenCalledTimes(1);
    expect(context.deps.resumeSession).toHaveBeenCalledTimes(1);
    expect(context.documents.open).toHaveBeenCalledWith(
      "notes/a.md",
      expect.objectContaining({ activate: false }),
    );
    expect(context.deps.persistSession).toHaveBeenCalledTimes(1);
    expect(context.errorMessage.value).toBe("有标签未能关闭，已取消操作。");
  });

  it("reopens affected tabs at their old path when renaming fails", async () => {
    const context = setup([tab("notes/a.md")]);
    vi.mocked(context.bridge.renameEntry).mockRejectedValueOnce(new Error("disk full"));
    const actions = createVaultActions(context.deps);

    await expect(actions.renameEntry("notes/a.md", "renamed.md")).resolves.toBe(false);

    expect(context.pathChange.value).toBeNull();
    expect(context.deps.suspendSession).toHaveBeenCalledTimes(1);
    expect(context.deps.resumeSession).toHaveBeenCalledTimes(1);
    expect(context.documents.open).toHaveBeenCalledWith(
      "notes/a.md",
      expect.objectContaining({ activate: false }),
    );
    expect(context.deps.persistSession).toHaveBeenCalledTimes(1);
    expect(context.errorMessage.value).toBe("重命名失败：disk full");
  });
});
