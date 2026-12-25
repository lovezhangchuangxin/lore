import { computed, effectScope, ref, shallowRef, watch } from "vue";

import { createHostBridge } from "@loreapp/host";
import type {
  BookSummary,
  ChapterSummary,
  HostBridge,
  ImportReport,
  VaultChangedEvent,
  VaultTree,
  VolumeSummary,
} from "@loreapp/host";
import type { DocumentId, DocumentsSnapshot, DocumentStatus } from "@loreapp/mod-api";

import { detectShellKind, type ShellKind } from "../platform";
import type { WorkbenchRuntime } from "../runtime";
import { createDocumentStore, fallbackVaultId } from "./document-store";
import { createExitGate } from "./exit-gate";
import { createSessionStore } from "./sessions";
import { bookChapterCount, bookChapters, findBook, titleLookup } from "./tree";
import { createVaultActions, errorText, type PathChange } from "./vault-actions";

export type { PathChange } from "./vault-actions";

const VAULT_STORAGE_KEY = "lore.vaultPath";

function chapterSubtitle(chapter: ChapterSummary): string {
  return chapter.fileName;
}

export interface WorkbenchStoreOptions {
  readonly bridge?: HostBridge;
  readonly runtime: Pick<WorkbenchRuntime, "kernel" | "editorCore">;
  readonly shellKind?: ShellKind;
  /** Wait for a replaced Runtime to finish releasing its host resources. */
  readonly beforeInitialize?: Promise<void>;
}

export function createWorkbenchStore(options: WorkbenchStoreOptions) {
  const bridge = options.bridge ?? createHostBridge();
  // Document state lives in the kernel; this store only binds its snapshots to
  // Vue and keeps vault-level state (ADR-0012).
  const { runtime } = options;
  const shellKind = options.shellKind ?? detectShellKind();
  const beforeInitialize = options.beforeInitialize;
  const documents = runtime.kernel.documents;
  const editorCore = runtime.editorCore;
  const sessionStore = createSessionStore();
  // While a stored session is reopened, every opened tab publishes a snapshot;
  // none of them may replace the stored session yet.
  let restoring = false;
  let sessionSuspended = 0;

  function suspendSession(): void {
    sessionSuspended += 1;
  }

  function resumeSession(): void {
    sessionSuspended = Math.max(0, sessionSuspended - 1);
  }

  const vaultPath = ref<string | null>(null);
  const vaultId = ref<string | null>(null);
  const tree = ref<VaultTree | null>(null);
  const loading = ref(false);
  const busy = ref(false);
  const errorMessage = ref<string | null>(null);
  const importReport = ref<ImportReport | null>(null);
  const pathChange = ref<PathChange | null>(null);
  const lastCreatedPath = ref<string | null>(null);
  const expandedBooks = ref<Record<string, boolean>>({});
  const expandedVolumes = ref<Record<string, boolean>>({});
  const snapshot = shallowRef<DocumentsSnapshot>(documents.snapshot());
  const unsubscribe = documents.subscribe((next) => {
    snapshot.value = next;
    // Keyed by the vault the documents belong to, which is none while switching.
    if (!restoring && sessionSuspended === 0) {
      sessionStore.persist(documents.getVaultPath(), next);
    }
  });

  const tabs = computed<readonly DocumentStatus[]>(() => snapshot.value.tabs);
  const activeId = computed<DocumentId | null>(() => snapshot.value.activeId);
  const activeTab = computed<DocumentStatus | null>(
    () => tabs.value.find((tab) => tab.id === activeId.value) ?? null,
  );
  const contentRevision = computed(() => snapshot.value.revision);
  const pendingTab = computed<DocumentStatus | null>(
    () => tabs.value.find((tab) => tab.pending !== null) ?? null,
  );
  // Only the visible tab may raise a modal prompt; background session restores
  // or failed opens must never steal focus from what the user is doing.
  const recoveryPrompt = computed<DocumentStatus | null>(() => {
    const tab = activeTab.value;
    return tab !== null && tab.recovery !== null ? tab : null;
  });
  const normalizePrompt = computed<DocumentStatus | null>(() =>
    pendingTab.value?.pending === "normalize" ? pendingTab.value : null,
  );
  const discardPrompt = computed(() =>
    pendingTab.value?.pending === "discard"
      ? {
          tabId: pendingTab.value.id,
          title: pendingTab.value.title,
          message: pendingTab.value.saveError ?? "保存失败",
        }
      : null,
  );

  function applyTree(next: VaultTree): void {
    tree.value = next;
    const books = { ...expandedBooks.value };
    for (const book of next.books) {
      if (!(book.relPath in books)) {
        books[book.relPath] = bookChapterCount(book) <= 100;
      }
    }
    expandedBooks.value = books;
    // Volumes follow the same size rule as books. State of volumes that no
    // longer exist is dropped; a renamed volume starts over at the default.
    const volumes: Record<string, boolean> = {};
    for (const book of next.books) {
      for (const volume of book.volumes) {
        volumes[volume.relPath] =
          expandedVolumes.value[volume.relPath] ?? bookChapterCount(book) <= 100;
      }
    }
    expandedVolumes.value = volumes;
  }

  let refreshQueue: Promise<void> = Promise.resolve();
  /** Bumped whenever the attached vault changes, so stale scans cannot apply. */
  let refreshEpoch = 0;
  let switchingVault = false;
  let foregroundPending = false;
  let disposed = false;
  let watchingVault = false;
  let watcherQueue: Promise<void> = Promise.resolve();
  let disposePromise: Promise<void> | null = null;

  function queueWatcherOperation(operation: () => Promise<void>): Promise<void> {
    watcherQueue = watcherQueue.then(operation, operation);
    return watcherQueue;
  }

  function stopWatcher(): Promise<void> {
    return queueWatcherOperation(async () => {
      if (!watchingVault) return;
      watchingVault = false;
      await bridge.stopWatching();
    });
  }

  function startWatcher(path: string): Promise<void> {
    return queueWatcherOperation(async () => {
      if (disposed || vaultPath.value !== path) return;
      await bridge.startWatching(path);
      watchingVault = true;
      if (disposed || vaultPath.value !== path) {
        watchingVault = false;
        await bridge.stopWatching();
      }
    });
  }

  const reloadGuard = {
    isComposing: () => editorCore.isComposing(),
    whenCompositionSettled: () => editorCore.whenCompositionSettled(),
  };

  async function waitForComposition(): Promise<void> {
    while (editorCore.isComposing()) {
      await editorCore.whenCompositionSettled();
    }
  }

  function queueRefresh(changes?: VaultChangedEvent["changes"]): Promise<void> {
    const epoch = refreshEpoch;
    const run = async (): Promise<void> => {
      const path = vaultPath.value;
      if (disposed || path === null || epoch !== refreshEpoch) {
        return;
      }
      try {
        const before = tree.value;
        const result = await bridge.scanVault(path);
        // A rename can return a newer tree while this scan is still in flight.
        if (vaultPath.value === path && epoch === refreshEpoch && tree.value === before) {
          applyTree(result);
        }
      } catch (error) {
        if (vaultPath.value === path && epoch === refreshEpoch) {
          errorMessage.value = `刷新书库失败：${errorText(error)}`;
        }
      }
      if (
        vaultPath.value !== path ||
        epoch !== refreshEpoch ||
        changes === undefined ||
        changes.length === 0
      ) {
        return;
      }
      // An external reload must not replace IME preedit or text committed
      // while the scan was running; wait for the composition and report any
      // pending edits before the document service decides.
      await waitForComposition();
      await editorCore.flushPendingChanges();
      if (vaultPath.value !== path || epoch !== refreshEpoch) {
        return;
      }
      await documents.applyExternalChanges(changes, reloadGuard);
    };
    refreshQueue = refreshQueue.then(run, run);
    return refreshQueue;
  }

  function requestForegroundRescan(): void {
    if (switchingVault || loading.value || busy.value) {
      // Returning to the foreground while a load / action is in flight must
      // not drop the check (even before the first vault attaches): run it as
      // soon as the shell is idle again.
      foregroundPending = true;
      return;
    }
    if (vaultPath.value === null) {
      return;
    }
    foregroundPending = false;
    const changes = documents.snapshot().tabs.map((tab) => ({
      relPath: tab.id,
      kind: "modified" as const,
    }));
    void queueRefresh(changes);
  }

  // The store outlives shell component remounts, so its watcher must live in
  // a detached effect scope rather than the component that first created it.
  const scope = effectScope(true);
  scope.run(() => {
    watch([busy, loading, vaultPath], () => {
      if (!foregroundPending) {
        return;
      }
      if (vaultPath.value === null || switchingVault || loading.value || busy.value) {
        return;
      }
      requestForegroundRescan();
    });
  });

  const unlisten = bridge.onVaultChanged((event) => {
    if (switchingVault || event.vaultPath !== vaultPath.value) {
      return;
    }
    void queueRefresh(event.changes);
  });

  async function restoreSession(path: string): Promise<void> {
    const stored = sessionStore.get(path);
    if (!stored || stored.tabs.length === 0) {
      return;
    }
    const titles = titleLookup(tree.value);
    await documents.restoreSession({ tabs: stored.tabs, activeId: stored.activeId }, (id) =>
      titles.get(id),
    );
  }

  async function leaveCurrentVault(): Promise<boolean> {
    await editorCore.flushPendingChanges();
    const result = await documents.flushAll();
    if (!result.ok) {
      errorMessage.value = result.reason;
      return false;
    }
    return true;
  }

  const exitGate = createExitGate({
    flush: async () => {
      await editorCore.flushPendingChanges();
      return documents.flushAll("exit");
    },
    onStart: () => {
      errorMessage.value = null;
    },
    onRefused: (reason) => {
      errorMessage.value = reason;
    },
    onError: (message, error) => {
      errorMessage.value = `${message}：${errorText(error)}`;
    },
  });

  function closeWindow(): Promise<boolean> {
    return exitGate.request(() => bridge.destroyWindow(), "关闭窗口失败");
  }

  function exitApp(): Promise<boolean> {
    return exitGate.request(() => bridge.exitApp(), "退出应用失败");
  }

  async function loadVault(path: string): Promise<void> {
    if (disposed || busy.value || switchingVault) {
      return;
    }
    loading.value = true;
    errorMessage.value = null;
    const warnings: string[] = [];
    try {
      const result = await bridge.scanVault(path);
      if (disposed) return;
      // Stop watcher refreshes for the old vault and let any in-flight scan
      // finish before flushing and detaching its documents.
      switchingVault = true;
      refreshEpoch += 1;
      await refreshQueue.catch(() => undefined);
      if (disposed) return;
      if (!(await leaveCurrentVault())) {
        switchingVault = false;
        requestForegroundRescan();
        return;
      }
      if (disposed) return;
      // Take the old vault offline before awaiting registration / watcher
      // stop, so edits typed during those awaits are never silently dropped.
      documents.detachVault();
      vaultPath.value = null;
      vaultId.value = null;
      tree.value = null;
      lastCreatedPath.value = null;
      pathChange.value = null;
      importReport.value = null;
      expandedBooks.value = {};
      expandedVolumes.value = {};

      try {
        await stopWatcher();
      } catch (error) {
        console.warn("[lore:workbench] failed to stop file watcher", error);
        warnings.push(`停止文件监听失败：${errorText(error)}`);
      }

      if (disposed) return;
      try {
        const registration = await bridge.registerVault(path);
        vaultId.value = registration.vaultId;
      } catch (error) {
        console.warn("[lore:workbench] failed to register vault", error);
        vaultId.value = fallbackVaultId(path);
        warnings.push(
          `书库注册失败，已使用本地标识继续打开（普通文档恢复日志可能不可用）：${errorText(error)}`,
        );
      }

      if (disposed) return;
      documents.attachVault(path, createDocumentStore(bridge, path, vaultId.value));
      vaultPath.value = path;
      applyTree(result);
      restoring = true;
      try {
        await restoreSession(path);
      } finally {
        restoring = false;
      }
      if (disposed) return;
      sessionStore.persist(documents.getVaultPath(), documents.snapshot());
      try {
        localStorage.setItem(VAULT_STORAGE_KEY, path);
      } catch {
        // Persisting the last vault is best-effort.
      }
      if (shellKind === "desktop") {
        try {
          await startWatcher(path);
        } catch (error) {
          console.warn("[lore:workbench] file watcher unavailable", error);
          warnings.push(
            `自动刷新不可用：启动文件监听失败（${errorText(error)}）。外部修改可能不会立即提示。`,
          );
        }
      }
      if (warnings.length > 0) {
        errorMessage.value = warnings.join(" ");
      }
    } catch (error) {
      errorMessage.value = `打开书库失败：${errorText(error)}`;
    } finally {
      switchingVault = false;
      loading.value = false;
    }
  }

  async function chooseVault(): Promise<void> {
    if (disposed || busy.value || loading.value || switchingVault) {
      return;
    }
    errorMessage.value = null;
    loading.value = true;
    try {
      const selected = await bridge.pickVaultFolder();
      if (selected !== null && !busy.value) {
        await loadVault(selected);
      }
    } catch (error) {
      errorMessage.value = `选择书库失败：${errorText(error)}`;
    } finally {
      loading.value = false;
    }
  }

  async function openEntry(relPath: DocumentId, title: string): Promise<boolean> {
    // Session restore deliberately opens in the background while the shell is
    // already interactive. Only disposal invalidates an explicit user open.
    if (disposed) return false;
    const epoch = refreshEpoch;
    errorMessage.value = null;
    try {
      await documents.open(relPath, { title });
      return epoch === refreshEpoch && documents.getKind(relPath) !== null;
    } catch (error) {
      if (epoch === refreshEpoch) errorMessage.value = `打开文档失败：${errorText(error)}`;
      return false;
    }
  }

  function reportActionFailure(what: string, action: Promise<unknown>): void {
    void action.catch((error: unknown) => {
      errorMessage.value = `${what}失败：${errorText(error)}`;
    });
  }

  function docFor(id: DocumentId): string {
    return documents.getText(id);
  }

  function isBookExpanded(book: BookSummary): boolean {
    return expandedBooks.value[book.relPath] ?? true;
  }

  function toggleBook(book: BookSummary): void {
    expandedBooks.value = {
      ...expandedBooks.value,
      [book.relPath]: !isBookExpanded(book),
    };
  }

  function isVolumeExpanded(book: BookSummary, volume: VolumeSummary): boolean {
    return expandedVolumes.value[volume.relPath] ?? bookChapterCount(book) <= 100;
  }

  function toggleVolume(book: BookSummary, volume: VolumeSummary): void {
    expandedVolumes.value = {
      ...expandedVolumes.value,
      [volume.relPath]: !isVolumeExpanded(book, volume),
    };
  }

  function persistCurrentSession(): void {
    if (!disposed) sessionStore.persist(documents.getVaultPath(), documents.snapshot());
  }

  const vaultActions = createVaultActions({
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
    persistSession: persistCurrentSession,
    suspendSession,
    resumeSession,
  });

  let initialized = false;

  function onVisibilityChange(): void {
    if (document.visibilityState === "visible") requestForegroundRescan();
  }

  function dispose(): Promise<void> {
    if (disposePromise !== null) return disposePromise;
    disposed = true;
    refreshEpoch += 1;
    scope.stop();
    unsubscribe();
    unlisten();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    vaultPath.value = null;
    disposePromise = queueWatcherOperation(async () => {
      if (!watchingVault) return;
      watchingVault = false;
      try {
        await bridge.stopWatching();
      } catch (error) {
        console.warn("[lore:workbench] failed to stop file watcher", error);
      }
    });
    return disposePromise;
  }

  function initialize(): void {
    if (disposed || initialized) {
      return;
    }
    initialized = true;
    const start = (): void => {
      if (disposed) return;
      if (shellKind === "mobile") document.addEventListener("visibilitychange", onVisibilityChange);
      let saved: string | null = null;
      try {
        saved = localStorage.getItem(VAULT_STORAGE_KEY);
      } catch {
        saved = null;
      }
      if (saved) {
        void loadVault(saved);
      }
    };
    if (beforeInitialize === undefined) {
      start();
    } else {
      void beforeInitialize.then(start, (error: unknown) => {
        console.warn("[lore:workbench] previous runtime disposal failed", error);
        start();
      });
    }
  }

  return {
    initialize,
    dispose,
    contentRevision,
    vaultPath,
    loading,
    busy,
    tree,
    errorMessage,
    importReport,
    pathChange,
    lastCreatedPath,
    clearImportReport() {
      importReport.value = null;
    },
    chooseVault,
    onBackButtonPress: bridge.onBackButtonPress,
    onCloseRequested: bridge.onCloseRequested,
    onQuitRequested: bridge.onQuitRequested,
    closeWindow,
    exitApp,
    isBookExpanded,
    toggleBook,
    isVolumeExpanded,
    toggleVolume,
    bookChapterCount,
    chapterSubtitle,
    tabs,
    activeId,
    activeTab,
    docFor,
    normalizePrompt,
    discardPrompt,
    recoveryPrompt,
    restoreRecovery(id: DocumentId) {
      documents.restoreRecovery(id);
    },
    discardRecovery(id: DocumentId) {
      documents.discardRecovery(id);
    },
    dismissRecovery(id: DocumentId) {
      documents.dismissRecovery(id);
    },
    selectChapter(chapter: ChapterSummary) {
      return openEntry(chapter.relPath, chapter.title);
    },
    openEntry,
    findBook(bookRelPath: string | null) {
      return findBook(tree.value, bookRelPath);
    },
    bookChapters,
    ...vaultActions,
    activateTab(id: DocumentId) {
      void documents.activate(id);
    },
    closeTab(id: DocumentId) {
      void documents.close(id);
    },
    retryTab(id: DocumentId) {
      reportActionFailure("重试保存", documents.retry(id));
    },
    overwriteTab(id: DocumentId) {
      reportActionFailure("覆盖磁盘", documents.save(id, { overwrite: true }));
    },
    reloadTab(id: DocumentId) {
      reportActionFailure("加载磁盘版本", documents.reload(id, reloadGuard));
    },
    cancelDiscardClose() {
      if (discardPrompt.value) documents.cancelPending(discardPrompt.value.tabId);
    },
    confirmDiscardClose() {
      if (discardPrompt.value) documents.discardAndClose(discardPrompt.value.tabId);
    },
    cancelNormalize() {
      if (normalizePrompt.value) documents.cancelPending(normalizePrompt.value.id);
    },
    confirmNormalize() {
      if (normalizePrompt.value) void documents.acceptNormalization(normalizePrompt.value.id);
    },
    discardNormalizeClose() {
      if (normalizePrompt.value) documents.discardAndClose(normalizePrompt.value.id);
    },
  };
}
