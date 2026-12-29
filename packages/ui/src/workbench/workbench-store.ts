import { computed, shallowRef } from "vue";

import { createHostBridge, type ChapterSummary, type HostBridge } from "@loreapp/host";
import type { DocumentId, DocumentStatus } from "@loreapp/mod-api";

import { detectShellKind, type ShellKind } from "../platform";
import type { WorkbenchRuntime } from "../runtime";
import { createSearchController } from "./search/controller";
import { createExitGate } from "./exit-gate";
import { errorText } from "./format";
import { createWorkbenchSessions } from "./vault/sessions";
import { bookChapters, findBook, titleLookup, treeAncestors } from "./tree";
import { createVaultActions } from "./vault/mutations";
import { createVaultLifecycle } from "./vault/lifecycle";
import { createVaultRefresh } from "./vault/refresh";
import { createVaultState } from "./vault/state";
import { createVaultWatcher } from "./vault/watcher";
import { draftExportAllowed } from "./vault/write-review";

export type { PathChange } from "./vault/state";

export interface WorkbenchStoreOptions {
  readonly bridge?: HostBridge;
  readonly runtime: Pick<WorkbenchRuntime, "kernel" | "editorCore">;
  readonly shellKind?: ShellKind;
  /** Wait for a replaced Runtime to finish releasing its host resources. */
  readonly beforeInitialize?: Promise<void>;
}

export function createWorkbenchStore(options: WorkbenchStoreOptions) {
  const bridge = options.bridge ?? createHostBridge();
  const {
    kernel: { documents },
    editorCore,
  } = options.runtime;
  const state = createVaultState();
  const { tree, errorMessage, importReport } = state;
  const sessions = createWorkbenchSessions(documents, () => {
    errorMessage.value = "无法识别已保存的标签记录，原件已保留。这次打开的标签仅在当前会话中有效。";
  });
  const refresh = createVaultRefresh({
    bridge,
    documents,
    editorCore,
    state,
    onFilesChanged: (changes) => search.content.index.refresh(changes),
  });
  const watcher = createVaultWatcher(bridge, options.shellKind ?? detectShellKind(), refresh);
  const lifecycle = createVaultLifecycle({
    bridge,
    documents,
    editorCore,
    state,
    sessions,
    refresh,
    watcher,
    beforeInitialize: options.beforeInitialize,
  });
  const vaultActions = createVaultActions({
    bridge,
    documents,
    editorCore,
    state,
    sessions,
    openEntry,
  });

  // ADR-0012: bind immutable snapshots, leaving text and all document decisions in the kernel.
  const snapshot = shallowRef(documents.snapshot());
  const unsubscribe = documents.subscribe((next) => {
    snapshot.value = next;
    sessions.record(next);
  });
  let disposePromise: Promise<void> | undefined;

  function dispose(): Promise<void> {
    if (disposePromise) return disposePromise;
    search.dispose();
    unsubscribe();
    sessions.dispose();
    disposePromise = lifecycle.dispose();
    return disposePromise;
  }

  const tabs = computed<readonly DocumentStatus[]>(() => snapshot.value.tabs);
  const canExportDraft = computed(() => draftExportAllowed(state));
  const activeId = computed<DocumentId | null>(() => snapshot.value.activeId);
  const activeTab = computed<DocumentStatus | null>(
    () => tabs.value.find((tab) => tab.id === activeId.value) ?? null,
  );
  // Only a link activation pushes a mobile history entry. Explicit tab
  // switches and background session restores keep their usual behavior.
  let openingLink: { from: string; to: string } | null = null;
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

  const search = createSearchController(
    {
      state,
      documents,
      editor: editorCore,
      activeId,
      tabs,
      openEntry,
      blocked: computed(() => !!(pendingTab.value || recoveryPrompt.value || importReport.value)),
    },
    options.runtime.kernel,
  );

  const exitGate = createExitGate({
    flush: async () => {
      await editorCore.flushPendingChanges();
      return documents.flushAll("exit");
    },
    lock: () => documents.lockForExit(),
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

  async function openEntry(
    relPath: DocumentId,
    title: string,
    accept?: (text: string) => boolean,
  ): Promise<boolean> {
    // Session restore deliberately opens in the background while the shell is
    // already interactive. Check the attachment again before navigating.
    const vault = state.current.value;
    if (!vault) return false;
    errorMessage.value = null;
    try {
      await documents.open(relPath, { title }, accept);
      return state.current.value === vault && documents.getKind(relPath) !== null;
    } catch (error) {
      if (state.current.value === vault) errorMessage.value = `打开文档失败：${errorText(error)}`;
      return false;
    }
  }

  function reportActionFailure(what: string, action: Promise<unknown>): void {
    const vault = state.current.value;
    void action.catch((error: unknown) => {
      if (vault && state.current.value === vault)
        errorMessage.value = `${what}失败：${errorText(error)}`;
    });
  }

  function docFor(id: DocumentId): string {
    return documents.getText(id);
  }

  return {
    search,
    initialize: lifecycle.initialize,
    dispose,
    contentRevision,
    vaultPath: state.vaultPath,
    // A path (or registered id) can be reused. Scope shell actions to this attachment
    // without exposing its storage adapter to components.
    vaultAttachment: computed(() => state.current.value && Symbol("vault")),
    entryActionsDisabled: computed(() => state.loading.value || state.busy.value),
    loading: state.loading,
    busy: state.busy,
    operationUncertain: state.operationUncertain,
    needsReview: state.needsReview,
    pendingRename: state.pendingRename,
    canExportDraft,
    recoveryKind: state.recoveryKind,
    tree,
    errorMessage,
    importReport,
    pathChange: state.pathChange,
    lastCreatedPath: state.lastCreatedPath,
    clearImportReport() {
      importReport.value = null;
    },
    chooseVault: lifecycle.chooseVault,
    localRecovery: bridge.localRecovery,
    rescanVault: refresh.requestRescan,
    onBackButtonPress: bridge.onBackButtonPress,
    onCloseRequested: bridge.onCloseRequested,
    onQuitRequested: bridge.onQuitRequested,
    closeWindow,
    exitApp,
    isExpanded: state.isExpanded,
    toggleBranch: state.toggleBranch,
    revealAncestors: state.revealAncestors,
    activeAncestors: computed(() =>
      activeId.value ? treeAncestors(tree.value, activeId.value) : [],
    ),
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
    readImage: state.images.read,
    imageRevision: state.images.revision,
    isFollowingLink(from: string, to: string): boolean {
      return openingLink?.from === from && openingLink.to === to;
    },
    async openLinkedDocument(path: string) {
      const from = activeId.value;
      if (!from || from === path || state.busy.value || state.loading.value) return;
      const title = titleLookup(tree.value).get(path);
      if (title === undefined) {
        errorMessage.value = "书库中找不到链接的文档：" + path;
        return;
      }
      state.revealAncestors(path);
      const request = { from, to: path };
      openingLink = request;
      try {
        const source = search.nav.mobile.value ? null : search.nav.capture();
        if ((await openEntry(path, title)) && activeId.value === path && source?.file)
          search.nav.remember(source);
      } finally {
        if (openingLink === request) openingLink = null;
      }
    },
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
      reportActionFailure("加载磁盘版本", documents.reload(id, editorCore));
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
