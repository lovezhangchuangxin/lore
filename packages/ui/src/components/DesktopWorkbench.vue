<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { useSlotSnapshot } from "@loreapp/ui-renderer-vue";
import { PanelMetaSchema, localizeText, type PanelMeta, type SlotEntry } from "@loreapp/mod-api";

import EditorMount from "./EditorMount.vue";
import { getWorkbenchRuntime } from "../runtime";
import { useWorkbench } from "../workbench/useWorkbench";

const {
  errorMessage,
  vaultPath,
  loading,
  tree,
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
} = useWorkbench();

const runtime = getWorkbenchRuntime();
const { SlotKeyed, SlotList } = runtime.slots;
const panelEntries = useSlotSnapshot(runtime.kernel.slots.getRegistry(), "app.panels");
const activePanel = ref<string | null>(null);
let disposeCloseRequest: (() => void) | null = null;
let disposeQuitRequest: (() => void) | null = null;

onMounted(() => {
  // Both close and Quit go through the shared exit gate: edits are flushed
  // first, and the window/app stays open when a save needs attention.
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
// Slots only learn which document is on screen; Mods read document data from
// `ctx.documents` (ADR-0012).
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
        <SlotList name="shell.topbar.actions" :slot-props="{ shell: 'desktop' }" />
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
            <EditorMount v-if="activeTab" :active-id="activeTab.id" />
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
                  :title="activeTab.saveError"
                >
                  {{ activeTab.saveError }}
                </span>
                <span v-if="activeTab.saveState === 'error'" class="lore-status-actions">
                  <template v-if="activeTab.conflict">
                    <button
                      type="button"
                      class="lore-link-button"
                      title="用当前内容替换磁盘上的文件"
                      @click="overwriteTab(activeTab.id)"
                    >
                      覆盖磁盘
                    </button>
                    <button
                      type="button"
                      class="lore-link-button"
                      title="放弃本地修改，重新读取磁盘上的文件"
                      @click="reloadTab(activeTab.id)"
                    >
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
