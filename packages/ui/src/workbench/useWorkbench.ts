import { computed, onMounted, ref, shallowRef } from "vue";

import { HostError, createHostBridge } from "@loreapp/host";
import type { BookSummary, ChapterSummary, VaultTree } from "@loreapp/host";
import type { DocumentId, DocumentsSnapshot, DocumentStatus } from "@loreapp/mod-api";

import { getWorkbenchRuntime } from "../runtime";
import { createDocumentStore } from "./document-store";
import { createExitGate } from "./exit-gate";
import { createSessionStore } from "./sessions";

const VAULT_STORAGE_KEY = "lore.vaultPath";

function errorText(error: unknown): string {
  if (error instanceof HostError) {
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

function newlineLabel(newline: DocumentStatus["newline"]): string {
  switch (newline) {
    case "crlf":
      return "CRLF";
    case "cr":
      return "CR";
    default:
      return "LF";
  }
}

function bookChapterCount(book: BookSummary): number {
  return (
    book.chapters.length + book.volumes.reduce((total, volume) => total + volume.chapters.length, 0)
  );
}

function chapterSubtitle(chapter: ChapterSummary): string {
  return chapter.fileName;
}

function saveStateLabel(tab: DocumentStatus): string {
  switch (tab.saveState) {
    case "saved":
      return "已保存";
    case "dirty":
      return "未保存";
    case "saving":
      return "保存中…";
    case "error":
      return "保存失败";
  }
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

  const vaultPath = ref<string | null>(null);
  const tree = ref<VaultTree | null>(null);
  const loading = ref(false);
  const errorMessage = ref<string | null>(null);
  // Books with many chapters start collapsed so they do not push the rest of
  // the vault out of view (and do not mount thousands of rows up front).
  const expandedBooks = ref<Record<string, boolean>>({});
  const snapshot = shallowRef<DocumentsSnapshot>(documents.snapshot());
  documents.subscribe((next) => {
    snapshot.value = next;
    // Keyed by the vault the documents belong to, which is none while switching.
    if (!restoring) {
      sessionStore.persist(documents.getVaultPath(), next);
    }
  });

  const tabs = computed<readonly DocumentStatus[]>(() => snapshot.value.tabs);
  const activeId = computed<DocumentId | null>(() => snapshot.value.activeId);
  const activeTab = computed<DocumentStatus | null>(
    () => tabs.value.find((tab) => tab.id === activeId.value) ?? null,
  );
  // Bumped after throttled document status sync so non-reactive live text can be
  // read by computed views such as mobile reading mode.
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

  async function restoreSession(path: string): Promise<void> {
    const stored = sessionStore.get(path);
    if (!stored || stored.tabs.length === 0) {
      return;
    }
    const titles = new Map<string, string>();
    for (const book of tree.value?.books ?? []) {
      for (const chapter of [...book.chapters, ...book.volumes.flatMap((v) => v.chapters)]) {
        titles.set(chapter.relPath, chapter.title);
      }
    }
    await documents.restoreSession({ tabs: stored.tabs, activeId: stored.activeId }, (id) =>
      titles.get(id),
    );
  }

  /** Flush every edit before leaving the vault; refuses when one cannot be written. */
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

  /** Flush all edits, then destroy the desktop window when nothing is left unsaved. */
  function closeWindow(): Promise<boolean> {
    return exitGate.request(() => bridge.destroyWindow(), "关闭窗口失败");
  }

  /** Flush all edits before exiting the app (Android root page back, desktop Quit). */
  function exitApp(): Promise<boolean> {
    return exitGate.request(() => bridge.exitApp(), "退出应用失败");
  }

  async function loadVault(path: string): Promise<void> {
    loading.value = true;
    errorMessage.value = null;
    try {
      const result = await bridge.scanVault(path);
      if (!(await leaveCurrentVault())) {
        return;
      }
      documents.detachVault();
      vaultPath.value = path;
      tree.value = result;
      const expanded: Record<string, boolean> = {};
      for (const book of result.books) {
        expanded[book.relPath] = bookChapterCount(book) <= 100;
      }
      expandedBooks.value = expanded;
      documents.attachVault(path, createDocumentStore(bridge, path));
      // A half-restored session must not replace the stored one if the app
      // quits meanwhile; the complete one is recorded below.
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
    errorMessage.value = null;
    loading.value = true;
    try {
      const selected = await bridge.pickVaultFolder();
      if (selected !== null && (await leaveCurrentVault())) {
        await loadVault(selected);
      }
    } catch (error) {
      errorMessage.value = `选择书库失败：${errorText(error)}`;
    } finally {
      loading.value = false;
    }
  }

  async function openChapter(relPath: DocumentId, title: string): Promise<void> {
    errorMessage.value = null;
    try {
      await documents.open(relPath, { title });
    } catch (error) {
      errorMessage.value = `打开章节失败：${errorText(error)}`;
    }
  }

  /** Shells fire document actions without awaiting; a rejection must still reach the user. */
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
    tree,
    errorMessage,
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
    newlineLabel,
    saveStateLabel,
    normalizePrompt,
    discardPrompt,
    selectChapter(chapter: ChapterSummary) {
      return openChapter(chapter.relPath, chapter.title);
    },
    activateTab(id: DocumentId) {
      void documents.activate(id);
    },
    closeTab(id: DocumentId) {
      void documents.close(id);
    },
    retryTab(id: DocumentId) {
      reportActionFailure("重试保存", documents.retry(id));
    },
    /** Conflict: keep the local text and overwrite the file on disk. */
    overwriteTab(id: DocumentId) {
      reportActionFailure("覆盖磁盘", documents.save(id, { overwrite: true }));
    },
    /** Conflict: drop local edits and load the file from disk. */
    reloadTab(id: DocumentId) {
      // The file may be gone or unreadable, for example deleted outside the app.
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
    /** Drop the edits and close the tab; the file on disk stays as it was. */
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
