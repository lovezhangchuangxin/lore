<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import type { ChapterSummary, DocumentSummary, VaultTree } from "@loreapp/host";

import { isImeComposing } from "../../ime";
import { getWorkbenchRuntime } from "../../runtime";
import { bookTarget, volumeTarget, type EntryTarget } from "../../workbench/actions";
import { bookChapterCount, manuscriptPath } from "../../workbench/tree";
import FileEntries from "./FileEntries.vue";
import LeafEntries from "./LeafEntries.vue";
import TreeBranch from "./TreeBranch.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiMenu from "../ui/UiMenu.vue";
import type { MenuItem } from "../ui/menu";
import EntryMenu from "./EntryMenu.vue";

const props = defineProps<{
  tree: VaultTree | null;
  vaultPath: string;
}>();

const emit = defineEmits<{
  create: [kind: "new-book" | "new-document" | "new-directory"];
  import: [kind: "import-book" | "import-document"];
  switchVault: [];
  collapse: [];
  selectChapter: [chapter: ChapterSummary];
  openDocument: [document: DocumentSummary];
  action: [target: EntryTarget, actionId: string];
}>();

const createItems: readonly MenuItem[] = [
  { id: "new-book", label: "新建书", icon: "book-plus" },
  { id: "new-document", label: "新建文档", icon: "file-plus" },
  { id: "new-directory", label: "新建目录", icon: "folder-plus" },
];

const importItems: readonly MenuItem[] = [
  { id: "import-book", label: "导入 TXT 为书", icon: "download" },
  { id: "import-document", label: "导入文档", icon: "download" },
];

const manuscriptItems: readonly MenuItem[] = [
  { id: "new-chapter", label: "新建章节", icon: "file-plus" },
  { id: "new-volume", label: "新建卷", icon: "folder-plus" },
];

const listing = ref<HTMLUListElement | null>(null);
const { activeId, busy, entryActionsDisabled, lastCreatedPath, pathChange, revealAncestors } =
  getWorkbenchRuntime().workbench;

function reveal(path: string) {
  revealAncestors(path);
  void nextTick(() => {
    const row = listing.value?.querySelector<HTMLElement>(
      `.lore-tree-main[data-path="${CSS.escape(path)}"]`,
    );
    row?.scrollIntoView({ block: "nearest" });
  });
}

// Follow explicit tab changes, never undo a manual collapse on a background rescan.
watch(
  activeId,
  (path) => {
    if (path && !busy.value) reveal(path);
  },
  { immediate: true },
);
// A mutation publishes its receipt before refreshing the tree. Consume it once after refresh.
let pendingPath: string | null = null;
watch([lastCreatedPath, pathChange], ([created, change]) => {
  pendingPath = created ?? change?.to ?? null;
});
watch(busy, (writing) => {
  if (!writing && pendingPath) {
    reveal(pendingPath);
    pendingPath = null;
  }
});

function onTreeKey(event: KeyboardEvent): void {
  const row = event.target;
  if (!(row instanceof HTMLButtonElement) || !row.matches(".lore-tree-main")) return;
  if (
    event.defaultPrevented ||
    isImeComposing(event) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  const branch = row.closest("li");
  const expanded = row.getAttribute("aria-expanded");
  if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
    const right = event.key === "ArrowRight";
    if ((right && expanded === "false") || (!right && expanded === "true")) row.click();
    else if (right) branch?.querySelector<HTMLElement>(":scope > ul .lore-tree-main")?.focus();
    else
      branch?.parentElement?.closest("li")?.querySelector<HTMLElement>(".lore-tree-main")?.focus();
  } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
    const rows = Array.from(
      listing.value?.querySelectorAll<HTMLButtonElement>(".lore-tree-main") ?? [],
    );
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? rows.length - 1
          : rows.indexOf(row) + (event.key === "ArrowDown" ? 1 : -1);
    rows[next]?.focus();
  } else return;
  event.preventDefault();
}

const vaultName = computed(() => {
  const parts = props.vaultPath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? props.vaultPath;
});

function emitAction(target: EntryTarget, actionId: string): void {
  emit("action", target, actionId);
}
</script>

<template>
  <aside class="lore-sidebar" aria-label="书库">
    <header class="lore-sidebar-header">
      <h2>书库</h2>
      <div class="lore-sidebar-toolbar">
        <UiMenu
          label="新建"
          title="新建"
          icon="plus"
          :items="createItems"
          :disabled="entryActionsDisabled"
          @select="emit('create', $event as 'new-book' | 'new-document' | 'new-directory')"
        />
        <UiMenu
          label="导入"
          title="导入"
          icon="download"
          :items="importItems"
          :disabled="entryActionsDisabled"
          @select="emit('import', $event as 'import-book' | 'import-document')"
        />
        <button
          type="button"
          class="ui-icon-button"
          aria-label="收起侧栏"
          title="收起侧栏"
          @click="emit('collapse')"
        >
          <UiIcon name="panel-left-close" :size="19" />
        </button>
      </div>
    </header>

    <div class="lore-sidebar-scroll">
      <div
        v-if="
          tree &&
          tree.books.length === 0 &&
          tree.directories.length === 0 &&
          tree.documents.length === 0
        "
        class="lore-sidebar-empty"
      >
        书库还是空的。
      </div>

      <ul
        v-else-if="tree"
        ref="listing"
        class="lore-tree-list"
        aria-label="书库文件"
        @keydown="onTreeKey"
      >
        <TreeBranch
          v-for="book in tree.books"
          :key="book.relPath"
          class="lore-book"
          kind="book"
          :path="book.relPath"
          :label="book.name"
          :count="bookChapterCount(book)"
          :depth="0"
        >
          <template #actions>
            <EntryMenu :target="bookTarget(book)" @action="emitAction" />
          </template>
          <TreeBranch kind="manuscript" :path="manuscriptPath(book)" label="正文" :depth="1">
            <template #actions>
              <UiMenu
                label="正文操作"
                :title="'正文操作：' + book.name"
                icon="more-horizontal"
                size="sm"
                :items="manuscriptItems"
                :disabled="entryActionsDisabled"
                @select="emitAction(bookTarget(book), $event)"
              />
            </template>
            <li v-if="!book.chapters.length && !book.volumes.length" class="lore-tree-row">
              <button
                class="lore-tree-main lore-chapter-create"
                type="button"
                :disabled="entryActionsDisabled"
                @click="emitAction(bookTarget(book), 'new-chapter')"
              >
                新建第一章
              </button>
            </li>
            <LeafEntries
              kind="chapter"
              :entries="book.chapters"
              @open="emit('selectChapter', $event)"
              @action="emitAction"
            />
            <TreeBranch
              v-for="volume in book.volumes"
              :key="volume.relPath"
              class="lore-volume"
              kind="volume"
              :path="volume.relPath"
              :label="volume.name"
              :depth="2"
            >
              <template #actions>
                <EntryMenu
                  :target="volumeTarget(book, volume.name, volume.relPath)"
                  @action="emitAction"
                />
              </template>
              <LeafEntries
                kind="chapter"
                :entries="volume.chapters"
                @open="emit('selectChapter', $event)"
                @action="emitAction"
              />
            </TreeBranch>
          </TreeBranch>
          <FileEntries
            :entries="book"
            :depth="1"
            @open="emit('openDocument', $event)"
            @action="emitAction"
          />
        </TreeBranch>
        <FileEntries
          :entries="tree"
          :depth="0"
          @open="emit('openDocument', $event)"
          @action="emitAction"
        />
      </ul>

      <ul v-if="tree && tree.notices.length > 0" class="lore-scan-notices" aria-label="扫描提示">
        <li v-for="notice in tree.notices" :key="`${notice.code}:${notice.relPath}`">
          {{ notice.message }}
        </li>
      </ul>
    </div>

    <footer class="lore-sidebar-footer">
      <div class="lore-vault" :title="vaultPath">
        <UiIcon name="library" :size="15" />
        <span class="lore-vault-name">{{ vaultName }}</span>
      </div>
      <button
        type="button"
        class="ui-icon-button ui-icon-button--sm"
        aria-label="切换书库"
        title="切换书库"
        :disabled="entryActionsDisabled"
        @click="emit('switchVault')"
      >
        <UiIcon name="folder-open" :size="16" />
      </button>
    </footer>
  </aside>
</template>
