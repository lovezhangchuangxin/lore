<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { useSlotSnapshot } from "@loreapp/ui-renderer-vue";
import { PanelMetaSchema, localizeText, type PanelMeta, type SlotEntry } from "@loreapp/mod-api";
import type { BookSummary, ChapterSummary, DocumentSummary } from "@loreapp/host";

import ActionListDialog, { type ActionListItem } from "./ActionListDialog.vue";
import ConfirmDialog from "./ConfirmDialog.vue";
import DirectoryBranch from "./DirectoryBranch.vue";
import EditorMount from "./EditorMount.vue";
import ImportReportDialog from "./ImportReportDialog.vue";
import PromptDialog from "./PromptDialog.vue";
import { getWorkbenchRuntime } from "../runtime";
import {
  actionsFor,
  bookTarget,
  chapterTarget,
  documentTarget,
  directoryTarget,
  volumeTarget,
  type EntryTarget,
} from "../workbench/actions";
import { useWorkbench } from "../workbench/useWorkbench";

const {
  errorMessage,
  vaultPath,
  loading,
  busy,
  tree,
  importReport,
  clearImportReport,
  chooseVault,
  onCloseRequested,
  onQuitRequested,
  closeWindow,
  exitApp,
  isBookExpanded,
  toggleBook,
  bookChapterCount,
  activeId,
  chapterSubtitle,
  selectChapter,
  openEntry,
  tabs,
  activateTab,
  closeTab,
  activeTab,
  newlineLabel,
  saveStateLabel,
  retryTab,
  overwriteTab,
  reloadTab,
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

const runtime = getWorkbenchRuntime();
const { SlotKeyed, SlotList } = runtime.slots;
const panelEntries = useSlotSnapshot(runtime.kernel.slots.getRegistry(), "app.panels");
const activePanel = ref<string | null>(null);
let disposeCloseRequest: (() => void) | null = null;
let disposeQuitRequest: (() => void) | null = null;

onMounted(() => {
  disposeCloseRequest = onCloseRequested(() => {
    void closeWindow();
  });
  disposeQuitRequest = onQuitRequested(() => {
    void exitApp();
  });
});

onBeforeUnmount(() => {
  disposeCloseRequest?.();
  disposeCloseRequest = null;
  disposeQuitRequest?.();
  disposeQuitRequest = null;
});

const activePanelEntry = computed(
  () => panelEntries.value.find((entry) => entry.id === activePanel.value) ?? null,
);
const documentSlotProps = computed(() => ({
  shell: "desktop" as const,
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

function togglePanel(id: string): void {
  activePanel.value = activePanel.value === id ? null : id;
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

const prompt = ref<PromptState | null>(null);
const confirm = ref<ConfirmState | null>(null);
const dialogBusy = ref(false);
const actionTarget = ref<EntryTarget | null>(null);
const actionItems = computed<ActionListItem[]>(() =>
  actionTarget.value ? actionsFor(actionTarget.value) : [],
);

function askPrompt(
  title: string,
  label: string,
  initial: string,
  confirmLabel: string,
  apply: (value: string) => Promise<boolean>,
): void {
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
    if ((await current.apply(value)) && prompt.value === current) {
      prompt.value = null;
    }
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
    if ((await current.apply()) && confirm.value === current) {
      confirm.value = null;
    }
  } finally {
    dialogBusy.value = false;
  }
}

function sourceStem(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.[^.]+$/, "") || "导入内容";
}

function newBook(): void {
  askPrompt("新建书", "书名", "", "新建", (name) => createBook(name));
}

function newRootDirectory(): void {
  askPrompt("新建目录", "目录名", "", "新建", (name) => createDirectory(null, name));
}

function newRootDocument(): void {
  askPrompt("新建文档", "文档名", "", "新建", (name) => createDocument(null, name));
}

function newChapterInBook(bookRelPath: string, volume: string | null): void {
  askPrompt(volume ? `在“${volume}”新建章节` : "新建章节", "章节标题", "", "新建", (title) =>
    createChapter(bookRelPath, title, volume),
  );
}

function renameTarget(target: EntryTarget): void {
  if (target.kind === "chapter") {
    askPrompt("修改章节标题", "章节标题", target.title, "保存", (title) =>
      renameChapterTitle(target.relPath, title),
    );
    return;
  }
  askPrompt(
    target.kind === "book" ? "重命名书" : "重命名",
    target.kind === "document" ? "文件名" : "名称",
    target.initialName ?? target.title,
    "保存",
    (name) => renameEntry(target.relPath, name),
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
    () => deleteEntry(target.relPath),
  );
}

async function importBookAtRoot(): Promise<void> {
  const source = await pickImportFile("book");
  if (source === null) return;
  askPrompt("导入 TXT 为书", "书名", sourceStem(source), "导入", (name) =>
    importBook(source, name),
  );
}

async function importDocumentInto(parentRelPath: string | null): Promise<void> {
  const source = await pickImportFile("document");
  if (source === null) return;
  await importDocument(source, parentRelPath, null);
}

function chooseAction(id: string): void {
  const target = actionTarget.value;
  actionTarget.value = null;
  if (!target) return;
  const parent = target.kind === "book" ? target.relPath : target.relPath;
  switch (id) {
    case "new-chapter":
      if (target.bookRelPath) {
        newChapterInBook(target.bookRelPath, target.newChapterInVolume ?? null);
      }
      return;
    case "new-volume":
      if (target.kind === "book") {
        askPrompt("新建卷", "卷名", "", "新建", (name) => createVolume(target.relPath, name));
      }
      return;
    case "new-document":
      askPrompt("新建文档", "文档名", "", "新建", (name) => createDocument(parent, name));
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

function openTarget(target: EntryTarget): void {
  actionTarget.value = target;
}

function openBookDocument(document: DocumentSummary): void {
  void openEntry(document.relPath, document.title);
}

function openBookChapter(book: BookSummary, chapter: ChapterSummary): void {
  void selectChapter(chapter);
}
</script>

<template>
  <div class="lore-app">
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
        <button
          type="button"
          class="lore-primary-button"
          :disabled="loading || busy"
          @click="chooseVault"
        >
          {{ loading ? "正在打开…" : "选择书库文件夹" }}
        </button>
      </div>
    </div>

    <template v-else>
      <header class="lore-topbar">
        <div class="lore-brand">Lore</div>
        <div class="lore-topbar-path" :title="vaultPath">{{ vaultPath }}</div>
        <SlotList name="shell.topbar.actions" :slot-props="{ shell: 'desktop' }" />
        <button
          type="button"
          class="lore-ghost-button"
          :disabled="loading || busy"
          @click="chooseVault"
        >
          切换书库
        </button>
      </header>

      <div class="lore-body">
        <aside class="lore-sidebar" aria-label="书库">
          <div class="lore-sidebar-toolbar">
            <button type="button" class="lore-ghost-button" :disabled="busy" @click="newBook">
              新建书
            </button>
            <button
              type="button"
              class="lore-ghost-button"
              :disabled="busy"
              @click="newRootDocument"
            >
              新建文档
            </button>
            <button
              type="button"
              class="lore-ghost-button"
              :disabled="busy"
              @click="newRootDirectory"
            >
              新建目录
            </button>
            <button
              type="button"
              class="lore-ghost-button"
              :disabled="busy"
              @click="importBookAtRoot"
            >
              导入书
            </button>
            <button
              type="button"
              class="lore-ghost-button"
              :disabled="busy"
              @click="importDocumentInto(null)"
            >
              导入文档
            </button>
          </div>

          <div
            v-if="
              tree &&
              tree.books.length === 0 &&
              tree.directories.length === 0 &&
              tree.documents.length === 0
            "
            class="lore-sidebar-empty"
          >
            书库还是空的。可以新建一本书或文档，也可以导入 TXT、Markdown。
          </div>

          <section
            v-if="tree && (tree.directories.length > 0 || tree.documents.length > 0)"
            class="lore-tree-section"
          >
            <h2 class="lore-tree-heading">文档</h2>
            <ul class="lore-tree-list">
              <DirectoryBranch
                v-for="directory in tree.directories"
                :key="directory.relPath"
                :directory="directory"
                :owner-rel-path="null"
                @select-document="openBookDocument"
                @action="openTarget"
              />
              <li v-for="document in tree.documents" :key="document.relPath" class="lore-tree-doc">
                <div class="lore-tree-row">
                  <button
                    type="button"
                    class="lore-tree-main lore-document-item"
                    :class="{ active: activeId === document.relPath }"
                    :title="document.fileName"
                    @click="openBookDocument(document)"
                  >
                    <span aria-hidden="true">▤</span>
                    <span class="lore-tree-label">{{ document.title }}</span>
                  </button>
                  <button
                    type="button"
                    class="lore-row-more"
                    aria-label="更多操作"
                    :aria-description="`更多操作：${document.title}`"
                    :title="`更多操作：${document.title}`"
                    @click="openTarget(documentTarget(document, { parentRelPath: null }))"
                  >
                    ⋯
                  </button>
                </div>
              </li>
            </ul>
          </section>

          <section v-for="book in tree?.books ?? []" :key="book.relPath" class="lore-book">
            <div class="lore-tree-row lore-book-row">
              <button
                type="button"
                class="lore-book-header lore-tree-main"
                :aria-expanded="isBookExpanded(book)"
                @click="toggleBook(book)"
              >
                <span class="lore-book-chevron" :class="{ open: isBookExpanded(book) }">›</span>
                <span class="lore-book-name lore-tree-label">{{ book.name }}</span>
                <span class="lore-book-count">{{ bookChapterCount(book) }} 章</span>
              </button>
              <button
                type="button"
                class="lore-row-more"
                aria-label="更多操作"
                :aria-description="`更多操作：${book.name}`"
                :title="`更多操作：${book.name}`"
                @click="openTarget(bookTarget(book))"
              >
                ⋯
              </button>
            </div>

            <template v-if="isBookExpanded(book)">
              <ul v-if="book.chapters.length > 0" class="lore-chapter-list">
                <li v-for="chapter in book.chapters" :key="chapter.relPath" class="lore-tree-row">
                  <button
                    type="button"
                    class="lore-chapter-item lore-tree-main"
                    :class="{ active: activeId === chapter.relPath }"
                    :title="chapterSubtitle(chapter)"
                    @click="openBookChapter(book, chapter)"
                  >
                    {{ chapter.title }}
                  </button>
                  <button
                    type="button"
                    class="lore-row-more"
                    aria-label="更多操作"
                    :aria-description="`更多操作：${chapter.title}`"
                    :title="`更多操作：${chapter.title}`"
                    @click="openTarget(chapterTarget(book, chapter))"
                  >
                    ⋯
                  </button>
                </li>
              </ul>

              <div v-for="volume in book.volumes" :key="volume.relPath" class="lore-volume">
                <div class="lore-tree-row lore-volume-row">
                  <h3 class="lore-volume-name">{{ volume.name }}</h3>
                  <button
                    type="button"
                    class="lore-row-more"
                    aria-label="更多操作"
                    :aria-description="`更多操作：${volume.name}`"
                    :title="`更多操作：${volume.name}`"
                    @click="openTarget(volumeTarget(book, volume.name, volume.relPath))"
                  >
                    ⋯
                  </button>
                </div>
                <ul v-if="volume.chapters.length > 0" class="lore-chapter-list">
                  <li
                    v-for="chapter in volume.chapters"
                    :key="chapter.relPath"
                    class="lore-tree-row"
                  >
                    <button
                      type="button"
                      class="lore-chapter-item lore-tree-main"
                      :class="{ active: activeId === chapter.relPath }"
                      :title="chapterSubtitle(chapter)"
                      @click="openBookChapter(book, chapter)"
                    >
                      {{ chapter.title }}
                    </button>
                    <button
                      type="button"
                      class="lore-row-more"
                      aria-label="更多操作"
                      :aria-description="`更多操作：${chapter.title}`"
                      :title="`更多操作：${chapter.title}`"
                      @click="openTarget(chapterTarget(book, chapter))"
                    >
                      ⋯
                    </button>
                  </li>
                </ul>
              </div>

              <section
                v-if="book.directories.length > 0 || book.documents.length > 0"
                class="lore-book-docs"
              >
                <h3 class="lore-tree-heading">书内文档</h3>
                <ul class="lore-tree-list">
                  <DirectoryBranch
                    v-for="directory in book.directories"
                    :key="directory.relPath"
                    :directory="directory"
                    :book-rel-path="book.relPath"
                    :owner-rel-path="book.relPath"
                    @select-document="openBookDocument"
                    @action="openTarget"
                  />
                  <li
                    v-for="document in book.documents"
                    :key="document.relPath"
                    class="lore-tree-doc"
                  >
                    <div class="lore-tree-row">
                      <button
                        type="button"
                        class="lore-tree-main lore-document-item"
                        :class="{ active: activeId === document.relPath }"
                        :title="document.fileName"
                        @click="openBookDocument(document)"
                      >
                        <span aria-hidden="true">▤</span>
                        <span class="lore-tree-label">{{ document.title }}</span>
                      </button>
                      <button
                        type="button"
                        class="lore-row-more"
                        aria-label="更多操作"
                        :aria-description="`更多操作：${document.title}`"
                        :title="`更多操作：${document.title}`"
                        @click="
                          openTarget(
                            documentTarget(document, {
                              bookRelPath: book.relPath,
                              parentRelPath: book.relPath,
                            }),
                          )
                        "
                      >
                        ⋯
                      </button>
                    </div>
                  </li>
                </ul>
              </section>
            </template>
          </section>

          <ul
            v-if="tree && tree.notices.length > 0"
            class="lore-scan-notices"
            aria-label="扫描提示"
          >
            <li v-for="notice in tree.notices" :key="`${notice.code}:${notice.relPath}`">
              {{ notice.message }}
            </li>
          </ul>
        </aside>

        <main class="lore-main">
          <div v-if="tabs.length > 0" class="lore-tabs" role="tablist">
            <div
              v-for="tab in tabs"
              :key="tab.id"
              class="lore-tab"
              :class="{ active: tab.id === activeId }"
              role="tab"
              :aria-selected="tab.id === activeId"
              tabindex="0"
              @click="activateTab(tab.id)"
              @keydown.enter.prevent="activateTab(tab.id)"
              @keydown.space.prevent="activateTab(tab.id)"
            >
              <span v-if="tab.hasUnsaved" class="lore-dot" title="有未保存的修改" />
              <span class="lore-tab-title">{{ tab.title }}</span>
              <button
                type="button"
                class="lore-tab-close"
                aria-label="关闭标签"
                @click.stop="closeTab(tab.id)"
              >
                ×
              </button>
            </div>
          </div>

          <div class="lore-editor-area">
            <EditorMount v-if="activeTab" :active-id="activeTab.id" />
            <div v-else class="lore-placeholder">
              <p>从左侧选择章节或文档，或者新建 / 导入内容开始写作。</p>
            </div>
          </div>

          <footer class="lore-statusbar">
            <div class="lore-status-left">
              <template v-if="activeTab">
                <span>{{ activeTab.title }}</span>
                <span class="lore-kind-badge">{{
                  activeTab.kind === "chapter" ? "章节" : "文档"
                }}</span>
                <span v-if="activeTab.needsNormalization" class="lore-status-badge">
                  <template v-if="activeTab.lossy">有损解码 · </template>
                  {{ activeTab.encoding }} / {{ newlineLabel(activeTab.newline) }} · 首次保存将转为
                  UTF-8 / LF
                </span>
              </template>
              <span v-else>就绪</span>
            </div>
            <div class="lore-status-right">
              <template v-if="activeTab">
                <span class="lore-status-words">{{ activeTab.wordCount }} 字</span>
                <span
                  class="lore-status-save"
                  :class="activeTab.saveState"
                  :title="activeTab.saveError ?? undefined"
                >
                  {{ saveStateLabel(activeTab) }}
                </span>
                <span
                  v-if="activeTab.saveState === 'error' && activeTab.saveError"
                  class="lore-status-save-error"
                  :title="activeTab.saveError"
                >
                  {{ activeTab.saveError }}
                </span>
                <span v-if="activeTab.saveState === 'error'" class="lore-status-actions">
                  <template v-if="activeTab.conflict">
                    <button
                      type="button"
                      class="lore-link-button"
                      @click="overwriteTab(activeTab.id)"
                    >
                      覆盖磁盘
                    </button>
                    <button type="button" class="lore-link-button" @click="reloadTab(activeTab.id)">
                      加载磁盘版本
                    </button>
                  </template>
                  <button
                    v-else
                    type="button"
                    class="lore-link-button"
                    @click="retryTab(activeTab.id)"
                  >
                    重试
                  </button>
                </span>
              </template>
              <SlotKeyed name="statusbar.items" :slot-props="documentSlotProps" />
            </div>
          </footer>
        </main>

        <aside v-if="panelEntries.length > 0" class="lore-rightbar" aria-label="辅助面板">
          <section
            v-if="activePanelEntry"
            class="lore-right-panel"
            :aria-label="panelTitle(activePanelEntry)"
          >
            <SlotKeyed
              name="app.panels"
              :entry-key="activePanelEntry.id"
              :slot-props="documentSlotProps"
            />
          </section>
          <nav class="lore-right-toolbar">
            <button
              v-for="entry in panelEntries"
              :key="entry.id"
              type="button"
              class="lore-right-tab"
              :class="{ active: activePanel === entry.id }"
              :aria-pressed="activePanel === entry.id"
              :title="panelTitle(entry)"
              @click="togglePanel(entry.id)"
            >
              <span class="lore-right-tab-icon" aria-hidden="true">{{ panelIcon(entry) }}</span>
              <span class="lore-right-tab-label">{{ panelTitle(entry) }}</span>
            </button>
          </nav>
        </aside>
      </div>
    </template>

    <ActionListDialog
      v-if="actionTarget"
      :title="`操作：${actionTarget.title}`"
      :actions="actionItems"
      @select="chooseAction"
      @cancel="actionTarget = null"
    />
    <PromptDialog
      v-if="prompt"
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
      :report="importReport"
      :title="importReport.usedFallback ? '导入完成（已使用兜底分章）' : '导入完成'"
      @close="clearImportReport"
    />

    <div v-if="discardPrompt" class="lore-modal-backdrop">
      <div class="lore-modal" role="dialog" aria-modal="true" aria-labelledby="lore-discard-title">
        <h2 id="lore-discard-title">放弃未保存的修改？</h2>
        <p>“{{ discardPrompt.title }}”保存失败：{{ discardPrompt.message }}</p>
        <p class="lore-modal-note">关闭标签会放弃尚未写入磁盘的修改。</p>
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
