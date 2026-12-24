import { computed, onMounted, ref, shallowRef } from "vue";

import { createHostBridge } from "@loreapp/host";
import type { BookSummary, ChapterSummary, ImportReport, VaultTree } from "@loreapp/host";
import type { DocumentId, DocumentsSnapshot, DocumentStatus } from "@loreapp/mod-api";

import { getWorkbenchRuntime } from "../runtime";
import { createDocumentStore } from "./document-store";
import { createExitGate } from "./exit-gate";
import { createSessionStore } from "./sessions";
import { bookChapterCount, bookChapters, findBook, titleLookup } from "./tree";
import { createVaultActions, errorText, type PathChange } from "./vault-actions";

export type { PathChange } from "./vault-actions";

const VAULT_STORAGE_KEY = "lore.vaultPath";

function chapterSubtitle(chapter: ChapterSummary): string {
  return chapter.fileName;
}

function createWorkbenchStore() {
  const bridge = createHostBridge();
  // Document state lives in the kernel; this store only binds its snapshots to
  // Vue and keeps vault-level state (ADR-0012).
  const runtime = getWorkbenchRuntime();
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
  const tree = ref<VaultTree | null>(null);
  const loading = ref(false);
  const busy = ref(false);
  const errorMessage = ref<string | null>(null);
  const importReport = ref<ImportReport | null>(null);
  const pathChange = ref<PathChange | null>(null);
  const lastCreatedPath = ref<string | null>(null);
  const expandedBooks = ref<Record<string, boolean>>({});
  const snapshot = shallowRef<DocumentsSnapshot>(documents.snapshot());
  documents.subscribe((next) => {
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
  }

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
    if (busy.value) {
      return;
    }
    loading.value = true;
    errorMessage.value = null;
    try {
      const result = await bridge.scanVault(path);
      if (!(await leaveCurrentVault())) {
        return;
      }
      documents.detachVault();
      vaultPath.value = path;
      expandedBooks.value = {};
      applyTree(result);
      documents.attachVault(path, createDocumentStore(bridge, path));
      restoring = true;
      try {
        await restoreSession(path);
      } finally {
        restoring = false;
      }
      sessionStore.persist(documents.getVaultPath(), documents.snapshot());
      try {
        localStorage.setItem(VAULT_STORAGE_KEY, path);
      } catch {
        // Persisting the last vault is best-effort.
      }
    } catch (error) {
      errorMessage.value = `打开书库失败：${errorText(error)}`;
    } finally {
      loading.value = false;
    }
  }

  async function chooseVault(): Promise<void> {
    if (busy.value || loading.value) {
      return;
    }
    errorMessage.value = null;
    loading.value = true;
    try {
      const selected = await bridge.pickVaultFolder();
      if (selected !== null && !busy.value && (await leaveCurrentVault())) {
        await loadVault(selected);
      }
    } catch (error) {
      errorMessage.value = `选择书库失败：${errorText(error)}`;
    } finally {
      loading.value = false;
    }
  }

  async function openEntry(relPath: DocumentId, title: string): Promise<boolean> {
    errorMessage.value = null;
    try {
      await documents.open(relPath, { title });
      return true;
    } catch (error) {
      errorMessage.value = `打开文档失败：${errorText(error)}`;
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

  function persistCurrentSession(): void {
    sessionStore.persist(documents.getVaultPath(), documents.snapshot());
  }

  const vaultActions = createVaultActions({
    bridge,
    documents,
    editorCore,
    vaultPath,
    busy,
    loading,
    tree,
    expandedBooks,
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

  function initialize(): void {
    if (initialized) {
      return;
    }
    initialized = true;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(VAULT_STORAGE_KEY);
    } catch {
      saved = null;
    }
    if (saved) {
      void loadVault(saved);
    }
  }

  return {
    initialize,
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
    bookChapterCount,
    chapterSubtitle,
    tabs,
    activeId,
    activeTab,
    docFor,
    normalizePrompt,
    discardPrompt,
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
      reportActionFailure("加载磁盘版本", documents.reload(id));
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

type WorkbenchStore = ReturnType<typeof createWorkbenchStore>;

let store: WorkbenchStore | null = null;

/**
 * Returns the process-wide workbench store. Shell components can remount (for
 * example when an `app.root.wrapper` slot entry changes) without losing open
 * tabs or pending autosaves.
 */
export function useWorkbench(): WorkbenchStore {
  store ??= createWorkbenchStore();
  const current = store;
  onMounted(() => {
    current.initialize();
  });
  return current;
}
