<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { HostError, createHostBridge } from "@loreapp/host";
import type { BookSummary, ChapterSummary, VaultTree } from "@loreapp/host";

import ChapterEditor from "./ChapterEditor.vue";

const AUTOSAVE_DELAY_MS = 2000;
const STATUS_SYNC_DELAY_MS = 150;
const VAULT_STORAGE_KEY = "lore.vaultPath";

type SaveState = "saved" | "dirty" | "saving" | "error";

interface TabState {
  id: string;
  title: string;
  volume: string | null;
  saveState: SaveState;
  hasUnsaved: boolean;
  wordCount: number;
  /** Set when the file on disk is not UTF-8 / LF, or was decoded lossily. */
  needsNormalization: boolean;
  lossy: boolean;
  encoding: string;
  newline: string;
  bom: boolean;
  saveError: string | null;
}

interface LiveDoc {
  content: string;
  savedContent: string;
  mtimeMs: number;
  normalizationAccepted: boolean;
  statusTimer: number | null;
  saveTimer: number | null;
  saving: Promise<void> | null;
}

interface NormalizePrompt {
  tabId: string;
  encoding: string;
  newline: string;
  bom: boolean;
  lossy: boolean;
}

interface DiscardPrompt {
  tabId: string;
  title: string;
  message: string;
}

const bridge = createHostBridge();

const vaultPath = ref<string | null>(null);
const tree = ref<VaultTree | null>(null);
const tabs = ref<TabState[]>([]);
const activeId = ref<string | null>(null);
const loading = ref(false);
const errorMessage = ref<string | null>(null);
const normalizePrompt = ref<NormalizePrompt | null>(null);
const discardPrompt = ref<DiscardPrompt | null>(null);
// Books with many chapters start collapsed so they do not push the rest of
// the vault out of view (and do not mount thousands of rows up front).
const expandedBooks = ref<Record<string, boolean>>({});

// Live text, timers and in-flight saves stay outside Vue reactivity.
const live = new Map<string, LiveDoc>();
let pendingCloseId: string | null = null;
const pendingOpens = new Map<string, number>();
let openRequestSeq = 0;
let workspaceGeneration = 0;

const activeTab = computed<TabState | null>(() => {
  if (activeId.value === null) {
    return null;
  }
  return tabs.value.find((tab) => tab.id === activeId.value) ?? null;
});

function findTab(id: string): TabState | undefined {
  return tabs.value.find((tab) => tab.id === id);
}

function countWords(text: string): number {
  // 口径暂按非空白字符计数；Rust 侧统一字数口径后替换（data-model §3）。
  return text.replace(/\s/g, "").length;
}

function errorText(error: unknown): string {
  if (error instanceof HostError) {
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

async function loadVault(path: string): Promise<void> {
  loading.value = true;
  errorMessage.value = null;
  try {
    const result = await bridge.scanVault(path);
    resetWorkspace();
    vaultPath.value = path;
    tree.value = result;
    const expanded: Record<string, boolean> = {};
    for (const book of result.books) {
      expanded[book.relPath] = bookChapterCount(book) <= 100;
    }
    expandedBooks.value = expanded;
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

async function flushBeforeVaultSwitch(): Promise<boolean> {
  for (const id of live.keys()) {
    const doc = live.get(id);
    const tab = findTab(id);
    if (!doc || !tab || doc.content === doc.savedContent) {
      continue;
    }
    if (tab.saveState === "error") {
      errorMessage.value = "当前书库有保存失败的标签，已取消切换书库。请先处理该标签。";
      return false;
    }
    await flushTab(id);
    const current = live.get(id);
    if (
      normalizePrompt.value !== null ||
      (current !== undefined && current.content !== current.savedContent)
    ) {
      if (normalizePrompt.value === null) {
        errorMessage.value = "有未保存的修改未能写入磁盘，已取消切换书库。";
      }
      return false;
    }
  }
  return true;
}

async function chooseVault(): Promise<void> {
  errorMessage.value = null;
  loading.value = true;
  try {
    const selected = await bridge.pickVaultFolder();
    if (selected !== null && (await flushBeforeVaultSwitch())) {
      await loadVault(selected);
    }
  } catch (error) {
    errorMessage.value = `选择书库失败：${errorText(error)}`;
  } finally {
    loading.value = false;
  }
}

function resetWorkspace(): void {
  for (const doc of live.values()) {
    clearDocTimers(doc);
  }
  live.clear();
  tabs.value = [];
  activeId.value = null;
  normalizePrompt.value = null;
  discardPrompt.value = null;
  pendingCloseId = null;
  pendingOpens.clear();
  workspaceGeneration += 1;
  expandedBooks.value = {};
}

function clearDocTimers(doc: LiveDoc): void {
  if (doc.statusTimer !== null) {
    window.clearTimeout(doc.statusTimer);
    doc.statusTimer = null;
  }
  if (doc.saveTimer !== null) {
    window.clearTimeout(doc.saveTimer);
    doc.saveTimer = null;
  }
}

function docFor(id: string): string {
  return live.get(id)?.content ?? "";
}

function chapterSubtitle(chapter: ChapterSummary): string {
  return chapter.fileName;
}

async function selectChapter(chapter: ChapterSummary): Promise<void> {
  if (vaultPath.value === null) {
    return;
  }
  if (findTab(chapter.relPath) && live.has(chapter.relPath)) {
    activateTab(chapter.relPath);
    return;
  }
  if (pendingOpens.has(chapter.relPath)) {
    return;
  }
  if (activeId.value !== null) {
    void flushTab(activeId.value);
  }
  errorMessage.value = null;
  const generation = workspaceGeneration;
  const token = ++openRequestSeq;
  pendingOpens.set(chapter.relPath, token);
  try {
    const opened = await bridge.openChapter(vaultPath.value, chapter.relPath);
    if (generation !== workspaceGeneration) {
      return;
    }
    if (findTab(opened.meta.relPath) && live.has(opened.meta.relPath)) {
      activeId.value = opened.meta.relPath;
      return;
    }
    const needsNormalization =
      opened.meta.encoding !== "UTF-8" ||
      opened.meta.newline !== "lf" ||
      opened.meta.bom ||
      opened.meta.lossy;
    live.set(opened.meta.relPath, {
      content: opened.content,
      savedContent: opened.content,
      mtimeMs: opened.meta.mtimeMs,
      normalizationAccepted: false,
      statusTimer: null,
      saveTimer: null,
      saving: null,
    });
    tabs.value.push({
      id: opened.meta.relPath,
      title: chapter.title,
      volume: null,
      saveState: "saved",
      hasUnsaved: false,
      wordCount: countWords(opened.content),
      needsNormalization,
      lossy: opened.meta.lossy,
      encoding: opened.meta.encoding,
      newline: opened.meta.newline,
      bom: opened.meta.bom,
      saveError: null,
    });
    activeId.value = opened.meta.relPath;
  } catch (error) {
    if (generation === workspaceGeneration) {
      errorMessage.value = `打开章节失败：${errorText(error)}`;
    }
  } finally {
    if (pendingOpens.get(chapter.relPath) === token) {
      pendingOpens.delete(chapter.relPath);
    }
  }
}

function activateTab(id: string): void {
  if (activeId.value === id) {
    return;
  }
  if (activeId.value !== null) {
    void flushTab(activeId.value);
  }
  activeId.value = id;
}

function onActiveEditorChange(content: string): void {
  const id = activeId.value;
  if (id === null) {
    return;
  }
  const doc = live.get(id);
  const tab = findTab(id);
  if (!doc || !tab) {
    return;
  }
  doc.content = content;

  if (doc.statusTimer === null) {
    doc.statusTimer = window.setTimeout(() => {
      doc.statusTimer = null;
      const currentDoc = live.get(id);
      const currentTab = findTab(id);
      if (!currentDoc || !currentTab) {
        return;
      }
      currentTab.wordCount = countWords(currentDoc.content);
      const dirty = currentDoc.content !== currentDoc.savedContent;
      currentTab.hasUnsaved = dirty;
      if (!dirty && currentTab.saveState === "dirty") {
        currentTab.saveState = "saved";
      } else if (dirty && currentTab.saveState === "saved") {
        currentTab.saveState = "dirty";
      }
    }, STATUS_SYNC_DELAY_MS);
  }

  if (doc.saveTimer !== null) {
    window.clearTimeout(doc.saveTimer);
    doc.saveTimer = null;
  }
  // Error tabs need an explicit close / retry decision; do not hammer the
  // disk with a stale mtime on every keystroke.
  if (tab.saveState !== "error") {
    doc.saveTimer = window.setTimeout(() => {
      doc.saveTimer = null;
      void saveTab(id, false);
    }, AUTOSAVE_DELAY_MS);
  }
}

async function saveTab(id: string, force: boolean): Promise<void> {
  const doc = live.get(id);
  if (!doc) {
    return;
  }
  if (doc.saveTimer !== null) {
    window.clearTimeout(doc.saveTimer);
    doc.saveTimer = null;
  }
  if (doc.saving !== null) {
    await doc.saving;
    const again = live.get(id);
    if (again && again.content !== again.savedContent) {
      await saveTab(id, force);
    }
    return;
  }
  const tab = findTab(id);
  if (!tab || vaultPath.value === null) {
    return;
  }
  if (doc.content === doc.savedContent) {
    tab.hasUnsaved = false;
    tab.saveState = "saved";
    return;
  }
  if (tab.needsNormalization && !doc.normalizationAccepted && !force) {
    normalizePrompt.value = {
      tabId: id,
      encoding: tab.encoding,
      newline: tab.newline,
      bom: tab.bom,
      lossy: tab.lossy,
    };
    return;
  }

  const snapshot = doc.content;
  tab.saveState = "saving";
  tab.saveError = null;
  const task = (async () => {
    try {
      const result = await bridge.saveChapter({
        vaultPath: vaultPath.value as string,
        relPath: id,
        content: snapshot,
        expectedMtimeMs: doc.mtimeMs,
      });
      doc.mtimeMs = result.mtimeMs;
      doc.savedContent = snapshot;
      const currentTab = findTab(id);
      if (currentTab) {
        const stillDirty = doc.content !== snapshot;
        currentTab.hasUnsaved = stillDirty;
        currentTab.saveState = stillDirty ? "dirty" : "saved";
        if (currentTab.needsNormalization) {
          currentTab.needsNormalization = false;
          currentTab.lossy = false;
          currentTab.encoding = "UTF-8";
          currentTab.newline = "lf";
          currentTab.bom = false;
        }
        currentTab.saveError = null;
      }
      if (doc.content !== snapshot && live.has(id)) {
        void saveTab(id, false);
      }
    } catch (error) {
      const currentTab = findTab(id);
      const hostError =
        error instanceof HostError ? error : new HostError("unknown", String(error));
      if (currentTab) {
        currentTab.saveState = "error";
        currentTab.hasUnsaved = true;
        currentTab.saveError =
          hostError.code === "conflict"
            ? "文件已在外部修改。为保护你的内容，本次没有写入磁盘。"
            : hostError.message;
      }
    }
  })();
  doc.saving = task;
  try {
    await task;
  } finally {
    if (doc.saving === task) {
      doc.saving = null;
    }
  }
}

async function flushTab(id: string): Promise<void> {
  const doc = live.get(id);
  if (!doc) {
    return;
  }
  if (doc.saveTimer !== null) {
    window.clearTimeout(doc.saveTimer);
    doc.saveTimer = null;
  }
  const tab = findTab(id);
  if (tab?.saveState === "error") {
    return;
  }
  if (doc.content !== doc.savedContent) {
    await saveTab(id, false);
  }
}

async function closeTab(id: string): Promise<void> {
  const doc = live.get(id);
  const tab = findTab(id);
  if (!doc || !tab) {
    return;
  }
  if (doc.content !== doc.savedContent) {
    if (tab.needsNormalization && !doc.normalizationAccepted) {
      pendingCloseId = id;
      normalizePrompt.value = {
        tabId: id,
        encoding: tab.encoding,
        newline: tab.newline,
        bom: tab.bom,
        lossy: tab.lossy,
      };
      return;
    }
    if (tab.saveState === "error") {
      discardPrompt.value = {
        tabId: id,
        title: tab.title,
        message: tab.saveError ?? "保存失败",
      };
      return;
    }
    await saveTab(id, false);
    const after = findTab(id);
    if (!after) {
      return;
    }
    if (after.saveState === "error") {
      discardPrompt.value = {
        tabId: id,
        title: after.title,
        message: after.saveError ?? "保存失败",
      };
      return;
    }
  }
  removeTab(id);
}

function removeTab(id: string): void {
  const doc = live.get(id);
  if (doc) {
    clearDocTimers(doc);
  }
  const index = tabs.value.findIndex((tab) => tab.id === id);
  if (index === -1) {
    return;
  }
  const wasActive = activeId.value === id;
  tabs.value.splice(index, 1);
  live.delete(id);
  if (wasActive) {
    const next = tabs.value[index] ?? tabs.value[index - 1] ?? null;
    activeId.value = next ? next.id : null;
  }
}

async function confirmNormalize(): Promise<void> {
  const prompt = normalizePrompt.value;
  if (!prompt) {
    return;
  }
  normalizePrompt.value = null;
  const doc = live.get(prompt.tabId);
  if (!doc) {
    pendingCloseId = null;
    return;
  }
  doc.normalizationAccepted = true;
  await saveTab(prompt.tabId, true);
  const tab = findTab(prompt.tabId);
  if (pendingCloseId === prompt.tabId) {
    pendingCloseId = null;
    if (tab && tab.saveState !== "error") {
      removeTab(prompt.tabId);
    }
  }
}

function cancelNormalize(): void {
  normalizePrompt.value = null;
  pendingCloseId = null;
}

function cancelDiscardClose(): void {
  discardPrompt.value = null;
}

function confirmDiscardClose(): void {
  const prompt = discardPrompt.value;
  if (!prompt) {
    return;
  }
  discardPrompt.value = null;
  removeTab(prompt.tabId);
}

function saveStateLabel(tab: TabState): string {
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

function newlineLabel(newline: string): string {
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

function isBookExpanded(book: BookSummary): boolean {
  return expandedBooks.value[book.relPath] ?? true;
}

function toggleBook(book: BookSummary): void {
  expandedBooks.value = {
    ...expandedBooks.value,
    [book.relPath]: !isBookExpanded(book),
  };
}

onMounted(() => {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(VAULT_STORAGE_KEY);
  } catch {
    saved = null;
  }
  if (saved) {
    void loadVault(saved);
  }
});

onBeforeUnmount(() => {
  for (const doc of live.values()) {
    clearDocTimers(doc);
  }
});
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
        <button type="button" class="lore-primary-button" :disabled="loading" @click="chooseVault">
          {{ loading ? "正在打开…" : "选择书库文件夹" }}
        </button>
      </div>
    </div>

    <template v-else>
      <header class="lore-topbar">
        <div class="lore-brand">Lore</div>
        <div class="lore-topbar-path" :title="vaultPath">{{ vaultPath }}</div>
        <button type="button" class="lore-ghost-button" :disabled="loading" @click="chooseVault">
          切换书库
        </button>
      </header>

      <div class="lore-body">
        <aside class="lore-sidebar" aria-label="书库">
          <div v-if="!tree || tree.books.length === 0" class="lore-sidebar-empty">
            这个书库里还没有书。新建书目录并在其中创建
            <code>正文/第1章.md</code> 和 <code>.lore/book.json</code> 后重新打开。
          </div>
          <section v-for="book in tree?.books ?? []" :key="book.relPath" class="lore-book">
            <button
              type="button"
              class="lore-book-header"
              :aria-expanded="isBookExpanded(book)"
              @click="toggleBook(book)"
            >
              <span class="lore-book-chevron" :class="{ open: isBookExpanded(book) }">›</span>
              <span class="lore-book-name">{{ book.name }}</span>
              <span class="lore-book-count">{{ bookChapterCount(book) }} 章</span>
            </button>

            <template v-if="isBookExpanded(book)">
              <ul v-if="book.chapters.length > 0" class="lore-chapter-list">
                <li v-for="chapter in book.chapters" :key="chapter.relPath">
                  <button
                    type="button"
                    class="lore-chapter-item"
                    :class="{ active: activeId === chapter.relPath }"
                    :title="chapterSubtitle(chapter)"
                    @click="selectChapter(chapter)"
                  >
                    {{ chapter.title }}
                  </button>
                </li>
              </ul>

              <div v-for="volume in book.volumes" :key="volume.name" class="lore-volume">
                <h3 class="lore-volume-name">{{ volume.name }}</h3>
                <ul v-if="volume.chapters.length > 0" class="lore-chapter-list">
                  <li v-for="chapter in volume.chapters" :key="chapter.relPath">
                    <button
                      type="button"
                      class="lore-chapter-item"
                      :class="{ active: activeId === chapter.relPath }"
                      :title="chapterSubtitle(chapter)"
                      @click="selectChapter(chapter)"
                    >
                      {{ chapter.title }}
                    </button>
                  </li>
                </ul>
              </div>
            </template>
          </section>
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
            <ChapterEditor
              v-if="activeTab"
              :key="activeTab.id"
              :doc="docFor(activeTab.id)"
              @change="onActiveEditorChange"
            />
            <div v-else class="lore-placeholder">
              <p>从左侧选择一章开始写作。</p>
            </div>
          </div>

          <footer class="lore-statusbar">
            <div class="lore-status-left">
              <template v-if="activeTab">
                <span>{{ activeTab.title }}</span>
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
                >
                  {{ activeTab.saveError }}
                </span>
              </template>
            </div>
          </footer>
        </main>
      </div>
    </template>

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
        <div class="lore-modal-actions">
          <button type="button" class="lore-ghost-button" @click="cancelNormalize">取消</button>
          <button type="button" class="lore-primary-button" @click="confirmNormalize">
            转换并保存
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
