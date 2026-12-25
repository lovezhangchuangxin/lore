import type { Ref } from "vue";

import { HostError, type HostBridge, type ImportReport, type VaultTree } from "@loreapp/host";
import type { EditorCore } from "@loreapp/editor-kernel";
import type { DocumentId } from "@loreapp/mod-api";
import type { DocumentsService } from "@loreapp/kernel";

import { findVolume, mapPath, pathAffected, titleLookup } from "./tree";

function errorText(error: unknown): string {
  if (error instanceof HostError) {
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

export { errorText };

interface DetachedTab {
  readonly id: DocumentId;
  readonly title: string;
}

interface Detached {
  readonly tabs: readonly DetachedTab[];
  readonly activeId: DocumentId | null;
  suspended: boolean;
}

export interface PathChange {
  readonly from: string;
  readonly to: string | null;
}

type VaultDocuments = Pick<
  DocumentsService,
  | "waitForPendingOpens"
  | "withClosedPaths"
  | "snapshot"
  | "getActiveId"
  | "save"
  | "close"
  | "open"
  | "activate"
>;

export interface VaultActionsDeps {
  readonly bridge: HostBridge;
  readonly documents: VaultDocuments;
  readonly editorCore: Pick<EditorCore, "flushPendingChanges">;
  readonly vaultPath: Ref<string | null>;
  readonly vaultId: Ref<string | null>;
  readonly busy: Ref<boolean>;
  readonly loading: Ref<boolean>;
  readonly tree: Ref<VaultTree | null>;
  readonly expandedBooks: Ref<Record<string, boolean>>;
  readonly expandedVolumes: Ref<Record<string, boolean>>;
  readonly errorMessage: Ref<string | null>;
  readonly pathChange: Ref<PathChange | null>;
  readonly lastCreatedPath: Ref<string | null>;
  readonly importReport: Ref<ImportReport | null>;
  readonly applyTree: (tree: VaultTree) => void;
  readonly openEntry: (relPath: DocumentId, title: string) => Promise<boolean>;
  readonly persistSession: () => void;
  readonly suspendSession: () => void;
  readonly resumeSession: () => void;
}

/**
 * Vault entry mutations plus the save/close/reopen flow for tabs affected by
 * path changes. Kept outside `useWorkbench` so it can be unit-tested with a
 * fake host bridge and document service.
 */
export function createVaultActions(deps: VaultActionsDeps) {
  const {
    bridge,
    documents,
    editorCore,
    vaultPath,
    vaultId,
    busy,
    loading,
    tree,
    expandedBooks,
    expandedVolumes,
    errorMessage,
    pathChange,
    lastCreatedPath,
    importReport,
    applyTree,
    openEntry,
    persistSession,
    suspendSession,
    resumeSession,
  } = deps;

  async function reopenDetached(detached: Detached, mapId: (id: string) => string): Promise<void> {
    if (detached.tabs.length === 0) {
      return;
    }
    const titles = titleLookup(tree.value);
    const failed: string[] = [];
    for (const tab of detached.tabs) {
      const id = mapId(tab.id);
      try {
        await documents.open(id, {
          title: titles.get(id) ?? tab.title,
          activate: false,
        });
      } catch (error) {
        failed.push(`${tab.title}：${errorText(error)}`);
      }
    }
    const mappedActive = detached.activeId === null ? null : mapId(detached.activeId);
    if (mappedActive && documents.snapshot().tabs.some((tab) => tab.id === mappedActive)) {
      await documents.activate(mappedActive);
    }
    if (failed.length > 0) {
      errorMessage.value = `部分标签未能重新打开：${failed.join("；")}`;
    }
  }

  /**
   * Save and close every tab affected by a path change. Returns null (with a
   * user-facing reason) when an edit cannot be written safely first.
   */
  async function detachAffected(target: string): Promise<Detached | null> {
    // A slow open or session restore may still be reading this path. Let it
    // land first so the tab is included in the save/close set.
    await documents.waitForPendingOpens((id) => pathAffected(id, target));
    await editorCore.flushPendingChanges();
    const affected = documents.snapshot().tabs.filter((tab) => pathAffected(tab.id, target));
    const records = affected.map((tab) => ({ id: tab.id, title: tab.title }));
    const active = documents.getActiveId();
    if (affected.length === 0) {
      return { tabs: [], activeId: null, suspended: false };
    }
    // Preflight: save every affected tab before closing any of them.
    for (const tab of affected) {
      if (tab.pending !== null || (tab.hasUnsaved && tab.saveState === "error")) {
        errorMessage.value = `“${tab.title}”还有未处理的保存确认或保存错误，请先处理后重试。`;
        return null;
      }
      if (tab.hasUnsaved) {
        const saved = await documents.save(tab.id);
        const current = documents.snapshot().tabs.find((item) => item.id === tab.id);
        if (!saved || !current || current.hasUnsaved || current.pending !== null) {
          errorMessage.value = `“${tab.title}”未能保存，已取消操作。请先处理该标签后重试。`;
          return null;
        }
      }
    }
    suspendSession();
    for (const tab of affected) {
      await documents.close(tab.id);
    }
    const stillOpen = documents
      .snapshot()
      .tabs.filter((tab) => affected.some((item) => item.id === tab.id));
    if (stillOpen.length > 0) {
      resumeSession();
      await reopenDetached(
        {
          tabs: records,
          activeId: active,
          suspended: false,
        },
        (id) => id,
      );
      persistSession();
      errorMessage.value = "有标签未能关闭，已取消操作。";
      return null;
    }
    return { tabs: records, activeId: active, suspended: true };
  }

  async function finishDetached(
    detached: Detached,
    mapId: (id: string) => string,
    reopen = true,
  ): Promise<void> {
    try {
      if (reopen) {
        await reopenDetached(detached, mapId);
      }
    } finally {
      if (detached.suspended) {
        detached.suspended = false;
        resumeSession();
      }
      persistSession();
    }
  }

  async function runMutation(what: string, action: () => Promise<boolean>): Promise<boolean> {
    if (busy.value || loading.value) {
      return false;
    }
    busy.value = true;
    errorMessage.value = null;
    pathChange.value = null;
    lastCreatedPath.value = null;
    try {
      return await action();
    } catch (error) {
      errorMessage.value = `${what}失败：${errorText(error)}`;
      return false;
    } finally {
      busy.value = false;
    }
  }

  function createBook(name: string): Promise<boolean> {
    return runMutation("新建书", async () => {
      if (vaultPath.value === null) return false;
      const result = await bridge.createBook(vaultPath.value, name);
      applyTree(result.tree);
      expandedBooks.value = { ...expandedBooks.value, [result.relPath]: true };
      return true;
    });
  }

  function createVolume(bookRelPath: string, name: string): Promise<boolean> {
    return runMutation("新建卷", async () => {
      if (vaultPath.value === null) return false;
      const result = await bridge.createVolume(vaultPath.value, bookRelPath, name);
      applyTree(result.tree);
      expandedBooks.value = { ...expandedBooks.value, [bookRelPath]: true };
      return true;
    });
  }

  function createChapter(
    bookRelPath: string,
    title: string,
    volume: string | null,
  ): Promise<boolean> {
    return runMutation("新建章节", async () => {
      if (vaultPath.value === null) return false;
      const result = await bridge.createChapter(vaultPath.value, bookRelPath, title, volume);
      applyTree(result.tree);
      expandedBooks.value = { ...expandedBooks.value, [bookRelPath]: true };
      // Open the volume the chapter landed in, so that the new row is in view.
      const target = volume === null ? undefined : findVolume(tree.value, bookRelPath, volume);
      if (target) {
        expandedVolumes.value = { ...expandedVolumes.value, [target.relPath]: true };
      }
      lastCreatedPath.value = result.relPath;
      await openEntry(result.relPath, titleLookup(tree.value).get(result.relPath) ?? title);
      return true;
    });
  }

  function createDirectory(parentRelPath: string | null, name: string): Promise<boolean> {
    return runMutation("新建目录", async () => {
      if (vaultPath.value === null) return false;
      const result = await bridge.createDirectory(vaultPath.value, parentRelPath, name);
      applyTree(result.tree);
      if (parentRelPath && tree.value?.books.some((book) => book.relPath === parentRelPath)) {
        expandedBooks.value = { ...expandedBooks.value, [parentRelPath]: true };
      }
      return true;
    });
  }

  function createDocument(parentRelPath: string | null, title: string): Promise<boolean> {
    return runMutation("新建文档", async () => {
      if (vaultPath.value === null) return false;
      const result = await bridge.createDocument(vaultPath.value, parentRelPath, title);
      applyTree(result.tree);
      const titleOfDocument = titleLookup(tree.value).get(result.relPath) ?? title;
      lastCreatedPath.value = result.relPath;
      await openEntry(result.relPath, titleOfDocument);
      return true;
    });
  }

  function renameEntry(relPath: string, newName: string): Promise<boolean> {
    return runMutation("重命名", async () => {
      const path = vaultPath.value;
      const id = vaultId.value;
      if (path === null || id === null) return false;
      const detached = await detachAffected(relPath);
      if (detached === null) return false;
      let destination = relPath;
      try {
        const result = await documents.withClosedPaths(
          (tabId) => pathAffected(tabId, relPath),
          () => bridge.renameEntry(path, id, relPath, newName),
        );
        destination = result.relPath;
        applyTree(result.tree);
        pathChange.value = { from: relPath, to: destination };
        return true;
      } finally {
        await finishDetached(detached, (tabId) => mapPath(tabId, relPath, destination));
      }
    });
  }

  function renameChapterTitle(relPath: string, title: string): Promise<boolean> {
    return runMutation("修改章节标题", async () => {
      if (vaultPath.value === null) return false;
      const detached = await detachAffected(relPath);
      if (detached === null) return false;
      try {
        const result = await bridge.renameChapterTitle(vaultPath.value, relPath, title);
        applyTree(result.tree);
        await finishDetached(detached, (id) => id);
        return true;
      } catch (error) {
        await finishDetached(detached, (id) => id);
        throw error;
      }
    });
  }

  function deleteEntry(relPath: string): Promise<boolean> {
    return runMutation("删除", async () => {
      if (vaultPath.value === null) return false;
      const detached = await detachAffected(relPath);
      if (detached === null) return false;
      try {
        const result = await bridge.deleteEntry(vaultPath.value, relPath);
        applyTree(result.tree);
        pathChange.value = { from: relPath, to: null };
        await finishDetached(detached, (id) => id, false);
        return true;
      } catch (error) {
        await finishDetached(detached, (id) => id);
        throw error;
      }
    });
  }

  function importBook(sourcePath: string, name: string): Promise<boolean> {
    return runMutation("导入书", async () => {
      if (vaultPath.value === null) return false;
      const result = await bridge.importBookFromTxt(vaultPath.value, sourcePath, name);
      applyTree(result.tree);
      expandedBooks.value = { ...expandedBooks.value, [result.relPath]: true };
      importReport.value = result.report;
      return true;
    });
  }

  function importDocument(
    sourcePath: string,
    parentRelPath: string | null,
    name: string | null,
  ): Promise<boolean> {
    return runMutation("导入文档", async () => {
      if (vaultPath.value === null) return false;
      const result = await bridge.importDocument(vaultPath.value, sourcePath, parentRelPath, name);
      applyTree(result.tree);
      lastCreatedPath.value = result.relPath;
      await openEntry(result.relPath, titleLookup(tree.value).get(result.relPath) ?? "导入文档");
      importReport.value = result.report;
      return true;
    });
  }

  function pickImportFile(kind: "book" | "document"): Promise<string | null> {
    return bridge.pickImportFile(kind).catch((error: unknown) => {
      errorMessage.value = `选择文件失败：${errorText(error)}`;
      return null;
    });
  }

  return {
    createBook,
    createVolume,
    createChapter,
    createDirectory,
    createDocument,
    renameEntry,
    renameChapterTitle,
    deleteEntry,
    pickImportFile,
    importBook,
    importDocument,
  };
}
