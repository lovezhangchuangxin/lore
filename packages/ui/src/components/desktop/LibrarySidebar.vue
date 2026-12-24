<script setup lang="ts">
import { computed } from "vue";

import type {
  BookSummary,
  ChapterSummary,
  DocumentSummary,
  VaultTree,
  VolumeSummary,
} from "@loreapp/host";

import DirectoryBranch from "./DirectoryBranch.vue";
import {
  bookTarget,
  chapterTarget,
  documentTarget,
  volumeTarget,
  type EntryTarget,
} from "../../workbench/actions";
import UiIcon from "../ui/UiIcon.vue";
import UiMenu from "../ui/UiMenu.vue";
import type { MenuItem } from "../ui/menu";
import EntryMenu from "./EntryMenu.vue";

const props = defineProps<{
  tree: VaultTree | null;
  vaultPath: string;
  activeId: string | null;
  busy: boolean;
  isBookExpanded: (book: BookSummary) => boolean;
  isVolumeExpanded: (book: BookSummary, volume: VolumeSummary) => boolean;
  bookChapterCount: (book: BookSummary) => number;
  chapterSubtitle: (chapter: ChapterSummary) => string;
}>();

const emit = defineEmits<{
  create: [kind: "new-book" | "new-document" | "new-directory"];
  import: [kind: "import-book" | "import-document"];
  switchVault: [];
  collapse: [];
  toggleBook: [book: BookSummary];
  toggleVolume: [book: BookSummary, volume: VolumeSummary];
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
          :disabled="busy"
          @select="emit('create', $event as 'new-book' | 'new-document' | 'new-directory')"
        />
        <UiMenu
          label="导入"
          title="导入"
          icon="download"
          :items="importItems"
          :disabled="busy"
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
        书库还是空的。可以新建一本书或文档，也可以导入 TXT、Markdown。
      </div>

      <section v-for="book in tree?.books ?? []" :key="book.relPath" class="lore-book">
        <div class="lore-tree-row lore-book-row">
          <button
            type="button"
            class="lore-book-header lore-tree-main"
            :aria-expanded="isBookExpanded(book)"
            @click="emit('toggleBook', book)"
          >
            <span class="lore-tree-twisty">
              <UiIcon
                class="lore-tree-chevron"
                :class="{ open: isBookExpanded(book) }"
                name="chevron-right"
                :size="16"
              />
            </span>
            <UiIcon class="lore-tree-icon lore-tree-icon--book" name="book-open" :size="18" />
            <span class="lore-book-name lore-tree-label">{{ book.name }}</span>
            <span class="lore-book-count">{{ bookChapterCount(book) }} 章</span>
          </button>
          <EntryMenu :target="bookTarget(book)" @action="emitAction" />
        </div>

        <template v-if="isBookExpanded(book)">
          <ul v-if="book.chapters.length > 0" class="lore-chapter-list">
            <li v-for="chapter in book.chapters" :key="chapter.relPath" class="lore-tree-row">
              <button
                type="button"
                class="lore-chapter-item lore-tree-main"
                :class="{ active: activeId === chapter.relPath }"
                :aria-current="activeId === chapter.relPath ? 'page' : undefined"
                :title="chapterSubtitle(chapter)"
                @click="emit('selectChapter', chapter)"
              >
                <span class="lore-tree-twisty" aria-hidden="true"></span>
                <UiIcon class="lore-tree-icon lore-tree-icon--chapter" name="article" :size="18" />
                <span class="lore-tree-label">{{ chapter.title }}</span>
              </button>
              <EntryMenu :target="chapterTarget(chapter)" @action="emitAction" />
            </li>
          </ul>

          <div v-for="volume in book.volumes" :key="volume.relPath" class="lore-volume">
            <div class="lore-tree-row">
              <button
                type="button"
                class="lore-volume-toggle lore-tree-main"
                :aria-expanded="isVolumeExpanded(book, volume)"
                :title="volume.name"
                @click="emit('toggleVolume', book, volume)"
              >
                <span class="lore-tree-twisty">
                  <UiIcon
                    class="lore-tree-chevron"
                    :class="{ open: isVolumeExpanded(book, volume) }"
                    name="chevron-right"
                    :size="16"
                  />
                </span>
                <UiIcon
                  class="lore-tree-icon lore-tree-icon--volume"
                  :name="isVolumeExpanded(book, volume) ? 'folder-open' : 'folder'"
                  :size="18"
                />
                <span class="lore-tree-label">{{ volume.name }}</span>
              </button>
              <EntryMenu
                :target="volumeTarget(book, volume.name, volume.relPath)"
                @action="emitAction"
              />
            </div>
            <ul v-if="isVolumeExpanded(book, volume)" class="lore-chapter-list">
              <li v-for="chapter in volume.chapters" :key="chapter.relPath" class="lore-tree-row">
                <button
                  type="button"
                  class="lore-chapter-item lore-tree-main"
                  :class="{ active: activeId === chapter.relPath }"
                  :aria-current="activeId === chapter.relPath ? 'page' : undefined"
                  :title="chapterSubtitle(chapter)"
                  @click="emit('selectChapter', chapter)"
                >
                  <span class="lore-tree-twisty" aria-hidden="true"></span>
                  <UiIcon
                    class="lore-tree-icon lore-tree-icon--chapter"
                    name="article"
                    :size="18"
                  />
                  <span class="lore-tree-label">{{ chapter.title }}</span>
                </button>
                <EntryMenu :target="chapterTarget(chapter)" @action="emitAction" />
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
                @select-document="emit('openDocument', $event)"
                @action="emitAction"
              />
              <li v-for="document in book.documents" :key="document.relPath" class="lore-tree-doc">
                <div class="lore-tree-row">
                  <button
                    type="button"
                    class="lore-tree-main lore-document-item"
                    :class="{ active: activeId === document.relPath }"
                    :aria-current="activeId === document.relPath ? 'page' : undefined"
                    :title="document.fileName"
                    @click="emit('openDocument', document)"
                  >
                    <span class="lore-tree-twisty" aria-hidden="true"></span>
                    <UiIcon class="lore-tree-icon" name="file-text" :size="18" />
                    <span class="lore-tree-label">{{ document.title }}</span>
                  </button>
                  <EntryMenu :target="documentTarget(document)" @action="emitAction" />
                </div>
              </li>
            </ul>
          </section>
        </template>
      </section>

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
            @select-document="emit('openDocument', $event)"
            @action="emitAction"
          />
          <li v-for="document in tree.documents" :key="document.relPath" class="lore-tree-doc">
            <div class="lore-tree-row">
              <button
                type="button"
                class="lore-tree-main lore-document-item"
                :class="{ active: activeId === document.relPath }"
                :aria-current="activeId === document.relPath ? 'page' : undefined"
                :title="document.fileName"
                @click="emit('openDocument', document)"
              >
                <span class="lore-tree-twisty" aria-hidden="true"></span>
                <UiIcon class="lore-tree-icon" name="file-text" :size="18" />
                <span class="lore-tree-label">{{ document.title }}</span>
              </button>
              <EntryMenu :target="documentTarget(document)" @action="emitAction" />
            </div>
          </li>
        </ul>
      </section>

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
        :disabled="busy"
        @click="emit('switchVault')"
      >
        <UiIcon name="folder-open" :size="16" />
      </button>
    </footer>
  </aside>
</template>
