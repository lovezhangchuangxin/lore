<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { useSlotSnapshot } from "@loreapp/ui-renderer-vue";
import { PanelMetaSchema, localizeText, type PanelMeta, type SlotEntry } from "@loreapp/mod-api";

import type { BookSummary, ChapterSummary } from "@loreapp/host";

import EditorMount from "./EditorMount.vue";
import { getWorkbenchRuntime } from "../runtime";
import { useWorkbench } from "../workbench/useWorkbench";

const {
  errorMessage,
  vaultPath,
  loading,
  tree,
  chooseVault,
  onBackButtonPress,
  exitApp,
  activeId,
  selectChapter,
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
} = useWorkbench();

type MobileScreen =
  | { readonly name: "library" }
  | { readonly name: "book"; readonly bookRelPath: string }
  | { readonly name: "chapter" };

interface ReadBlock {
  readonly kind: "title" | "h2" | "h3" | "p";
  readonly text: string;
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

const screen = ref<MobileScreen>({ name: "library" });
const bookRelPath = ref<string | null>(null);
// Remember the last writing/reading choice across chapters (default: writing).
const readMode = ref(false);
const readRevision = ref(0);
const tocOpen = ref(false);
// The sheet has a table of contents and a list of open tabs; tabs are only
// closed from the latter, since switching chapters never closes one.
const tocSection = ref<"toc" | "open">("toc");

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
  // Make a quick second Back navigate while the IME hide animation runs.
  if (document.documentElement.dataset.imeVisible === "true") {
    document.documentElement.dataset.imeVisible = "false";
  }
}

function togglePanelSheet(): void {
  if (panelEntries.value.length === 0) {
    return;
  }
  if (!panelSheetOpen.value) {
    hideKeyboard();
  }
  if (activePanel.value === null) {
    activePanel.value = panelEntries.value[0]?.id ?? null;
  }
  panelSheetOpen.value = !panelSheetOpen.value;
  tocOpen.value = false;
}

function selectPanel(id: string): void {
  activePanel.value = id;
}

const selectedBook = computed<BookSummary | undefined>(() => {
  if (bookRelPath.value === null) {
    return undefined;
  }
  return tree.value?.books.find((book) => book.relPath === bookRelPath.value);
});

const flatChapters = computed<ChapterSummary[]>(() => {
  const book = selectedBook.value;
  if (!book) {
    return [];
  }
  return [...book.chapters, ...book.volumes.flatMap((volume) => volume.chapters)];
});

const readBlocks = computed<ReadBlock[]>(() => {
  // Depend on the throttled live-text revision so reading mode is not stale.
  void contentRevision.value;
  void readRevision.value;
  const id = activeTab.value?.id;
  const text = id ? docFor(id) : "";
  const blocks: ReadBlock[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length === 0) {
      continue;
    }
    if (line.startsWith("### ")) {
      blocks.push({ kind: "h3", text: line.slice(4) });
    } else if (line.startsWith("## ")) {
      blocks.push({ kind: "h2", text: line.slice(3) });
    } else if (line.startsWith("# ")) {
      blocks.push({ kind: "title", text: line.slice(2) });
    } else {
      blocks.push({ kind: "p", text: line });
    }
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
  screen.value = { name: "book", bookRelPath: book.relPath };
}

async function openChapter(chapter: ChapterSummary): Promise<void> {
  const book = tree.value?.books.find((item) => chapter.relPath.startsWith(`${item.relPath}/`));
  if (book) {
    bookRelPath.value = book.relPath;
  }
  await selectChapter(chapter);
  if (activeId.value === chapter.relPath) {
    tocOpen.value = false;
    screen.value = { name: "chapter" };
  }
}

async function continueBook(book: BookSummary): Promise<void> {
  const chapters = [...book.chapters, ...book.volumes.flatMap((volume) => volume.chapters)];
  const active = activeTab.value;
  const activeBelongs = active !== null && active.id.startsWith(`${book.relPath}/`);
  const target = activeBelongs
    ? chapters.find((chapter) => chapter.relPath === active?.id)
    : chapters[0];
  if (target) {
    await openChapter(target);
  }
}

function backToLibrary(): void {
  hideKeyboard();
  screen.value = { name: "library" };
  tocOpen.value = false;
}

function backToBook(): void {
  hideKeyboard();
  if (bookRelPath.value !== null) {
    screen.value = { name: "book", bookRelPath: bookRelPath.value };
  } else {
    screen.value = { name: "library" };
  }
  tocOpen.value = false;
}

function toggleReadMode(): void {
  readMode.value = !readMode.value;
  if (readMode.value) {
    hideKeyboard();
    // The kernel syncs status at most every 150 ms; re-read the live text now.
    readRevision.value += 1;
  } else {
    void nextTick(() => {
      editorRef.value?.focus();
    });
  }
}

function toggleToc(): void {
  if (!tocOpen.value) {
    hideKeyboard();
  }
  tocOpen.value = !tocOpen.value;
  if (tocOpen.value) {
    // Opening the sheet right after closing the last tab would show an empty list.
    if (tabs.value.length === 0) {
      tocSection.value = "toc";
    }
  }
}

function switchToTab(id: string): void {
  activateTab(id);
  tocOpen.value = false;
}

function closeOpenTab(id: string): void {
  closeTab(id);
  tocOpen.value = false;
}

let disposeBackButton: (() => void) | null = null;

/** Android back walks the page stack; a focused editor first gives up the keyboard. */
function handleBack(): void {
  if (normalizePrompt.value) {
    cancelNormalize();
    return;
  }
  if (discardPrompt.value) {
    cancelDiscardClose();
    return;
  }
  if (panelSheetOpen.value) {
    panelSheetOpen.value = false;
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
  if (screen.value.name === "book" && selectedBook.value !== undefined) {
    backToLibrary();
    return;
  }
  void exitApp().catch((error: unknown) => {
    console.warn("[lore:mobile] failed to exit on back", error);
  });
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
        (screen.name === 'chapter' && !activeTab)
      "
    >
      <header class="lore-mobile-topbar">
        <div class="lore-brand">Lore</div>
        <div class="lore-mobile-topbar-spacer" />
        <SlotList name="shell.topbar.actions" :slot-props="{ shell: 'mobile' }" />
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
          :disabled="loading"
          aria-label="切换书库"
          @click="chooseVault"
        >
          切换书库
        </button>
      </header>

      <main class="lore-mobile-page">
        <section class="lore-mobile-section">
          <h2>书籍</h2>
          <div v-if="!tree || tree.books.length === 0" class="lore-mobile-empty">
            书库里还没有书。新建书目录并在其中创建
            <code>正文/第1章.md</code> 和 <code>.lore/book.json</code> 后重新打开。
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
          <h2>文档</h2>
          <div class="lore-mobile-empty">
            普通目录和普通文档将在后续版本支持；当前书库只显示小说。
          </div>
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
          <h2>目录</h2>
          <ul v-if="selectedBook.chapters.length > 0" class="lore-mobile-chapter-list">
            <li v-for="chapter in selectedBook.chapters" :key="chapter.relPath">
              <button type="button" class="lore-mobile-chapter-item" @click="openChapter(chapter)">
                {{ chapter.title }}
              </button>
            </li>
          </ul>
          <div v-for="volume in selectedBook.volumes" :key="volume.name" class="lore-mobile-volume">
            <h3>{{ volume.name }}</h3>
            <ul v-if="volume.chapters.length > 0" class="lore-mobile-chapter-list">
              <li v-for="chapter in volume.chapters" :key="chapter.relPath">
                <button
                  type="button"
                  class="lore-mobile-chapter-item"
                  @click="openChapter(chapter)"
                >
                  {{ chapter.title }}
                </button>
              </li>
            </ul>
          </div>
        </section>
        <SlotList
          name="book.page.sections"
          :slot-props="{ bookRelPath: selectedBook.relPath, bookName: selectedBook.name }"
        />
      </main>
    </template>

    <template v-else-if="screen.name === 'chapter' && activeTab">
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
          <span class="lore-status-save" :class="activeTab.saveState">
            {{ saveStateLabel(activeTab) }}
          </span>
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
          这一章目前是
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
