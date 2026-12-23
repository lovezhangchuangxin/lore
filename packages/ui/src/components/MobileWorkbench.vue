<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { useSlotSnapshot } from "@loreapp/ui-renderer-vue";
import { PanelMetaSchema, localizeText, type PanelMeta, type SlotEntry } from "@loreapp/mod-api";
import type { BookSummary, ChapterSummary, DirectorySummary, DocumentSummary } from "@loreapp/host";

import ActionListDialog, { type ActionListItem } from "./ActionListDialog.vue";
import ConfirmDialog from "./ConfirmDialog.vue";
import EditorMount from "./EditorMount.vue";
import ImportReportDialog from "./ImportReportDialog.vue";
import PromptDialog from "./PromptDialog.vue";
import { getWorkbenchRuntime } from "../runtime";
import {
  actionsFor,
  bookTarget,
  chapterTarget,
  directoryTarget,
  documentTarget,
  volumeTarget,
  type EntryTarget,
} from "../workbench/actions";
import { findDirectory, mapPath, pathAffected } from "../workbench/tree";
import { useWorkbench } from "../workbench/useWorkbench";

const {
  errorMessage,
  vaultPath,
  loading,
  busy,
  tree,
  importReport,
  pathChange,
  lastCreatedPath,
  clearImportReport,
  chooseVault,
  exitApp,
  onBackButtonPress,
  activeId,
  selectChapter,
  openEntry,
  activeTab,
  tabs,
  activateTab,
  closeTab,
  contentRevision,
  docFor,
  newlineLabel,
  retryTab,
  overwriteTab,
  reloadTab,
  saveStateLabel,
  discardPrompt,
  cancelDiscardClose,
  confirmDiscardClose,
  normalizePrompt,
  cancelNormalize,
  confirmNormalize,
  discardNormalizeClose,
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
} = useWorkbench();

type MobileScreen =
  | { readonly name: "library" }
  | { readonly name: "book"; readonly bookRelPath: string }
  | { readonly name: "folder"; readonly folderRelPath: string }
  | { readonly name: "chapter" }
  | { readonly name: "document"; readonly docRelPath: string };

interface ReadBlock {
  readonly kind: "title" | "h2" | "h3" | "p";
  readonly text: string;
}

interface PromptState {
  readonly title: string;
  readonly label: string;
  readonly initial: string;
  readonly confirmLabel: string;
  readonly apply: (value: string) => Promise<boolean>;
}

interface ConfirmState {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly confirmLabel: string;
  readonly apply: () => Promise<boolean>;
}

const runtime = getWorkbenchRuntime();
const { SlotKeyed, SlotList } = runtime.slots;
const panelEntries = useSlotSnapshot(runtime.kernel.slots.getRegistry(), "app.panels");
const activePanel = ref<string | null>(null);
const panelSheetOpen = ref(false);
const editorRef = ref<InstanceType<typeof EditorMount> | null>(null);

watch(panelEntries, (entries) => {
  if (entries.length === 0) {
    activePanel.value = null;
    panelSheetOpen.value = false;
    return;
  }
  if (!activePanel.value || !entries.some((entry) => entry.id === activePanel.value)) {
    activePanel.value = entries[0]?.id ?? null;
  }
});

const routeStack = ref<MobileScreen[]>([{ name: "library" }]);
const screen = computed<MobileScreen>(
  () => routeStack.value[routeStack.value.length - 1] ?? { name: "library" },
);
const bookRelPath = ref<string | null>(null);
const readMode = ref(false);
const readRevision = ref(0);
const tocOpen = ref(false);
const tocSection = ref<"toc" | "open">("toc");
const openTabsOpen = ref(false);
const rootMenuOpen = ref(false);
const actionTarget = ref<EntryTarget | null>(null);
const prompt = ref<PromptState | null>(null);
const confirm = ref<ConfirmState | null>(null);
const dialogBusy = ref(false);

const documentSlotProps = computed(() => ({
  shell: "mobile" as const,
  tabId: activeTab.value?.id ?? null,
}));

function panelMeta(entry: SlotEntry): PanelMeta | null {
  const parsed = PanelMetaSchema.safeParse(entry.meta);
  return parsed.success ? parsed.data : null;
}

function panelTitle(entry: SlotEntry): string {
  const meta = panelMeta(entry);
  return meta ? localizeText(meta.title, "zh-CN") : entry.id;
}

function panelIcon(entry: SlotEntry): string {
  return panelMeta(entry)?.icon ?? "◆";
}

function hideKeyboard(): void {
  runtime.editorCore.blurContent();
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    (active.isContentEditable || active.tagName === "INPUT" || active.tagName === "TEXTAREA")
  ) {
    active.blur();
  }
  if (document.documentElement.dataset.imeVisible === "true") {
    document.documentElement.dataset.imeVisible = "false";
  }
}

function navigate(route: MobileScreen): void {
  routeStack.value = [...routeStack.value, route];
}

function replaceScreen(route: MobileScreen): void {
  const stack = routeStack.value;
  routeStack.value = stack.length === 0 ? [route] : [...stack.slice(0, -1), route];
}

function syncBookFromChapter(id: string): void {
  const book = tree.value?.books.find(
    (item) => id === item.relPath || id.startsWith(`${item.relPath}/`),
  );
  if (book) {
    bookRelPath.value = book.relPath;
  }
}

function reconcilePathChange(): void {
  const change = pathChange.value;
  if (!change) return;
  const mapRoute = (route: MobileScreen): MobileScreen | null => {
    if (route.name === "book") {
      if (!pathAffected(route.bookRelPath, change.from)) return route;
      return change.to === null
        ? null
        : { name: "book", bookRelPath: mapPath(route.bookRelPath, change.from, change.to) };
    }
    if (route.name === "folder") {
      if (!pathAffected(route.folderRelPath, change.from)) return route;
      return change.to === null
        ? null
        : { name: "folder", folderRelPath: mapPath(route.folderRelPath, change.from, change.to) };
    }
    if (route.name === "document") {
      if (!pathAffected(route.docRelPath, change.from)) return route;
      return change.to === null
        ? null
        : { name: "document", docRelPath: mapPath(route.docRelPath, change.from, change.to) };
    }
    if (
      route.name === "chapter" &&
      change.to === null &&
      pathAffected(activeId.value ?? "", change.from)
    ) {
      return null;
    }
    return route;
  };
  const mapped = routeStack.value
    .map(mapRoute)
    .filter((route): route is MobileScreen => route !== null);
  routeStack.value = mapped.length > 0 ? mapped : [{ name: "library" }];
  if (bookRelPath.value !== null && pathAffected(bookRelPath.value, change.from)) {
    bookRelPath.value =
      change.to === null ? null : mapPath(bookRelPath.value, change.from, change.to);
  }
}

watch(
  () => [activeTab.value?.id ?? null, activeTab.value?.kind ?? null, busy.value] as const,
  ([id, kind, isBusy]) => {
    if (isBusy) return;
    const current = screen.value;
    if (id === null) {
      if (current.name === "chapter" || current.name === "document") {
        routeStack.value = [{ name: "library" }];
      }
      return;
    }
    if (current.name === "document" && kind !== "document") {
      if (kind === "chapter") syncBookFromChapter(id);
      replaceScreen({ name: "chapter" });
    } else if (current.name === "chapter" && kind !== "chapter") {
      replaceScreen({ name: "document", docRelPath: id });
    } else if (current.name === "document" && kind === "document" && current.docRelPath !== id) {
      replaceScreen({ name: "document", docRelPath: id });
    } else if (current.name === "chapter" && kind === "chapter") {
      syncBookFromChapter(id);
    }
  },
);

function goBack(): void {
  if (routeStack.value.length > 1) {
    routeStack.value = routeStack.value.slice(0, -1);
  } else {
    routeStack.value = [{ name: "library" }];
  }
}

function togglePanelSheet(): void {
  if (panelEntries.value.length === 0) return;
  if (!panelSheetOpen.value) hideKeyboard();
  if (activePanel.value === null) activePanel.value = panelEntries.value[0]?.id ?? null;
  panelSheetOpen.value = !panelSheetOpen.value;
  tocOpen.value = false;
  openTabsOpen.value = false;
}

function selectPanel(id: string): void {
  activePanel.value = id;
}

const selectedBook = computed<BookSummary | undefined>(() => {
  if (bookRelPath.value === null) return undefined;
  return tree.value?.books.find((book) => book.relPath === bookRelPath.value);
});

const selectedFolder = computed<DirectorySummary | undefined>(() => {
  if (screen.value.name !== "folder") return undefined;
  return findDirectory(tree.value, screen.value.folderRelPath);
});

const flatChapters = computed<ChapterSummary[]>(() => {
  const book = selectedBook.value;
  if (!book) return [];
  return [...book.chapters, ...book.volumes.flatMap((volume) => volume.chapters)];
});

const readBlocks = computed<ReadBlock[]>(() => {
  void contentRevision.value;
  void readRevision.value;
  const id = activeTab.value?.id;
  const text = id ? docFor(id) : "";
  const blocks: ReadBlock[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length === 0) continue;
    if (line.startsWith("### ")) blocks.push({ kind: "h3", text: line.slice(4) });
    else if (line.startsWith("## ")) blocks.push({ kind: "h2", text: line.slice(3) });
    else if (line.startsWith("# ")) blocks.push({ kind: "title", text: line.slice(2) });
    else blocks.push({ kind: "p", text: line });
  }
  return blocks;
});

function bookChapterCount(book: BookSummary): number {
  return (
    book.chapters.length + book.volumes.reduce((total, volume) => total + volume.chapters.length, 0)
  );
}

function openBook(book: BookSummary): void {
  bookRelPath.value = book.relPath;
  navigate({ name: "book", bookRelPath: book.relPath });
}

function openFolder(folder: DirectorySummary): void {
  navigate({ name: "folder", folderRelPath: folder.relPath });
}

async function openChapter(chapter: ChapterSummary): Promise<void> {
  const book = tree.value?.books.find((item) => chapter.relPath.startsWith(`${item.relPath}/`));
  if (book) bookRelPath.value = book.relPath;
  await selectChapter(chapter);
  if (activeId.value === chapter.relPath) {
    tocOpen.value = false;
    openTabsOpen.value = false;
    if (screen.value.name !== "chapter") navigate({ name: "chapter" });
  }
}

async function openDocument(document: DocumentSummary): Promise<void> {
  const ok = await openEntry(document.relPath, document.title);
  if (ok && activeId.value === document.relPath) {
    navigate({ name: "document", docRelPath: document.relPath });
  }
}

async function continueBook(book: BookSummary): Promise<void> {
  const chapters = [...book.chapters, ...book.volumes.flatMap((volume) => volume.chapters)];
  const active = activeTab.value;
  const target = chapters.find((chapter) => chapter.relPath === active?.id) ?? chapters[0];
  if (target) await openChapter(target);
}

function backToLibrary(): void {
  hideKeyboard();
  routeStack.value = [{ name: "library" }];
  tocOpen.value = false;
  openTabsOpen.value = false;
}

function backToBook(): void {
  hideKeyboard();
  if (routeStack.value.length > 1) {
    const previous = routeStack.value[routeStack.value.length - 2];
    if (previous?.name === "book") {
      goBack();
      tocOpen.value = false;
      return;
    }
  }
  if (bookRelPath.value !== null) {
    routeStack.value = [{ name: "library" }, { name: "book", bookRelPath: bookRelPath.value }];
  } else {
    routeStack.value = [{ name: "library" }];
  }
  tocOpen.value = false;
}

function toggleReadMode(): void {
  readMode.value = !readMode.value;
  if (readMode.value) {
    hideKeyboard();
    readRevision.value += 1;
  } else {
    void nextTick(() => editorRef.value?.focus());
  }
}

function toggleToc(): void {
  if (!tocOpen.value) hideKeyboard();
  tocOpen.value = !tocOpen.value;
  openTabsOpen.value = false;
  if (tocOpen.value && tabs.value.length === 0) tocSection.value = "toc";
}

function toggleOpenTabs(): void {
  if (!openTabsOpen.value) hideKeyboard();
  openTabsOpen.value = !openTabsOpen.value;
  tocOpen.value = false;
}

async function switchToTab(id: string): Promise<void> {
  activateTab(id);
  tocOpen.value = false;
  openTabsOpen.value = false;
  const tab = tabs.value.find((item) => item.id === id);
  if (!tab) return;
  if (tab.kind === "chapter") {
    syncBookFromChapter(id);
    if (screen.value.name !== "chapter") replaceScreen({ name: "chapter" });
  } else if (screen.value.name !== "document" || screen.value.docRelPath !== id) {
    replaceScreen({ name: "document", docRelPath: id });
  }
}

function closeOpenTab(id: string): void {
  closeTab(id);
  tocOpen.value = false;
  openTabsOpen.value = false;
}

function sourceStem(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.[^.]+$/, "") || "导入内容";
}

function askPrompt(
  title: string,
  label: string,
  initial: string,
  confirmLabel: string,
  apply: (value: string) => Promise<boolean>,
): void {
  rootMenuOpen.value = false;
  hideKeyboard();
  prompt.value = { title, label, initial, confirmLabel, apply };
}

function cancelPrompt(): void {
  if (!dialogBusy.value) prompt.value = null;
}

async function submitPrompt(value: string): Promise<void> {
  const current = prompt.value;
  if (!current || dialogBusy.value) return;
  dialogBusy.value = true;
  try {
    if ((await current.apply(value)) && prompt.value === current) prompt.value = null;
  } finally {
    dialogBusy.value = false;
  }
}

function askConfirm(
  title: string,
  message: string,
  detail: string,
  confirmLabel: string,
  apply: () => Promise<boolean>,
): void {
  hideKeyboard();
  confirm.value = { title, message, detail, confirmLabel, apply };
}

function cancelConfirm(): void {
  if (!dialogBusy.value) confirm.value = null;
}

async function submitConfirm(): Promise<void> {
  const current = confirm.value;
  if (!current || dialogBusy.value) return;
  dialogBusy.value = true;
  try {
    if ((await current.apply()) && confirm.value === current) confirm.value = null;
  } finally {
    dialogBusy.value = false;
  }
}

function newBook(): void {
  askPrompt("新建书", "书名", "", "新建", (name) => createBook(name));
}

function newRootDirectory(): void {
  askPrompt("新建目录", "目录名", "", "新建", (name) => createDirectory(null, name));
}

async function createDocumentAndOpen(
  parentRelPath: string | null,
  title: string,
): Promise<boolean> {
  const ok = await createDocument(parentRelPath, title);
  if (ok && activeId.value === lastCreatedPath.value && activeId.value !== null) {
    navigate({ name: "document", docRelPath: activeId.value });
  }
  return ok;
}

async function createChapterAndOpen(
  bookRelPath: string,
  title: string,
  volume: string | null,
): Promise<boolean> {
  const ok = await createChapter(bookRelPath, title, volume);
  if (ok && activeId.value === lastCreatedPath.value && activeId.value !== null) {
    syncBookFromChapter(activeId.value);
    navigate({ name: "chapter" });
  }
  return ok;
}

function newRootDocument(): void {
  askPrompt("新建文档", "文档名", "", "新建", (name) => createDocumentAndOpen(null, name));
}

async function importBookAtRoot(): Promise<void> {
  rootMenuOpen.value = false;
  const source = await pickImportFile("book");
  if (source === null) return;
  askPrompt("导入 TXT 为书", "书名", sourceStem(source), "导入", (name) =>
    importBook(source, name),
  );
}

async function importDocumentInto(parentRelPath: string | null): Promise<void> {
  rootMenuOpen.value = false;
  const source = await pickImportFile("document");
  if (source === null) return;
  const ok = await importDocument(source, parentRelPath, null);
  if (ok && activeId.value === lastCreatedPath.value && activeId.value !== null) {
    navigate({ name: "document", docRelPath: activeId.value });
  }
}

function openTarget(target: EntryTarget): void {
  if (busy.value) return;
  hideKeyboard();
  actionTarget.value = target;
}

function renameTarget(target: EntryTarget): void {
  if (target.kind === "chapter") {
    askPrompt("修改章节标题", "章节标题", target.title, "保存", async (title) => {
      const ok = await renameChapterTitle(target.relPath, title);
      if (ok) reconcilePathChange();
      return ok;
    });
    return;
  }
  askPrompt(
    target.kind === "book" ? "重命名书" : "重命名",
    target.kind === "document" ? "文件名" : "名称",
    target.initialName ?? target.title,
    "保存",
    async (name) => {
      const ok = await renameEntry(target.relPath, name);
      if (ok) reconcilePathChange();
      return ok;
    },
  );
}

function deleteTarget(target: EntryTarget): void {
  const what =
    target.kind === "book"
      ? "书"
      : target.kind === "volume"
        ? "卷"
        : target.kind === "chapter"
          ? "章节"
          : target.kind === "directory"
            ? "目录"
            : "文档";
  const recursive =
    target.kind === "book" || target.kind === "volume" || target.kind === "directory";
  askConfirm(
    `删除${what}`,
    `确定删除“${target.title}”吗？此操作不可撤销。`,
    recursive ? "其中的章节、子目录和文档也会一并删除。" : "文件将从书库中删除。",
    "删除",
    async () => {
      const ok = await deleteEntry(target.relPath);
      if (ok) reconcilePathChange();
      return ok;
    },
  );
}

function chooseAction(id: string): void {
  const target = actionTarget.value;
  actionTarget.value = null;
  if (!target) return;
  const parent = target.relPath;
  switch (id) {
    case "new-chapter":
      if (target.bookRelPath) {
        const volume = target.newChapterInVolume ?? null;
        askPrompt(volume ? `在“${volume}”新建章节` : "新建章节", "章节标题", "", "新建", (title) =>
          createChapterAndOpen(target.bookRelPath as string, title, volume),
        );
      }
      return;
    case "new-volume":
      if (target.kind === "book") {
        askPrompt("新建卷", "卷名", "", "新建", (name) => createVolume(target.relPath, name));
      }
      return;
    case "new-document":
      askPrompt("新建文档", "文档名", "", "新建", (name) => createDocumentAndOpen(parent, name));
      return;
    case "new-directory":
      askPrompt("新建目录", "目录名", "", "新建", (name) => createDirectory(parent, name));
      return;
    case "import-document":
      void importDocumentInto(parent);
      return;
    case "rename":
      renameTarget(target);
      return;
    case "delete":
      deleteTarget(target);
      return;
  }
}

const actionItems = computed<ActionListItem[]>(() =>
  actionTarget.value ? actionsFor(actionTarget.value) : [],
);

function openBookDocument(document: DocumentSummary): void {
  void openDocument(document);
}

function openRootDocument(document: DocumentSummary): void {
  void openDocument(document);
}

function folderLabel(relPath: string): string {
  const parts = relPath.split("/");
  if (parts.length === 1) return parts[0] ?? relPath;
  if (parts.length === 2 && tree.value?.books.some((book) => book.relPath === parts[0])) {
    return parts[1] ?? relPath;
  }
  return parts[parts.length - 1] ?? relPath;
}

let disposeBackButton: (() => void) | null = null;

function handleBack(): void {
  if (busy.value) return;
  if (normalizePrompt.value) {
    cancelNormalize();
    return;
  }
  if (discardPrompt.value) {
    cancelDiscardClose();
    return;
  }
  if (prompt.value) {
    if (!dialogBusy.value) prompt.value = null;
    return;
  }
  if (confirm.value) {
    if (!dialogBusy.value) confirm.value = null;
    return;
  }
  if (actionTarget.value) {
    actionTarget.value = null;
    return;
  }
  if (importReport.value) {
    clearImportReport();
    return;
  }
  if (rootMenuOpen.value) {
    rootMenuOpen.value = false;
    return;
  }
  if (panelSheetOpen.value) {
    panelSheetOpen.value = false;
    return;
  }
  if (openTabsOpen.value) {
    openTabsOpen.value = false;
    return;
  }
  if (tocOpen.value) {
    tocOpen.value = false;
    return;
  }
  if (screen.value.name === "chapter" && activeTab.value !== null) {
    if (!readMode.value && document.documentElement.dataset.imeVisible === "true") {
      hideKeyboard();
      return;
    }
    backToBook();
    return;
  }
  if (screen.value.name === "document") {
    if (document.documentElement.dataset.imeVisible === "true") {
      hideKeyboard();
      return;
    }
    hideKeyboard();
    goBack();
    return;
  }
  if (screen.value.name === "folder") {
    hideKeyboard();
    goBack();
    return;
  }
  if (screen.value.name === "book" && selectedBook.value !== undefined) {
    backToLibrary();
    return;
  }
  void exitApp();
}

onMounted(() => {
  if (/Android/i.test(navigator.userAgent)) {
    disposeBackButton = onBackButtonPress(handleBack);
  }
});

onBeforeUnmount(() => {
  disposeBackButton?.();
  disposeBackButton = null;
});

function openBookFolderAction(folder: DirectorySummary, bookRelPathValue?: string): void {
  openTarget(
    directoryTarget(folder, {
      bookRelPath: bookRelPathValue,
      parentRelPath: bookRelPathValue ?? null,
    }),
  );
}
</script>

<template>
  <div class="lore-mobile">
    <div v-if="errorMessage" class="lore-error-banner" role="alert">
      <span>{{ errorMessage }}</span>
      <button type="button" class="lore-link-button" @click="errorMessage = null">关闭</button>
    </div>

    <div v-if="vaultPath === null" class="lore-welcome">
      <div class="lore-welcome-card">
        <p class="lore-welcome-kicker">Lore</p>
        <h1>作者自己的写作与知识库</h1>
        <p class="lore-welcome-text">
          选择一个文件夹作为书库。书稿以 Markdown 文件保存在本地，离开 Lore 也能读写。
        </p>
        <button type="button" class="lore-primary-button" :disabled="loading" @click="chooseVault">
          {{ loading ? "正在打开…" : "选择书库文件夹" }}
        </button>
      </div>
    </div>

    <template
      v-else-if="
        screen.name === 'library' ||
        (screen.name === 'book' && !selectedBook) ||
        (screen.name === 'folder' && !selectedFolder) ||
        (screen.name === 'chapter' && activeTab?.kind !== 'chapter') ||
        (screen.name === 'document' && activeTab?.kind !== 'document')
      "
    >
      <header class="lore-mobile-topbar">
        <div class="lore-brand">Lore</div>
        <div class="lore-mobile-topbar-spacer" />
        <SlotList name="shell.topbar.actions" :slot-props="{ shell: 'mobile' }" />
        <button
          type="button"
          class="lore-mobile-icon-button"
          aria-label="新建或导入"
          :disabled="busy || loading"
          @click="rootMenuOpen = true"
        >
          ＋
        </button>
        <button
          v-if="panelEntries.length > 0"
          type="button"
          class="lore-mobile-icon-button"
          aria-label="辅助面板"
          @click="togglePanelSheet"
        >
          ⋯
        </button>
        <button
          type="button"
          class="lore-ghost-button"
          :disabled="loading || busy"
          aria-label="切换书库"
          @click="chooseVault"
        >
          切换书库
        </button>
      </header>

      <main class="lore-mobile-page">
        <section class="lore-mobile-section">
          <div class="lore-mobile-section-head">
            <h2>书籍</h2>
            <button type="button" class="lore-link-button" @click="newBook">新建书</button>
          </div>
          <div v-if="!tree || tree.books.length === 0" class="lore-mobile-empty">
            书库里还没有书。
            <button type="button" class="lore-link-button" @click="newBook">新建书</button>
            或
            <button type="button" class="lore-link-button" @click="importBookAtRoot">
              导入 TXT</button
            >。
          </div>
          <div v-else class="lore-mobile-bookshelf">
            <button
              v-for="book in tree.books"
              :key="book.relPath"
              type="button"
              class="lore-mobile-book-card"
              @click="openBook(book)"
            >
              <span class="lore-mobile-book-cover">{{ book.name.slice(0, 1) }}</span>
              <span class="lore-mobile-book-meta">
                <span class="lore-mobile-book-name">{{ book.name }}</span>
                <span class="lore-mobile-book-count">{{ bookChapterCount(book) }} 章</span>
              </span>
            </button>
          </div>
        </section>

        <section class="lore-mobile-section">
          <div class="lore-mobile-section-head">
            <h2>文档</h2>
            <button type="button" class="lore-link-button" @click="newRootDocument">
              新建文档
            </button>
          </div>
          <div
            v-if="!tree || (tree.directories.length === 0 && tree.documents.length === 0)"
            class="lore-mobile-empty"
          >
            还没有普通目录或文档。
            <button type="button" class="lore-link-button" @click="newRootDocument">
              新建文档
            </button>
            或
            <button type="button" class="lore-link-button" @click="importDocumentInto(null)">
              导入文档</button
            >。
          </div>
          <ul v-else class="lore-mobile-doc-list">
            <li
              v-for="folder in tree.directories"
              :key="folder.relPath"
              class="lore-mobile-doc-row"
            >
              <button type="button" class="lore-mobile-chapter-item" @click="openFolder(folder)">
                <span aria-hidden="true">▸</span> {{ folder.name }}
              </button>
              <button
                type="button"
                class="lore-mobile-icon-button"
                aria-label="更多操作"
                :aria-description="`更多操作：${folder.name}`"
                :title="`更多操作：${folder.name}`"
                @click="openBookFolderAction(folder)"
              >
                ⋯
              </button>
            </li>
            <li
              v-for="document in tree.documents"
              :key="document.relPath"
              class="lore-mobile-doc-row"
            >
              <button
                type="button"
                class="lore-mobile-chapter-item"
                @click="openRootDocument(document)"
              >
                <span aria-hidden="true">▤</span> {{ document.title }}
              </button>
              <button
                type="button"
                class="lore-mobile-icon-button"
                aria-label="更多操作"
                :aria-description="`更多操作：${document.title}`"
                :title="`更多操作：${document.title}`"
                @click="openTarget(documentTarget(document, { parentRelPath: null }))"
              >
                ⋯
              </button>
            </li>
          </ul>
        </section>
        <SlotList name="library.page.sections" :slot-props="{ vaultPath }" />
      </main>
    </template>

    <template v-else-if="screen.name === 'book' && selectedBook">
      <header class="lore-mobile-topbar">
        <button
          type="button"
          class="lore-mobile-icon-button"
          aria-label="返回书库"
          @click="backToLibrary"
        >
          ‹
        </button>
        <div class="lore-mobile-topbar-title">{{ selectedBook.name }}</div>
        <button
          type="button"
          class="lore-mobile-icon-button"
          aria-label="书操作"
          @click="openTarget(bookTarget(selectedBook))"
        >
          ⋯
        </button>
      </header>

      <main class="lore-mobile-page">
        <section class="lore-mobile-book-header">
          <div class="lore-mobile-book-cover large">{{ selectedBook.name.slice(0, 1) }}</div>
          <div>
            <h1>{{ selectedBook.name }}</h1>
            <p>{{ bookChapterCount(selectedBook) }} 章</p>
            <button
              v-if="flatChapters.length > 0"
              type="button"
              class="lore-primary-button"
              @click="continueBook(selectedBook)"
            >
              继续写作
            </button>
          </div>
        </section>

        <section class="lore-mobile-section">
          <div class="lore-mobile-section-head">
            <h2>目录</h2>
            <button
              type="button"
              class="lore-link-button"
              @click="openTarget(bookTarget(selectedBook))"
            >
              管理
            </button>
          </div>
          <ul v-if="selectedBook.chapters.length > 0" class="lore-mobile-chapter-list">
            <li
              v-for="chapter in selectedBook.chapters"
              :key="chapter.relPath"
              class="lore-mobile-row"
            >
              <button type="button" class="lore-mobile-chapter-item" @click="openChapter(chapter)">
                {{ chapter.title }}
              </button>
              <button
                type="button"
                class="lore-mobile-icon-button"
                aria-label="更多操作"
                :aria-description="`更多操作：${chapter.title}`"
                :title="`更多操作：${chapter.title}`"
                @click="openTarget(chapterTarget(selectedBook, chapter))"
              >
                ⋯
              </button>
            </li>
          </ul>
          <div
            v-for="volume in selectedBook.volumes"
            :key="volume.relPath"
            class="lore-mobile-volume"
          >
            <div class="lore-mobile-row">
              <h3>{{ volume.name }}</h3>
              <button
                type="button"
                class="lore-mobile-icon-button"
                aria-label="更多操作"
                :aria-description="`更多操作：${volume.name}`"
                :title="`更多操作：${volume.name}`"
                @click="openTarget(volumeTarget(selectedBook, volume.name, volume.relPath))"
              >
                ⋯
              </button>
            </div>
            <ul v-if="volume.chapters.length > 0" class="lore-mobile-chapter-list">
              <li v-for="chapter in volume.chapters" :key="chapter.relPath" class="lore-mobile-row">
                <button
                  type="button"
                  class="lore-mobile-chapter-item"
                  @click="openChapter(chapter)"
                >
                  {{ chapter.title }}
                </button>
                <button
                  type="button"
                  class="lore-mobile-icon-button"
                  aria-label="更多操作"
                  :aria-description="`更多操作：${chapter.title}`"
                  :title="`更多操作：${chapter.title}`"
                  @click="openTarget(chapterTarget(selectedBook, chapter))"
                >
                  ⋯
                </button>
              </li>
            </ul>
          </div>
        </section>

        <section
          v-if="selectedBook.directories.length > 0 || selectedBook.documents.length > 0"
          class="lore-mobile-section"
        >
          <div class="lore-mobile-section-head"><h2>文档与目录</h2></div>
          <ul class="lore-mobile-doc-list">
            <li
              v-for="folder in selectedBook.directories"
              :key="folder.relPath"
              class="lore-mobile-doc-row"
            >
              <button type="button" class="lore-mobile-chapter-item" @click="openFolder(folder)">
                <span aria-hidden="true">▸</span> {{ folder.name }}
              </button>
              <button
                type="button"
                class="lore-mobile-icon-button"
                aria-label="更多操作"
                :aria-description="`更多操作：${folder.name}`"
                :title="`更多操作：${folder.name}`"
                @click="
                  openTarget(
                    directoryTarget(folder, {
                      bookRelPath: selectedBook.relPath,
                      parentRelPath: selectedBook.relPath,
                    }),
                  )
                "
              >
                ⋯
              </button>
            </li>
            <li
              v-for="document in selectedBook.documents"
              :key="document.relPath"
              class="lore-mobile-doc-row"
            >
              <button
                type="button"
                class="lore-mobile-chapter-item"
                @click="openBookDocument(document)"
              >
                <span aria-hidden="true">▤</span> {{ document.title }}
              </button>
              <button
                type="button"
                class="lore-mobile-icon-button"
                aria-label="更多操作"
                :aria-description="`更多操作：${document.title}`"
                :title="`更多操作：${document.title}`"
                @click="
                  openTarget(
                    documentTarget(document, {
                      bookRelPath: selectedBook.relPath,
                      parentRelPath: selectedBook.relPath,
                    }),
                  )
                "
              >
                ⋯
              </button>
            </li>
          </ul>
        </section>
        <SlotList
          name="book.page.sections"
          :slot-props="{ bookRelPath: selectedBook.relPath, bookName: selectedBook.name }"
        />
      </main>
    </template>

    <template v-else-if="screen.name === 'folder' && selectedFolder">
      <header class="lore-mobile-topbar">
        <button
          type="button"
          class="lore-mobile-icon-button"
          aria-label="返回上一级"
          @click="goBack"
        >
          ‹
        </button>
        <div class="lore-mobile-topbar-title">{{ folderLabel(selectedFolder.relPath) }}</div>
        <button
          type="button"
          class="lore-mobile-icon-button"
          aria-label="更多操作"
          :aria-description="`更多操作：${selectedFolder.name}`"
          :title="`更多操作：${selectedFolder.name}`"
          @click="
            openTarget(
              directoryTarget(selectedFolder, {
                parentRelPath: selectedFolder.relPath.split('/').slice(0, -1).join('/') || null,
              }),
            )
          "
        >
          ⋯
        </button>
      </header>
      <main class="lore-mobile-page">
        <section class="lore-mobile-section">
          <h2>目录</h2>
          <div
            v-if="selectedFolder.directories.length === 0 && selectedFolder.documents.length === 0"
            class="lore-mobile-empty"
          >
            这个目录还是空的。
            <button
              type="button"
              class="lore-link-button"
              @click="
                openTarget(
                  directoryTarget(selectedFolder, { parentRelPath: selectedFolder.relPath }),
                )
              "
            >
              新建内容
            </button>
          </div>
          <ul v-else class="lore-mobile-doc-list">
            <li
              v-for="folder in selectedFolder.directories"
              :key="folder.relPath"
              class="lore-mobile-doc-row"
            >
              <button type="button" class="lore-mobile-chapter-item" @click="openFolder(folder)">
                <span aria-hidden="true">▸</span> {{ folder.name }}
              </button>
              <button
                type="button"
                class="lore-mobile-icon-button"
                aria-label="更多操作"
                :aria-description="`更多操作：${folder.name}`"
                :title="`更多操作：${folder.name}`"
                @click="
                  openTarget(directoryTarget(folder, { parentRelPath: selectedFolder.relPath }))
                "
              >
                ⋯
              </button>
            </li>
            <li
              v-for="document in selectedFolder.documents"
              :key="document.relPath"
              class="lore-mobile-doc-row"
            >
              <button
                type="button"
                class="lore-mobile-chapter-item"
                @click="openBookDocument(document)"
              >
                <span aria-hidden="true">▤</span> {{ document.title }}
              </button>
              <button
                type="button"
                class="lore-mobile-icon-button"
                aria-label="更多操作"
                :aria-description="`更多操作：${document.title}`"
                :title="`更多操作：${document.title}`"
                @click="
                  openTarget(documentTarget(document, { parentRelPath: selectedFolder.relPath }))
                "
              >
                ⋯
              </button>
            </li>
          </ul>
        </section>
      </main>
    </template>

    <template v-else-if="screen.name === 'chapter' && activeTab && activeTab.kind === 'chapter'">
      <header class="lore-mobile-topbar">
        <button
          type="button"
          class="lore-mobile-icon-button"
          aria-label="返回书页面"
          @click="backToBook"
        >
          ‹
        </button>
        <div class="lore-mobile-topbar-title">{{ activeTab.title }}</div>
        <button
          v-if="panelEntries.length > 0"
          type="button"
          class="lore-mobile-icon-button"
          aria-label="辅助面板"
          @click="togglePanelSheet"
        >
          ⋯
        </button>
        <button
          type="button"
          class="lore-mobile-icon-button"
          :aria-label="readMode ? '切换到写作模式' : '切换到阅读模式'"
          :title="readMode ? '切换到写作模式' : '切换到阅读模式'"
          @click="toggleReadMode"
        >
          <svg v-if="readMode" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path
              d="M4 20l3.5-1 10-10-2.5-2.5-10 10L4 20zm12.5-14.5l2 2"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path
              d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linejoin="round"
            />
            <circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8" />
          </svg>
        </button>
      </header>

      <main class="lore-mobile-editor-area">
        <EditorMount
          v-show="!readMode"
          ref="editorRef"
          :active-id="activeTab.id"
          :autofocus="!readMode"
        />
        <article v-show="readMode" class="lore-mobile-read" aria-label="阅读模式">
          <template v-for="(block, index) in readBlocks" :key="index">
            <h1 v-if="block.kind === 'title'">{{ block.text }}</h1>
            <h2 v-else-if="block.kind === 'h2'">{{ block.text }}</h2>
            <h3 v-else-if="block.kind === 'h3'">{{ block.text }}</h3>
            <p v-else>{{ block.text }}</p>
          </template>
        </article>
      </main>

      <div
        v-if="activeTab.saveState === 'error' && activeTab.saveError"
        class="lore-mobile-save-error"
        role="alert"
      >
        <span class="lore-mobile-save-error-text">{{ activeTab.saveError }}</span>
        <span v-if="activeTab.conflict" class="lore-mobile-save-error-actions">
          <button
            type="button"
            class="lore-mobile-bar-button"
            aria-label="用当前内容替换磁盘上的文件"
            @click="overwriteTab(activeTab.id)"
          >
            覆盖磁盘
          </button>
          <button
            type="button"
            class="lore-mobile-bar-button"
            aria-label="放弃本地修改，重新读取磁盘上的文件"
            @click="reloadTab(activeTab.id)"
          >
            加载磁盘
          </button>
        </span>
        <button v-else type="button" class="lore-mobile-bar-button" @click="retryTab(activeTab.id)">
          重试
        </button>
      </div>

      <footer class="lore-mobile-editor-bar">
        <button type="button" class="lore-mobile-bar-button" @click="toggleToc">目录</button>
        <div class="lore-mobile-editor-meta">
          <span class="lore-status-words">{{ activeTab.wordCount }} 字</span>
          <span
            v-if="activeTab.needsNormalization"
            class="lore-status-badge"
            :title="`${activeTab.encoding} / ${newlineLabel(activeTab.newline)}`"
          >
            {{ activeTab.encoding }} / {{ newlineLabel(activeTab.newline) }}
          </span>
          <span class="lore-status-save" :class="activeTab.saveState">{{
            saveStateLabel(activeTab)
          }}</span>
          <SlotKeyed name="statusbar.items" :slot-props="documentSlotProps" />
        </div>
      </footer>

      <div v-if="tocOpen" class="lore-mobile-sheet-backdrop" @click.self="toggleToc">
        <div
          class="lore-mobile-sheet"
          role="dialog"
          aria-modal="true"
          :aria-label="tocSection === 'toc' ? '章节目录' : '已打开章节'"
        >
          <div class="lore-mobile-sheet-header">
            <div class="lore-mobile-sheet-tabs">
              <button
                type="button"
                class="lore-mobile-panel-tab"
                :class="{ active: tocSection === 'toc' }"
                :aria-pressed="tocSection === 'toc'"
                @click="tocSection = 'toc'"
              >
                目录
              </button>
              <button
                type="button"
                class="lore-mobile-panel-tab"
                :class="{ active: tocSection === 'open' }"
                :aria-pressed="tocSection === 'open'"
                @click="tocSection = 'open'"
              >
                已打开 {{ tabs.length }}
              </button>
            </div>
            <button
              type="button"
              class="lore-mobile-icon-button"
              aria-label="关闭目录"
              @click="toggleToc"
            >
              ×
            </button>
          </div>
          <ul v-if="tocSection === 'toc'" class="lore-mobile-chapter-list">
            <li v-for="chapter in flatChapters" :key="chapter.relPath">
              <button
                type="button"
                class="lore-mobile-chapter-item"
                :class="{ active: chapter.relPath === activeTab.id }"
                @click="openChapter(chapter)"
              >
                {{ chapter.title }}
              </button>
            </li>
          </ul>
          <template v-else>
            <p v-if="tabs.length === 0" class="lore-mobile-empty">还没有打开的章节。</p>
            <ul v-else class="lore-mobile-chapter-list" aria-label="已打开章节">
              <li v-for="tab in tabs" :key="tab.id" class="lore-mobile-open-item">
                <button
                  type="button"
                  class="lore-mobile-chapter-item"
                  :class="{ active: tab.id === activeId }"
                  @click="switchToTab(tab.id)"
                >
                  {{ tab.title }}
                </button>
                <button
                  type="button"
                  class="lore-mobile-icon-button"
                  :aria-label="`关闭 ${tab.title}`"
                  @click="closeOpenTab(tab.id)"
                >
                  ×
                </button>
              </li>
            </ul>
          </template>
        </div>
      </div>
    </template>

    <template v-else-if="screen.name === 'document' && activeTab && activeTab.kind === 'document'">
      <header class="lore-mobile-topbar">
        <button
          type="button"
          class="lore-mobile-icon-button"
          aria-label="返回上一页"
          @click="goBack"
        >
          ‹
        </button>
        <div class="lore-mobile-topbar-title">{{ activeTab.title }}</div>
        <button
          type="button"
          class="lore-mobile-icon-button"
          aria-label="已打开文档"
          @click="toggleOpenTabs"
        >
          标签
        </button>
        <button
          type="button"
          class="lore-mobile-icon-button"
          aria-label="更多操作"
          :aria-description="`更多操作：${activeTab.title}`"
          :title="`更多操作：${activeTab.title}`"
          @click="
            openTarget(
              documentTarget(
                {
                  title: activeTab.title,
                  relPath: activeTab.id,
                  fileName: activeTab.id.split('/').pop() ?? activeTab.id,
                },
                { parentRelPath: activeTab.id.split('/').slice(0, -1).join('/') || null },
              ),
            )
          "
        >
          ⋯
        </button>
      </header>

      <main class="lore-mobile-editor-area">
        <EditorMount :active-id="activeTab.id" />
      </main>

      <div
        v-if="activeTab.saveState === 'error' && activeTab.saveError"
        class="lore-mobile-save-error"
        role="alert"
      >
        <span class="lore-mobile-save-error-text">{{ activeTab.saveError }}</span>
        <span v-if="activeTab.conflict" class="lore-mobile-save-error-actions">
          <button
            type="button"
            class="lore-mobile-bar-button"
            aria-label="用当前内容替换磁盘上的文件"
            @click="overwriteTab(activeTab.id)"
          >
            覆盖磁盘
          </button>
          <button
            type="button"
            class="lore-mobile-bar-button"
            aria-label="放弃本地修改，重新读取磁盘上的文件"
            @click="reloadTab(activeTab.id)"
          >
            加载磁盘
          </button>
        </span>
        <button v-else type="button" class="lore-mobile-bar-button" @click="retryTab(activeTab.id)">
          重试
        </button>
      </div>

      <footer class="lore-mobile-editor-bar">
        <span class="lore-kind-badge">文档</span>
        <div class="lore-mobile-editor-meta">
          <span class="lore-status-words">{{ activeTab.wordCount }} 字</span>
          <span v-if="activeTab.needsNormalization" class="lore-status-badge"
            >{{ activeTab.encoding }} / {{ newlineLabel(activeTab.newline) }}</span
          >
          <span class="lore-status-save" :class="activeTab.saveState">{{
            saveStateLabel(activeTab)
          }}</span>
          <SlotKeyed name="statusbar.items" :slot-props="documentSlotProps" />
        </div>
      </footer>

      <div v-if="openTabsOpen" class="lore-mobile-sheet-backdrop" @click.self="toggleOpenTabs">
        <div class="lore-mobile-sheet" role="dialog" aria-modal="true" aria-label="已打开">
          <div class="lore-mobile-sheet-header">
            <strong>已打开 {{ tabs.length }}</strong>
            <button
              type="button"
              class="lore-mobile-icon-button"
              aria-label="关闭已打开列表"
              @click="toggleOpenTabs"
            >
              ×
            </button>
          </div>
          <p v-if="tabs.length === 0" class="lore-mobile-empty">还没有打开的文档。</p>
          <ul v-else class="lore-mobile-chapter-list" aria-label="已打开的文档">
            <li v-for="tab in tabs" :key="tab.id" class="lore-mobile-open-item">
              <button
                type="button"
                class="lore-mobile-chapter-item"
                :class="{ active: tab.id === activeId }"
                @click="switchToTab(tab.id)"
              >
                {{ tab.title }}
              </button>
              <button
                type="button"
                class="lore-mobile-icon-button"
                :aria-label="`关闭 ${tab.title}`"
                @click="closeOpenTab(tab.id)"
              >
                ×
              </button>
            </li>
          </ul>
        </div>
      </div>
    </template>

    <div v-if="rootMenuOpen" class="lore-mobile-sheet-backdrop" @click.self="rootMenuOpen = false">
      <div class="lore-mobile-sheet" role="dialog" aria-modal="true" aria-label="新建或导入">
        <div class="lore-mobile-sheet-header">
          <strong>新建或导入</strong>
          <button
            type="button"
            class="lore-mobile-icon-button"
            aria-label="关闭新建菜单"
            @click="rootMenuOpen = false"
          >
            ×
          </button>
        </div>
        <div class="lore-action-list">
          <button type="button" class="lore-action-item" @click="newBook">新建书</button>
          <button type="button" class="lore-action-item" @click="newRootDocument">新建文档</button>
          <button type="button" class="lore-action-item" @click="newRootDirectory">新建目录</button>
          <button type="button" class="lore-action-item" @click="importBookAtRoot">
            导入 TXT 为书
          </button>
          <button type="button" class="lore-action-item" @click="importDocumentInto(null)">
            导入 TXT / Markdown 为文档
          </button>
        </div>
      </div>
    </div>

    <div v-if="panelSheetOpen" class="lore-mobile-sheet-backdrop" @click.self="togglePanelSheet">
      <div
        class="lore-mobile-sheet lore-mobile-panel-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="辅助面板"
      >
        <div class="lore-mobile-sheet-header">
          <strong>辅助面板</strong>
          <button
            type="button"
            class="lore-mobile-icon-button"
            aria-label="关闭辅助面板"
            @click="togglePanelSheet"
          >
            ×
          </button>
        </div>
        <div class="lore-mobile-panel-tabs">
          <button
            v-for="entry in panelEntries"
            :key="entry.id"
            type="button"
            class="lore-mobile-panel-tab"
            :class="{ active: activePanel === entry.id }"
            :aria-pressed="activePanel === entry.id"
            @click="selectPanel(entry.id)"
          >
            <span aria-hidden="true">{{ panelIcon(entry) }}</span>
            {{ panelTitle(entry) }}
          </button>
        </div>
        <div v-if="activePanel" class="lore-mobile-panel-content">
          <SlotKeyed name="app.panels" :entry-key="activePanel" :slot-props="documentSlotProps" />
        </div>
      </div>
    </div>

    <ActionListDialog
      v-if="actionTarget"
      sheet
      :title="`操作：${actionTarget.title}`"
      :actions="actionItems"
      @select="chooseAction"
      @cancel="actionTarget = null"
    />
    <PromptDialog
      v-if="prompt"
      sheet
      :key="`${prompt.title}:${prompt.initial}`"
      :title="prompt.title"
      :label="prompt.label"
      :initial="prompt.initial"
      :confirm-label="prompt.confirmLabel"
      :busy="dialogBusy"
      @confirm="submitPrompt"
      @cancel="cancelPrompt"
    />
    <ConfirmDialog
      v-if="confirm"
      sheet
      :title="confirm.title"
      :message="confirm.message"
      :detail="confirm.detail"
      :confirm-label="confirm.confirmLabel"
      :busy="dialogBusy"
      @confirm="submitConfirm"
      @cancel="cancelConfirm"
    />
    <ImportReportDialog
      v-if="importReport"
      sheet
      :report="importReport"
      :title="importReport.usedFallback ? '导入完成（已使用兜底分章）' : '导入完成'"
      @close="clearImportReport"
    />

    <div v-if="discardPrompt" class="lore-modal-backdrop">
      <div class="lore-modal" role="dialog" aria-modal="true" aria-labelledby="lore-discard-title">
        <h2 id="lore-discard-title">放弃未保存的修改？</h2>
        <p>“{{ discardPrompt.title }}”保存失败：{{ discardPrompt.message }}</p>
        <p class="lore-modal-note">关闭会放弃尚未写入磁盘的修改。</p>
        <div class="lore-modal-actions">
          <button type="button" class="lore-ghost-button" @click="cancelDiscardClose">取消</button>
          <button type="button" class="lore-primary-button" @click="confirmDiscardClose">
            放弃并关闭
          </button>
        </div>
      </div>
    </div>

    <div v-if="normalizePrompt" class="lore-modal-backdrop">
      <div
        class="lore-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lore-normalize-title"
      >
        <h2 id="lore-normalize-title">保存前转换文件格式？</h2>
        <p>
          这个文件目前是
          <code>{{ normalizePrompt.encoding }}</code>
          <template v-if="normalizePrompt.bom">（带 BOM）</template>
          、<code>{{ newlineLabel(normalizePrompt.newline) }}</code> 换行。保存后会统一写为
          UTF-8（无 BOM）、LF 换行。
        </p>
        <p v-if="normalizePrompt.lossy" class="lore-modal-note">
          文件中有无法可靠解码的字节，转换后会以替代字符保存，请先备份原文件。
        </p>
        <p class="lore-modal-note">原编码无法保留；正文内容不会改变。</p>
        <p class="lore-modal-note">“不保存并关闭”会丢弃本次修改，磁盘上的文件保持原样。</p>
        <div class="lore-modal-actions">
          <button
            type="button"
            class="lore-ghost-button lore-modal-action-aside"
            @click="discardNormalizeClose"
          >
            不保存并关闭
          </button>
          <button type="button" class="lore-ghost-button" @click="cancelNormalize">取消</button>
          <button type="button" class="lore-primary-button" @click="confirmNormalize">
            转换并保存
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
