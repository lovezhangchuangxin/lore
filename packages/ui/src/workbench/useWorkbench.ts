import { computed, onMounted, ref, shallowRef } from "vue";

import { HostError, createHostBridge } from "@loreapp/host";
import type { BookSummary, ChapterSummary, ImportReport, VaultTree } from "@loreapp/host";
import type { DocumentId, DocumentsSnapshot, DocumentStatus } from "@loreapp/mod-api";

import { getWorkbenchRuntime } from "../runtime";
import { createDocumentStore } from "./document-store";
import { createExitGate } from "./exit-gate";
import { createSessionStore } from "./sessions";
import { bookChapters, findBook, mapPath, pathAffected, titleLookup } from "./tree";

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

  const vaultPath = ref<string | null>(null);
  const tree = ref<VaultTree | null>(null);
  const loading = ref(false);
  const busy = ref(false);
  const errorMessage = ref<string | null>(null);
  const importReport = ref<ImportReport | null>(null);
  const pathChange = ref<PathChange | null>(null);
  const lastCreatedPath = ref<string | null>(null);
  const expandedBooks = ref<Record<string, boolean>>({});
  const expandedDirectories = ref<Record<string, boolean>>({});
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
    const dirs = { ...expandedDirectories.value };
    for (const document of allDocumentSectionPaths(next)) {
      if (!(document in dirs)) {
        dirs[document] = true;
      }
    }
    expandedDirectories.value = dirs;
  }

  function allDocumentSectionPaths(root: VaultTree): string[] {
    const out: string[] = [];
    const walk = (dirs: VaultTree["directories"]): void => {
      for (const dir of dirs) {
        out.push(dir.relPath);
        walk(dir.directories);
      }
    };
    walk(root.directories);
    for (const book of root.books) {
      walk(book.directories);
    }
    return out;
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
      expandedDirectories.value = {};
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

  function isDirectoryExpanded(relPath: string): boolean {
    return expandedDirectories.value[relPath] ?? true;
  }

  function toggleDirectory(relPath: string): void {
    expandedDirectories.value = {
      ...expandedDirectories.value,
      [relPath]: !isDirectoryExpanded(relPath),
    };
  }

  function persistCurrentSession(): void {
    sessionStore.persist(documents.getVaultPath(), documents.snapshot());
  }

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
    sessionSuspended += 1;
    for (const tab of affected) {
      await documents.close(tab.id);
    }
    const stillOpen = documents
      .snapshot()
      .tabs.filter((tab) => affected.some((item) => item.id === tab.id));
    if (stillOpen.length > 0) {
      sessionSuspended -= 1;
      await reopenDetached(
        {
          tabs: records,
          activeId: active,
          suspended: false,
        },
        (id) => id,
      );
      persistCurrentSession();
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
    if (detached.suspended) {
      detached.suspended = false;
      sessionSuspended = Math.max(0, sessionSuspended - 1);
    }
    try {
      if (reopen) {
        await reopenDetached(detached, mapId);
      }
    } finally {
      persistCurrentSession();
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
      expandedDirectories.value = { ...expandedDirectories.value, [result.relPath]: true };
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
      if (vaultPath.value === null) return false;
      const detached = await detachAffected(relPath);
      if (detached === null) return false;
      try {
        const result = await bridge.renameEntry(vaultPath.value, relPath, newName);
        applyTree(result.tree);
        pathChange.value = { from: relPath, to: result.relPath };
        await finishDetached(detached, (id) => mapPath(id, relPath, result.relPath));
        return true;
      } catch (error) {
        await finishDetached(detached, (id) => id);
        throw error;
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
    isDirectoryExpanded,
    toggleDirectory,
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
      return openEntry(chapter.relPath, chapter.title);
    },
    openEntry,
    findBook(bookRelPath: string | null) {
      return findBook(tree.value, bookRelPath);
    },
    bookChapters,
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
