<script setup lang="ts">
import type { SafActions } from "@loreapp/host";
import { computed } from "vue";

import type { BookSummary, DirectorySummary, DocumentSummary, VaultTree } from "@loreapp/host";

import { getWorkbenchRuntime } from "../../runtime";
import {
  hasActions,
  directoryTarget,
  documentTarget,
  type EntryTarget,
} from "../../workbench/actions";
import { bookChapterCount } from "../../workbench/tree";
import MobileEntryRow from "./MobileEntryRow.vue";
import MobileTopbar from "./MobileTopbar.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = defineProps<{
  allowed?: SafActions;
  tree: VaultTree | null;
  vaultPath: string | null;
  busy: boolean;
  loading: boolean;
  hasPanels: boolean;
  hasLocalRecovery?: boolean;
}>();

const emit = defineEmits<{
  openRootMenu: [];
  chooseVault: [];
  openLocalRecovery: [];
  togglePanel: [];
  newBook: [];
  importBook: [];
  newDocument: [];
  importDocument: [];
  openBook: [book: BookSummary];
  openFolder: [folder: DirectorySummary];
  openDocument: [document: DocumentSummary];
  action: [target: EntryTarget];
}>();

const runtime = getWorkbenchRuntime();
const { SlotList } = runtime.slots;
const librarySlotProps = computed(() => ({ vaultPath: props.vaultPath ?? "" }));

function folderAction(folder: DirectorySummary): void {
  emit("action", directoryTarget(folder));
}

function documentAction(document: DocumentSummary): void {
  emit("action", documentTarget(document));
}
</script>

<template>
  <MobileTopbar brand>
    <SlotList name="shell.topbar.actions" :slot-props="{ shell: 'mobile' }" />
    <UiIconButton
      :label="hasLocalRecovery ? '本机恢复中心' : '书库恢复'"
      @click="emit('openLocalRecovery')"
    >
      <UiIcon name="rotate-ccw" :size="19" />
    </UiIconButton>
    <UiIconButton
      v-if="hasActions(allowed, '')"
      :label="allowed ? '新建' : '新建或导入'"
      :title="allowed ? '新建' : '新建或导入'"
      :disabled="busy || loading"
      @click="emit('openRootMenu')"
    >
      <UiIcon name="plus" :size="20" />
    </UiIconButton>
    <UiIconButton
      label="切换书库"
      title="切换书库"
      :disabled="loading || busy"
      @click="emit('chooseVault')"
    >
      <UiIcon name="folder-open" :size="19" />
    </UiIconButton>
    <UiIconButton v-if="hasPanels" label="辅助面板" title="辅助面板" @click="emit('togglePanel')">
      <UiIcon name="panel-right" :size="19" />
    </UiIconButton>
  </MobileTopbar>

  <main class="lore-mobile-page">
    <details v-if="tree?.notices.length" class="lore-scan-notices" open>
      <summary>书库有 {{ tree.notices.length }} 项需要核对</summary>
      <ul>
        <li v-for="(notice, index) in tree.notices" :key="index">
          <strong>{{ notice.relPath }}</strong> {{ notice.message }}
        </li>
      </ul>
    </details>
    <button
      v-if="hasLocalRecovery && tree?.safPending"
      class="lore-link-button"
      type="button"
      @click="emit('openLocalRecovery')"
    >
      有文件操作待核对，前往本机恢复中心
    </button>
    <section class="lore-mobile-section">
      <div class="lore-mobile-section-head">
        <h2>书籍</h2>
        <button v-if="!allowed" type="button" class="lore-link-button" @click="emit('newBook')">
          新建书
        </button>
      </div>
      <div v-if="!tree || tree.books.length === 0" class="lore-mobile-empty">
        书库里还没有书。
        <button v-if="!allowed" type="button" class="lore-link-button" @click="emit('newBook')">
          新建书
        </button>
        <template v-if="!allowed"
          >或
          <button type="button" class="lore-link-button" @click="emit('importBook')">
            导入 TXT</button
          >。</template
        >
      </div>
      <div v-else class="lore-mobile-bookshelf">
        <button
          v-for="book in tree.books"
          :key="book.relPath"
          type="button"
          class="lore-mobile-book-card"
          @click="emit('openBook', book)"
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
        <button
          v-if="!allowed || allowed['']?.includes('new-document')"
          type="button"
          class="lore-link-button"
          @click="emit('newDocument')"
        >
          新建文档
        </button>
      </div>
      <div
        v-if="!tree || (tree.directories.length === 0 && tree.documents.length === 0)"
        class="lore-mobile-empty"
      >
        还没有普通目录或文档。
        <button
          v-if="!allowed || allowed['']?.includes('new-document')"
          type="button"
          class="lore-link-button"
          @click="emit('newDocument')"
        >
          新建文档
        </button>
        <template v-if="!allowed"
          >或
          <button type="button" class="lore-link-button" @click="emit('importDocument')">
            导入文档</button
          >。</template
        >
      </div>
      <ul v-else class="lore-mobile-doc-list">
        <MobileEntryRow
          v-for="folder in tree.directories"
          :key="folder.relPath"
          :label="folder.name"
          icon="folder"
          :action-label="hasActions(allowed, folder.relPath) ? '更多操作' : ''"
          :action-title="`更多操作：${folder.name}`"
          @select="emit('openFolder', folder)"
          @action="folderAction(folder)"
        />
        <MobileEntryRow
          v-for="document in tree.documents"
          :key="document.relPath"
          :label="document.title"
          icon="file-text"
          :action-label="hasActions(allowed, document.relPath) ? '更多操作' : ''"
          :action-title="`更多操作：${document.title}`"
          @select="emit('openDocument', document)"
          @action="documentAction(document)"
        />
      </ul>
    </section>
    <SlotList name="library.page.sections" :slot-props="librarySlotProps" />
  </main>
</template>

<style scoped>
.lore-scan-notices {
  color: var(--lore-on-secondary-container);
  background: var(--lore-secondary-container);
  border-radius: var(--lore-radius-md);
  padding: 12px;
  margin: 8px 0;
  overflow-wrap: anywhere;
}
.lore-scan-notices ul {
  padding-inline-start: 1.25em;
  max-height: 26dvh;
  overflow: auto;
}
.lore-scan-notices li {
  margin-block-start: 8px;
}
</style>
