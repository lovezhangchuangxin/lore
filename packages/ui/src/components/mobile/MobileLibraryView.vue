<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import type {
  BookSummary,
  DirectorySummary,
  DocumentSummary,
  SafActions,
  VaultTree,
} from "@loreapp/host";

import { isImeComposing } from "../../ime";
import { getWorkbenchRuntime } from "../../runtime";
import type { EntryTarget } from "../../workbench/actions";
import { bookChapterCount, pathBasename } from "../../workbench/tree";
import MobileFileList from "./MobileFileList.vue";
import MobileTopbar from "./MobileTopbar.vue";
import UiButton from "../ui/UiButton.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = defineProps<{
  allowed?: SafActions;
  tree: VaultTree | null;
  vaultPath: string;
  busy: boolean;
  loading: boolean;
  hasLocalRecovery: boolean;
}>();
const section = defineModel<"books" | "documents">("section", { required: true });
const emit = defineEmits<{
  openRootMenu: [menu: "create" | "more"];
  openLocalRecovery: [];
  newBook: [];
  importBook: [];
  newDocument: [];
  newDirectory: [];
  importDocument: [];
  openBook: [book: BookSummary];
  openFolder: [folder: DirectorySummary];
  openDocument: [document: DocumentSummary];
  action: [target: EntryTarget];
}>();

const { SlotList } = getWorkbenchRuntime().slots;
const librarySlotProps = computed(() => ({ vaultPath: props.vaultPath }));
const vaultName = computed(() => {
  // The Android private directory is named "vault". SAF IDs are opaque, not display paths.
  if (props.vaultPath.startsWith("content://")) return "书库";
  const name = pathBasename(props.vaultPath);
  return !name || name === "vault" ? "书库" : name;
});
const canCreateDocument = computed(
  () => !props.allowed || props.allowed[""]?.includes("new-document"),
);
const canCreateFolder = computed(
  () => !props.allowed || props.allowed[""]?.includes("new-directory"),
);
const hasFiles = computed(() => !!(props.tree?.directories.length || props.tree?.documents.length));
const showCreateMenu = computed(
  () =>
    (canCreateDocument.value || canCreateFolder.value) &&
    (section.value === "books" ? props.tree?.books.length : hasFiles.value),
);

const page = ref<HTMLElement | null>(null);
const tabs = [
  { id: "books", label: "书籍" },
  { id: "documents", label: "文档" },
] as const;
watch(section, () => page.value?.scrollTo(0, 0));

function onTabKey(event: KeyboardEvent): void {
  if (isImeComposing(event) || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === "Home") section.value = "books";
  else if (event.key === "End") section.value = "documents";
  else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    section.value = section.value === "books" ? "documents" : "books";
  } else return;
  event.preventDefault();
  void nextTick(() => document.getElementById(`lore-library-${section.value}-tab`)?.focus());
}
</script>

<template>
  <MobileTopbar class="lore-library-topbar" :title="vaultName">
    <UiIconButton
      v-if="showCreateMenu"
      class="lore-library-add"
      :label="allowed ? '新建' : '新建或导入'"
      aria-haspopup="dialog"
      :disabled="busy || loading"
      @click="emit('openRootMenu', 'create')"
    >
      <UiIcon name="plus" :size="24" />
    </UiIconButton>
    <UiIconButton label="书库更多操作" aria-haspopup="dialog" @click="emit('openRootMenu', 'more')">
      <UiIcon name="more-horizontal" :size="23" />
    </UiIconButton>
  </MobileTopbar>
  <div class="lore-library-tabs" role="tablist" aria-label="书库内容" @keydown="onTabKey">
    <button
      v-for="tab in tabs"
      :id="`lore-library-${tab.id}-tab`"
      :key="tab.id"
      type="button"
      role="tab"
      :aria-selected="section === tab.id"
      :aria-controls="`lore-library-${tab.id}`"
      :tabindex="section === tab.id ? 0 : -1"
      @click="section = tab.id"
    >
      {{ tab.label }}
    </button>
  </div>

  <main ref="page" class="lore-mobile-page lore-library-page">
    <details v-if="tree?.notices.length" class="lore-scan-notices" open>
      <summary>书库有 {{ tree.notices.length }} 项需要核对</summary>
      <ul>
        <li v-for="(notice, index) in tree.notices" :key="index">
          <strong v-if="!notice.message.includes(notice.relPath)">{{ notice.relPath }}</strong>
          {{ notice.message }}
        </li>
      </ul>
    </details>
    <button
      v-if="hasLocalRecovery && tree?.safPending"
      class="lore-link-button lore-library-pending"
      type="button"
      @click="emit('openLocalRecovery')"
    >
      有文件操作待核对，前往本机恢复中心
    </button>
    <section
      id="lore-library-books"
      role="tabpanel"
      aria-labelledby="lore-library-books-tab"
      :hidden="section !== 'books'"
    >
      <ul
        v-if="section === 'books' && tree?.books.length"
        class="lore-mobile-bookshelf"
        aria-label="书籍"
      >
        <li v-for="book in tree.books" :key="book.relPath">
          <button type="button" class="lore-mobile-book-row" @click="emit('openBook', book)">
            <span class="lore-mobile-book-name">{{ book.name }}</span>
            <span class="lore-mobile-book-count">{{ bookChapterCount(book) }} 章</span>
          </button>
        </li>
      </ul>
      <div v-else-if="section === 'books'" class="lore-library-empty">
        <p>暂无书籍</p>
        <div v-if="!allowed" class="lore-library-empty-actions">
          <UiButton variant="primary" :disabled="busy || loading" @click="emit('newBook')"
            >新建书</UiButton
          >
          <UiButton variant="ghost" :disabled="busy || loading" @click="emit('importBook')"
            >导入 TXT</UiButton
          >
        </div>
      </div>
    </section>
    <section
      id="lore-library-documents"
      role="tabpanel"
      aria-labelledby="lore-library-documents-tab"
      :hidden="section !== 'documents'"
    >
      <MobileFileList
        v-if="section === 'documents' && tree && hasFiles"
        :entries="tree"
        :allowed="allowed"
        @open-folder="emit('openFolder', $event)"
        @open-document="emit('openDocument', $event)"
        @action="emit('action', $event)"
      />
      <div v-else-if="section === 'documents'" class="lore-library-empty">
        <p>暂无文档</p>
        <div v-if="canCreateDocument || canCreateFolder" class="lore-library-empty-actions">
          <UiButton
            v-if="canCreateDocument"
            variant="primary"
            :disabled="busy || loading"
            @click="emit('newDocument')"
            >新建文档</UiButton
          >
          <UiButton
            v-if="!allowed"
            variant="ghost"
            :disabled="busy || loading"
            @click="emit('importDocument')"
            >导入文档</UiButton
          >
          <UiButton
            v-if="canCreateFolder"
            :variant="canCreateDocument ? 'secondary' : 'primary'"
            :disabled="busy || loading"
            @click="emit('newDirectory')"
            >新建目录</UiButton
          >
        </div>
      </div>
    </section>
    <SlotList name="library.page.sections" :slot-props="librarySlotProps" />
  </main>
</template>

<style scoped>
.lore-scan-notices {
  margin: 0 0 8px;
  padding: 0;
  border-bottom: 1px solid var(--lore-border);
  border-radius: 0;
  background: transparent;
  color: var(--lore-on-surface-variant);
  font-size: var(--lore-font-size-lg);
  overflow-wrap: anywhere;
}
.lore-scan-notices summary {
  min-height: var(--lore-library-target);
  padding: 12px 0;
  color: color-mix(in srgb, var(--lore-warning) 82%, var(--lore-on-surface));
  font-weight: 600;
  cursor: pointer;
}
.lore-scan-notices ul {
  margin: 0;
  padding: 0 0 12px 1.25em;
  max-height: 24dvh;
  overflow: auto;
  line-height: 1.6;
}
.lore-scan-notices li + li {
  margin-block-start: 8px;
}
</style>
