import type { EditorCore } from "@loreapp/editor-kernel";
import {
  HostError,
  type CreateResult,
  type HostBridge,
  type ImportReport,
  type VaultTree,
  type SaveResult,
} from "@loreapp/host";
import type { DocumentsService } from "@loreapp/kernel";
import type { DocumentId, DocumentStatus } from "@loreapp/mod-api";

import { requiresExplicitOverwrite } from "./document-store";
import { errorText } from "./format";
import type { WorkbenchSessions } from "./sessions";
import { findVolume, mapPath, pathAffected, titleLookup } from "./tree";
import type { AttachedVault, VaultState } from "./vault-state";

export type { PathChange } from "./vault-state";

export interface VaultActionsDeps {
  readonly bridge: HostBridge;
  readonly documents: Pick<
    DocumentsService,
    | "getDiskVersion"
    | "waitForPendingOpens"
    | "withClosedPaths"
    | "snapshot"
    | "save"
    | "close"
    | "open"
    | "activate"
  >;
  readonly editorCore: Pick<EditorCore, "flushPendingChanges">;
  readonly state: VaultState;
  readonly sessions: Pick<WorkbenchSessions, "deferPersistence">;
  readonly openEntry: (relPath: DocumentId, title: string) => Promise<boolean>;
}

type CreatedEntry = CreateResult & { report?: ImportReport };
/** A missing destination leaves the path unchanged. null means deletion. */
type ChangedEntry = { relPath?: string | null; tree?: VaultTree };

function uncertain(error: unknown, vault: AttachedVault): error is HostError {
  return (
    error instanceof HostError &&
    (error.code === "operation-uncertain" ||
      (requiresExplicitOverwrite(vault.path) && error.code === "unknown"))
  );
}

export function createVaultActions(deps: VaultActionsDeps) {
  const { bridge, documents, editorCore, state, sessions, openEntry } = deps;
  const { current, busy, loading, errorMessage, pathChange, lastCreatedPath } = state;

  async function runMutation(
    what: string,
    action: (vault: AttachedVault) => Promise<boolean>,
  ): Promise<boolean> {
    const vault = current.value;
    if (!vault || busy.value || loading.value) return false;
    busy.value = true;
    state.operationUncertain.value = false;
    errorMessage.value = null;
    pathChange.value = null;
    lastCreatedPath.value = null;
    try {
      const ok = await action(vault);
      return current.value === vault && ok;
    } catch (error) {
      if (current.value === vault && uncertain(error, vault)) {
        state.operationUncertain.value = true;
        errorMessage.value = error.message;
        try {
          const tree = await bridge.scanVault(vault.path);
          if (current.value === vault) {
            state.applyTree(tree);
            errorMessage.value =
              what + "结果需要核对，已重新扫描书库。请检查实际文件和本机恢复记录。" + error.message;
          }
        } catch (cause) {
          if (current.value === vault) errorMessage.value = error.message + errorText(cause);
        }
        return false;
      }
      if (current.value === vault) errorMessage.value = `${what}失败：${errorText(error)}`;
      return false;
    } finally {
      busy.value = false;
    }
  }

  function createEntry(
    what: string,
    create: (path: string) => Promise<CreatedEntry>,
    reveal: (result: CreatedEntry) => void | Promise<void>,
    destination?: string,
  ): Promise<boolean> {
    return runMutation(what, async (vault) => {
      // A deleted provider file can still have a live or loading tab. Never
      // adopt that tab as the editor for a newly created object at its path.
      const result =
        destination && requiresExplicitOverwrite(vault.path)
          ? await documents.withClosedPaths(
              (id) => pathAffected(id, destination),
              () => {
                if (current.value !== vault) throw new Error("书库已变更，已取消新建。");
                return create(vault.path);
              },
              "新建",
            )
          : await create(vault.path);
      if (current.value !== vault) return false;
      state.applyTree(result.tree);
      // Let the editor take focus before the report moves it to the confirmation button.
      await reveal(result);
      if (current.value !== vault) return false;
      if (result.report) state.importReport.value = result.report;
      return true;
    });
  }

  async function openCreated({ tree, relPath }: CreatedEntry, fallback: string): Promise<void> {
    lastCreatedPath.value = relPath;
    await openEntry(relPath, titleLookup(tree).get(relPath) ?? fallback);
  }

  async function reopenTabs(
    vault: AttachedVault,
    tabs: readonly DocumentStatus[],
    activeId: DocumentId | null,
    from: string,
    to: string,
  ): Promise<void> {
    if (!tabs.length) return;
    const titles = titleLookup(state.tree.value);
    const failed: string[] = [];
    for (const tab of tabs) {
      if (current.value !== vault) return;
      const id = mapPath(tab.id, from, to);
      try {
        await documents.open(id, { title: titles.get(id) ?? tab.title, activate: false });
      } catch (error) {
        failed.push(`${tab.title}：${errorText(error)}`);
      }
    }
    if (current.value !== vault) return;
    const active = activeId === null ? null : mapPath(activeId, from, to);
    if (active && documents.snapshot().tabs.some((tab) => tab.id === active)) {
      await documents.activate(active);
    }
    if (current.value === vault && failed.length) {
      errorMessage.value = `部分标签未能重新打开：${failed.join("；")}`;
    }
  }

  /** Save the entire affected set before closing even the first tab. */
  async function saveAffected(
    vault: AttachedVault,
    tabs: readonly DocumentStatus[],
  ): Promise<boolean> {
    for (const tab of tabs) {
      if (tab.pending !== null || (tab.hasUnsaved && tab.saveState === "error")) {
        errorMessage.value = `“${tab.title}”还有未处理的保存确认或保存错误，请先处理后重试。`;
        return false;
      }
      if (tab.hasUnsaved) {
        const saved = await documents.save(tab.id);
        if (current.value !== vault) return false;
        const after = documents.snapshot().tabs.find((item) => item.id === tab.id);
        if (!saved || !after || after.hasUnsaved || after.pending !== null) {
          errorMessage.value = `“${tab.title}”未能保存，已取消操作。请先处理该标签后重试。`;
          return false;
        }
      }
    }
    return true;
  }

  function changePath(
    operation: "重命名" | "删除" | "修改章节标题",
    target: string,
    change: (vault: AttachedVault, version?: SaveResult) => Promise<ChangedEntry>,
    destinations: readonly string[] = [],
  ): Promise<boolean> {
    return runMutation(operation, async (vault) => {
      await documents.waitForPendingOpens((id) => pathAffected(id, target));
      if (current.value !== vault) return false;
      await editorCore.flushPendingChanges();
      if (current.value !== vault) return false;
      const { tabs, activeId } = documents.snapshot();
      const affected = tabs.filter((tab) => pathAffected(tab.id, target));
      if (!(await saveAffected(vault, affected))) return false;

      const version = documents.getDiskVersion(target);
      return sessions.deferPersistence(async () => {
        // Until the host confirms a new path, any failure restores the old one.
        let destination: string | null = target;
        try {
          for (const tab of affected) {
            if (current.value !== vault) return false;
            await documents.close(tab.id);
          }
          if (current.value !== vault) return false;
          if (documents.snapshot().tabs.some((tab) => pathAffected(tab.id, target))) {
            errorMessage.value = "有标签未能关闭，已取消操作。";
            return false;
          }
          const result = await documents.withClosedPaths(
            (id) =>
              pathAffected(id, target) ||
              (requiresExplicitOverwrite(vault.path) &&
                destinations.some((candidate) => pathAffected(id, candidate))),
            () => {
              if (current.value !== vault) throw new Error(`书库已变更，已取消${operation}。`);
              return change(vault, version);
            },
            operation,
          );
          if (current.value !== vault) return false;
          if (result.relPath !== undefined) {
            destination = result.relPath;
            pathChange.value = { from: target, to: destination };
          }
          // The local command has committed. Only the SAF provider already
          // returns the tree it verified as part of the operation.
          try {
            const tree = result.tree ?? (await bridge.scanVault(vault.path));
            if (current.value !== vault) return false;
            state.applyTree(tree);
          } catch (error) {
            if (current.value !== vault) return false;
            errorMessage.value =
              operation + "已完成，列表刷新失败，请刷新书库。" + errorText(error);
          }
          return true;
        } catch (error) {
          // Reopening the old name could attach a different document to this tab.
          if (uncertain(error, vault)) destination = null;
          throw error;
        } finally {
          if (current.value === vault && destination !== null) {
            await reopenTabs(vault, affected, activeId, target, destination);
          }
        }
      });
    });
  }

  async function pickImportFile(kind: "book" | "document"): Promise<string | null> {
    const vault = current.value;
    if (!vault) return null;
    try {
      const file = await bridge.pickImportFile(kind);
      return current.value === vault ? file : null;
    } catch (error) {
      if (current.value === vault) errorMessage.value = `选择文件失败：${errorText(error)}`;
      return null;
    }
  }

  return {
    pickImportFile,
    createBook(name: string) {
      return createEntry(
        "新建书",
        (path) => bridge.createBook(path, name),
        ({ relPath }) => state.expandBook(relPath),
      );
    },
    createVolume(book: string, name: string) {
      return createEntry(
        "新建卷",
        (path) => bridge.createVolume(path, book, name),
        () => state.expandBook(book),
      );
    },
    createChapter(book: string, title: string, volume: string | null) {
      return createEntry(
        "新建章节",
        (path) => bridge.createChapter(path, book, title, volume),
        (result) => {
          state.expandBook(book);
          const target = volume === null ? undefined : findVolume(result.tree, book, volume);
          if (target) state.expandVolume(target.relPath);
          return openCreated(result, title);
        },
      );
    },
    createDirectory(parent: string | null, name: string) {
      return createEntry(
        "新建目录",
        (path) => bridge.createDirectory(path, parent, name),
        ({ tree }) => {
          if (parent && tree.books.some((book) => book.relPath === parent))
            state.expandBook(parent);
        },
        (parent ? parent + "/" : "") + name.trim(),
      );
    },
    createDocument(parent: string | null, title: string) {
      return createEntry(
        "新建文档",
        (path) => bridge.createDocument(path, parent, title),
        (result) => openCreated(result, title),
        (parent ? parent + "/" : "") + title.trim() + ".md",
      );
    },
    importBook(source: string, name: string) {
      return createEntry(
        "导入书",
        (path) => bridge.importBookFromTxt(path, source, name),
        ({ relPath }) => state.expandBook(relPath),
      );
    },
    importDocument(source: string, parent: string | null, name: string | null) {
      return createEntry(
        "导入文档",
        (path) => bridge.importDocument(path, source, parent, name),
        (result) => openCreated(result, "导入文档"),
      );
    },
    renameEntry(relPath: string, newName: string) {
      // Rust decides the actual kind and filename after re-enumerating the
      // provider. Protect both directory and normalized Markdown candidates.
      const prefix = relPath.slice(0, relPath.lastIndexOf("/") + 1);
      const destinations = [
        prefix + newName.trim(),
        prefix + newName.replace(/\.md$/i, "").trim() + ".md",
      ];
      return changePath(
        "重命名",
        relPath,
        (vault) => bridge.renameEntry(vault.path, vault.id, relPath, newName),
        destinations,
      );
    },
    renameChapterTitle(relPath: string, title: string) {
      return changePath("修改章节标题", relPath, async (vault, version) => {
        const { mtimeMs, hash } = version ?? (await bridge.openFile(vault.path, relPath)).meta;
        if (current.value !== vault) throw new Error("书库已变更，已取消修改章节标题。");
        await bridge.renameChapterTitle(vault.path, relPath, title, { mtimeMs, hash });
        return {};
      });
    },
    deleteEntry(relPath: string) {
      return changePath("删除", relPath, async ({ path }) => {
        await bridge.deleteEntry(path, relPath);
        return { relPath: null };
      });
    },
  };
}
