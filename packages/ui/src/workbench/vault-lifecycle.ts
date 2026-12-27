import type { EditorCore } from "@loreapp/editor-kernel";
import type { HostBridge, VaultTree } from "@loreapp/host";
import type { DocumentsService } from "@loreapp/kernel";

import { createDocumentStore, fallbackVaultId } from "./document-store";
import { restoreReview } from "./write-review";
import { errorText } from "./format";
import type { WorkbenchSessions } from "./sessions";
import type { VaultRefresh } from "./vault-refresh";
import type { VaultState } from "./vault-state";
import type { VaultWatcher } from "./vault-watcher";

interface LifecycleOptions {
  readonly bridge: HostBridge;
  readonly documents: DocumentsService;
  readonly editorCore: Pick<EditorCore, "flushPendingChanges">;
  readonly state: VaultState;
  readonly sessions: WorkbenchSessions;
  readonly refresh: VaultRefresh;
  readonly watcher: VaultWatcher;
  readonly beforeInitialize?: Promise<void>;
}

/** Both startup and the folder picker enter through the same loading gate. */
export function createVaultLifecycle(options: LifecycleOptions) {
  const { bridge, documents, editorCore, state, sessions, refresh, watcher } = options;
  const ready = options.beforeInitialize?.catch((error: unknown) => {
    console.warn("[lore:workbench] previous runtime disposal failed", error);
  });
  let initialized = false;
  let disposed = false;

  async function leaveCurrentVault(): Promise<boolean> {
    await refresh.pauseAndDrain();
    try {
      if (disposed) return false;
      await editorCore.flushPendingChanges();
      if (disposed) return false;
      const result = await documents.flushAll();
      if (disposed) return false;
      if (!result.ok) {
        state.errorMessage.value = result.reason;
        return false;
      }
      // No await between saving and detaching: typing during stop/register
      // must never land in documents we are about to discard.
      if (!documents.detachIfSettled()) {
        state.errorMessage.value = "保存完成后仍有新的编辑，请核对后再切换书库。";
        return false;
      }
      state.clear();
      return true;
    } finally {
      if (!disposed) {
        refresh.resume();
        // A refused or failed flush may have missed events while paused.
        if (state.current.value) refresh.requestRescan();
      }
    }
  }

  async function stopWatcher(warnings: string[]): Promise<void> {
    try {
      await watcher.stop();
    } catch (error) {
      console.warn("[lore:workbench] failed to stop file watcher", error);
      warnings.push(`停止文件监听失败：${errorText(error)}`);
    }
  }

  async function switchVault(path: string): Promise<void> {
    const warnings: string[] = [];
    // Only a switch needs a preflight: keep the old vault live until it succeeds.
    let tree: VaultTree | undefined;
    if (state.current.value) {
      tree = await bridge.scanVault(path);
      if (disposed) return;
      if (!(await leaveCurrentVault()) || disposed) return;
    }
    await stopWatcher(warnings);
    if (disposed) return;

    refresh.beginRestore(path);
    let watching = false;
    try {
      watching = await watcher.start(path);
    } catch (error) {
      console.warn("[lore:workbench] file watcher unavailable", error);
      warnings.push(
        `自动刷新不可用：启动文件监听失败（${errorText(error)}）。外部修改可能不会立即提示。`,
      );
    }
    if (disposed) return;

    // A preflight predates the new watcher and may even predate a long flush.
    // Restore from a covered scan, falling back to the preflight on failure.
    if (!tree || watching) {
      try {
        tree = await bridge.scanVault(path);
      } catch (error) {
        if (!tree) {
          await stopWatcher(warnings);
          throw error;
        }
        warnings.push(`刷新书库失败，已沿用切换前的目录：${errorText(error)}`);
      }
    }
    if (disposed) return;

    let id: string;
    let registrationError: string | undefined;
    try {
      id = (await bridge.registerVault(path)).vaultId;
    } catch (error) {
      console.warn("[lore:workbench] failed to register vault", error);
      id = fallbackVaultId(path);
      registrationError = errorText(error);
    }
    if (disposed) return;
    const storage = bridge.bindVault(path, id);
    const vault = { path, id, storage };
    if (registrationError !== undefined) {
      const impact =
        storage.recovery.kind === "checkpoint"
          ? "无法建立本机恢复记录时会阻止保存，请到本机恢复中心核对原件。"
          : "普通文档旧草稿可能不可见，草稿写入、清理和重命名暂停。新建、导入、覆盖和删除也已暂停。请核对配置后重新打开书库。";
      warnings.push("书库注册失败，已使用本地标识继续打开。" + impact + registrationError);
    } else if (storage.recovery.kind === "records") {
      try {
        const plan = await storage.recovery.pendingRename();
        if (disposed) return;
        state.pendingRename.value = plan;
      } catch (error) {
        if (disposed) return;
        warnings.push("未能读取未完成的改名，请在书库恢复中重新核对。" + errorText(error));
      }
    }
    documents.attachVault(path, createDocumentStore(storage));
    state.current.value = vault;
    restoreReview(state, vault);
    state.applyTree(tree);
    await sessions.restore(tree, state.pendingRename.value);
    if (!disposed && warnings.length)
      state.errorMessage.value = [...warnings, state.errorMessage.value].filter(Boolean).join(" ");
  }

  async function load(source: "last" | "picker"): Promise<void> {
    if (disposed || state.busy.value || state.loading.value) return;
    initialized = true;
    state.loading.value = true;
    state.errorMessage.value = null;
    try {
      if (ready) await ready;
      if (disposed) return;
      watcher.listenForForeground();
      let path: string | null;
      if (source === "picker") {
        try {
          path = await bridge.pickVaultFolder();
        } catch (error) {
          if (!disposed) state.errorMessage.value = `选择书库失败：${errorText(error)}`;
          return;
        }
      } else {
        path = sessions.lastVaultPath();
      }
      if (path && !disposed) await switchVault(path);
    } catch (error) {
      if (!disposed) state.errorMessage.value = `打开书库失败：${errorText(error)}`;
    } finally {
      state.loading.value = false;
    }
  }

  return {
    initialize() {
      if (!initialized) void load("last");
    },
    chooseVault: () => load("picker"),
    dispose() {
      disposed = true;
      refresh.dispose();
      state.clear();
      return watcher.dispose();
    },
  };
}
