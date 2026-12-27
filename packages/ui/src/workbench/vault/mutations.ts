import type { EditorCore } from "@loreapp/editor-kernel";
import type {
  HostBridge,
  MutationReceipt,
  SaveResult,
  SourceVersion,
  VaultMutation,
  WriteOutcome,
} from "@loreapp/host";
import type { DocumentsService } from "@loreapp/kernel";
import type { DocumentId, DocumentStatus } from "@loreapp/mod-api";

import { errorText } from "../format";
import { sourceSelection, sourceTitle, withAcceptedVersions } from "./source-selection";
import { createPendingOperations } from "./pending-operations";
import type { WorkbenchSessions } from "./sessions";
import { findVolume, mapPath, pathAffected, pathsOverlap, titleLookup } from "../tree";
import type { AttachedVault, VaultState } from "./state";
import {
  beginReview,
  draftExportAllowed,
  finishReview,
  mutationLabels as labels,
  readReview,
  restoreReview,
} from "./write-review";

export interface VaultActionsDeps {
  readonly bridge: HostBridge;
  readonly documents: Pick<
    DocumentsService,
    | "waitForPendingOpens"
    | "withClosedPaths"
    | "withReservedPaths"
    | "snapshot"
    | "prepareSources"
    | "close"
    | "open"
    | "activate"
    | "getText"
  >;
  readonly editorCore: Pick<EditorCore, "flushPendingChanges">;
  readonly state: VaultState;
  readonly sessions: Pick<WorkbenchSessions, "deferPersistence">;
  readonly openEntry: (relPath: DocumentId, title: string) => Promise<boolean>;
}

type EntryChange = Extract<VaultMutation, { relPath: string }>;

async function acceptedVersion(
  vault: AttachedVault,
  relPath: string,
  versions: readonly SourceVersion[],
): Promise<SaveResult> {
  const accepted = versions.find((item) => item.relPath === relPath);
  if (accepted)
    return {
      mtimeMs: accepted.version.mtimeMs,
      hash: accepted.version.hash,
      fileKey: accepted.version.fileKey,
    };
  const { mtimeMs, hash, fileKey } = (await vault.storage.open(relPath)).meta;
  return { mtimeMs, hash, fileKey };
}

export function createVaultActions(deps: VaultActionsDeps) {
  const { bridge, documents, editorCore, state, sessions, openEntry } = deps;
  const {
    current,
    busy,
    loading,
    errorMessage,
    pathChange,
    lastCreatedPath,
    operationUncertain,
    pendingRename,
  } = state;

  async function refresh(vault: AttachedVault, warnings: string[]): Promise<boolean> {
    try {
      const tree = await bridge.scanVault(vault.path);
      if (current.value !== vault) return false;
      state.applyTree(tree);
      return true;
    } catch (error) {
      warnings.push("列表刷新失败，请刷新书库。" + errorText(error));
      return false;
    }
  }

  const pending = createPendingOperations(state, documents, refresh);

  async function reopenTabs(
    vault: AttachedVault,
    tabs: readonly DocumentStatus[],
    activeId: DocumentId | null,
    from: string,
    to: string,
    warnings: string[],
  ) {
    if (!tabs.length) return;
    const titles = titleLookup(state.tree.value);
    for (const tab of tabs) {
      if (current.value !== vault) return;
      const id = mapPath(tab.id, from, to);
      try {
        await documents.open(id, { title: titles.get(id) ?? tab.title, activate: false });
      } catch (error) {
        warnings.push("未能重新打开“" + tab.title + "”。" + errorText(error));
      }
    }
    if (current.value !== vault) return;
    const active = activeId === null ? null : mapPath(activeId, from, to);
    if (active && documents.snapshot().tabs.some((tab) => tab.id === active))
      await documents.activate(active);
  }

  async function readyTabs(vault: AttachedVault, source: string) {
    await documents.waitForPendingOpens((id) => pathAffected(id, source));
    if (current.value !== vault) return null;
    await editorCore.flushPendingChanges();
    if (current.value !== vault) return null;
    const { activeId, tabs } = documents.snapshot();
    const affected = tabs.filter((tab) => pathAffected(tab.id, source));
    // Published status can lag the current keystroke. Let the kernel drain its
    // live documents and capture their accepted disk versions in one pass.
    const accepted = await documents.prepareSources(affected.map((tab) => tab.id));
    if (current.value !== vault) return null;
    return { activeId, affected, accepted };
  }

  /** Bind a confirmation to one attachment and the pre-dialog source. Never
   * acquire replacement evidence when retrying the same confirmation. */
  async function prepareEntry(relPath: string, kind: EntryChange["kind"]) {
    const vault = current.value;
    if (!vault || busy.value || loading.value) return null;
    restoreReview(state, vault);
    if (operationUncertain.value) {
      errorMessage.value = state.needsReview.value;
      return null;
    }
    busy.value = true;
    errorMessage.value = null;
    try {
      const tree = state.tree.value;
      if (!tree) throw new Error("书库列表尚未加载，请刷新后重试。");
      const selection = sourceSelection(tree, relPath);
      const ready = await readyTabs(vault, relPath);
      if (!ready) return null;
      const patched = withAcceptedVersions(selection, ready.accepted);
      if (
        (patched.kind === "chapter" || patched.kind === "document") &&
        ready.accepted.some((item) => item.relPath === relPath)
      ) {
        // A pending edit may have changed the displayed heading. The kernel
        // has just written exactly this text, so derive the host's title from it.
        patched.title = sourceTitle(relPath, documents.getText(relPath));
      }
      const token = await documents.withReservedPaths(
        () => vault.storage.sourceToken(patched, ready.accepted),
        "核对",
      );
      const version =
        kind === "retitle" ? await acceptedVersion(vault, relPath, ready.accepted) : null;
      if (current.value !== vault) return null;
      let used = false;
      return {
        async apply(value = ""): Promise<boolean> {
          if (current.value !== vault || used) return false;
          used = true;
          const change: EntryChange =
            version !== null
              ? { kind: "retitle", relPath, title: value, expected: version, sourceToken: token }
              : kind === "delete"
                ? { kind: "delete", relPath, expected: token }
                : { kind: "rename", relPath, newName: value, expected: token };
          const ok = await run(change);
          if (!ok && !operationUncertain.value) used = false;
          return ok;
        },
      };
    } catch (error) {
      if (current.value === vault) errorMessage.value = "无法核对原位置。" + errorText(error);
      return null;
    } finally {
      busy.value = false;
    }
  }

  async function reveal(change: VaultMutation, relPath: string): Promise<boolean> {
    const tree = state.tree.value;
    switch (change.kind) {
      case "createBook":
      case "importBook":
        state.expandBook(relPath);
        return true;
      case "createVolume":
        state.expandBook(change.bookRelPath);
        return true;
      case "createDirectory":
        if (
          change.parentRelPath &&
          tree?.books.some((book) => book.relPath === change.parentRelPath)
        )
          state.expandBook(change.parentRelPath);
        return true;
      case "createChapter": {
        state.expandBook(change.bookRelPath);
        const target = tree && change.volume && findVolume(tree, change.bookRelPath, change.volume);
        if (target) state.expandVolume(target.relPath);
        break;
      }
      case "rename":
      case "delete":
      case "retitle":
      case "discardDraft":
        return true;
      case "saveDocumentAs":
        break;
    }
    return openEntry(
      relPath,
      titleLookup(tree).get(relPath) ?? ("title" in change ? change.title : "导入文档"),
    );
  }

  async function submit(
    vault: AttachedVault,
    change: VaultMutation,
  ): Promise<WriteOutcome<MutationReceipt>> {
    const { storage } = vault;
    const dispatch = async (paths: readonly string[]) => {
      if (current.value !== vault) throw new Error("书库已变更，已取消操作。");
      // Exporting an orphaned draft must stay available while an unrelated
      // operation is waiting for review. It does not clear or replace that
      // marker; the host still checks the chosen name against every plan.
      const existing = readReview(vault);
      const marker =
        change.kind === "saveDraftAs" && existing !== null ? null : beginReview(vault, change.kind);
      if (marker !== null) state.reviewToken.value = marker;
      try {
        const result = await storage.mutate(change, paths);
        if (result.status !== "unconfirmed") {
          if (marker !== null) {
            finishReview(vault, marker);
            if (current.value === vault) {
              state.reviewToken.value = null;
              restoreReview(state, vault);
            }
          }
        }
        return result;
      } catch (error) {
        return { status: "unconfirmed" as const, message: errorText(error) };
      }
    };
    const exact = storage.affectedPaths(change);
    const operation =
      change.kind === "rename"
        ? "重命名"
        : change.kind === "discardDraft"
          ? "删除草稿"
          : change.kind.startsWith("import")
            ? "导入"
            : "新建";
    if (exact)
      return documents.withClosedPaths(
        (id) => exact.some((path) => pathsOverlap(id, path)),
        dispatch,
        change.kind === "delete" || change.kind === "retitle" ? labels[change.kind] : operation,
      );
    return documents.withReservedPaths(
      dispatch,
      operation,
      "relPath" in change ? (id) => pathAffected(id, change.relPath) : undefined,
    );
  }

  /** Exactly one dispatch. Only the typed receipt determines where tabs may
   * reopen. Every subsequent presentation task can fail independently. */
  async function run(change: VaultMutation): Promise<boolean> {
    const vault = current.value;
    if (!vault || busy.value || loading.value) return false;
    restoreReview(state, vault);
    // A draft export stays available when an unrelated rename is awaiting
    // review. A lost export receipt or an unknown marker still blocks retries.
    if (operationUncertain.value && !(change.kind === "saveDraftAs" && draftExportAllowed(state))) {
      errorMessage.value = state.needsReview.value ?? "上次操作有待核对。";
      return false;
    }
    const what = labels[change.kind];
    const source = "relPath" in change ? change.relPath : null;
    busy.value = true;
    errorMessage.value = null;
    pathChange.value = null;
    lastCreatedPath.value = null;
    let committed = false;
    const warnings: string[] = [];
    try {
      const ready = source === null ? null : await readyTabs(vault, source);
      if (source !== null && !ready) return false;
      const active = ready?.activeId ?? null;
      const affected = ready?.affected ?? [];
      if (current.value !== vault) return false;
      const execute = async () => {
        let destination = source;
        let holdTabs = false;
        try {
          for (const tab of affected) {
            if (current.value !== vault) return false;
            await documents.close(tab.id);
          }
          if (current.value !== vault) return false;
          if (
            source !== null &&
            documents.snapshot().tabs.some((tab) => pathAffected(tab.id, source))
          ) {
            errorMessage.value = "有标签未能关闭，已取消操作。";
            return false;
          }
          const result = await submit(vault, change);
          if (current.value !== vault) return false;
          if (result.status === "rejected") {
            errorMessage.value = what + "失败：" + result.message;
            return false;
          }
          if (result.status === "unconfirmed") {
            destination = null;
            await pending.uncertain(vault, what, result.message);
            return false;
          }
          committed = true;
          const { relPath, effect, warning } = result.value;
          if (warning) warnings.push(warning);
          if (source !== null && (effect.kind === "renamed" || effect.kind === "deleted")) {
            destination = effect.kind === "deleted" ? null : relPath;
            pathChange.value = { from: source, to: destination };
          }
          if (source === null && effect.kind !== "discarded") lastCreatedPath.value = relPath;
          await refresh(vault, warnings);
          if (current.value !== vault) return false;
          try {
            if (!(await reveal(change, relPath)))
              warnings.push(errorMessage.value ?? "无法打开已创建的文档。");
          } catch (error) {
            warnings.push("定位条目失败。" + errorText(error));
          } finally {
            // Let the editor take focus before the report's confirmation button.
            if (current.value === vault && effect.kind === "imported")
              state.importReport.value = effect.report;
          }
          if (
            current.value === vault &&
            (pendingRename.value || (warning && effect.kind === "renamed"))
          ) {
            await pending.reviewPlan(vault, warnings);
            if (warning && effect.kind === "renamed" && pendingRename.value !== null)
              holdTabs = true;
          }
          return true;
        } finally {
          if (current.value === vault && source !== null && destination !== null && !holdTabs) {
            try {
              await reopenTabs(vault, affected, active, source, destination, warnings);
            } catch (error) {
              warnings.push("恢复标签失败。" + errorText(error));
            }
          }
        }
      };
      if (source === null) await execute();
      else await sessions.deferPersistence(execute);
    } catch (error) {
      if (committed) warnings.push(errorText(error));
      else if (current.value === vault) errorMessage.value = what + "失败：" + errorText(error);
    } finally {
      if (current.value === vault && warnings.length) {
        const prefix = committed ? what + "已完成，" : (errorMessage.value ?? "");
        errorMessage.value = prefix + warnings.join(" ");
      }
      busy.value = false;
    }
    return current.value === vault && committed;
  }

  /** Save the active editor text to a fresh root document without touching
   * the conflicted original, its other tabs or its recovery records. */
  async function saveAsTab(id: DocumentId, title: string): Promise<boolean> {
    const vault = current.value;
    if (!vault || !documents.snapshot().tabs.some((tab) => tab.id === id)) {
      if (vault && current.value === vault) errorMessage.value = "文档标签已关闭，未能另存。";
      return false;
    }
    return run({ kind: "saveDocumentAs", title, content: documents.getText(id) });
  }

  return {
    ...pending.actions,
    prepareEntry,
    async pickImportFile(kind: "book" | "document") {
      const vault = current.value;
      if (!vault) return null;
      try {
        const file = await bridge.pickImportFile(kind);
        return current.value === vault ? file : null;
      } catch (error) {
        if (current.value === vault) errorMessage.value = "选择文件失败：" + errorText(error);
        return null;
      }
    },
    createBook: (name: string) => run({ kind: "createBook", name }),
    createVolume: (bookRelPath: string, name: string) =>
      run({ kind: "createVolume", bookRelPath, name }),
    createChapter: (bookRelPath: string, title: string, volume: string | null) =>
      run({ kind: "createChapter", bookRelPath, title, volume }),
    createDirectory: (parentRelPath: string | null, name: string) =>
      run({ kind: "createDirectory", parentRelPath, name }),
    createDocument: (parentRelPath: string | null, title: string) =>
      run({ kind: "createDocument", parentRelPath, title }),
    importBook: (sourcePath: string, name: string) => run({ kind: "importBook", sourcePath, name }),
    importDocument: (sourcePath: string, parentRelPath: string | null, name: string | null) =>
      run({ kind: "importDocument", sourcePath, parentRelPath, name }),
    saveDraftAs: (id: string, title: string) => run({ kind: "saveDraftAs", id, title }),
    discardDraft: (id: string, draftRelPath: string) =>
      run({ kind: "discardDraft", id, draftRelPath }),
    saveAsTab,
  };
}
