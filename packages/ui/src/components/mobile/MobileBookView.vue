<script setup lang="ts">
import type { SafActions } from "@loreapp/host";
import { computed } from "vue";

import type { BookSummary, ChapterSummary, DirectorySummary, DocumentSummary } from "@loreapp/host";

import { getWorkbenchRuntime } from "../../runtime";
import {
  hasActions,
  bookTarget,
  chapterTarget,
  directoryTarget,
  documentTarget,
  volumeTarget,
  type EntryTarget,
} from "../../workbench/actions";
import { bookChapterCount } from "../../workbench/tree";
import MobileEntryRow from "./MobileEntryRow.vue";
import MobileTopbar from "./MobileTopbar.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = defineProps<{ allowed?: SafActions; book: BookSummary }>();

const emit = defineEmits<{
  back: [];
  continue: [];
  openChapter: [chapter: ChapterSummary];
  openFolder: [folder: DirectorySummary];
  openDocument: [document: DocumentSummary];
  action: [target: EntryTarget];
}>();

const runtime = getWorkbenchRuntime();
const { SlotList } = runtime.slots;

const chapterCount = computed(() => bookChapterCount(props.book));
const hasChapters = computed(() => chapterCount.value > 0);

function chapterAction(chapter: ChapterSummary): void {
  emit("action", chapterTarget(chapter));
}

function folderAction(folder: DirectorySummary): void {
  emit("action", directoryTarget(folder));
}

function documentAction(document: DocumentSummary): void {
  emit("action", documentTarget(document));
}
</script>

<template>
  <MobileTopbar :title="book.name" back-label="返回书库" @back="emit('back')">
    <UiIconButton
      v-if="hasActions(allowed, book.relPath)"
      label="书操作"
      title="书操作"
      @click="emit('action', bookTarget(book))"
    >
      <UiIcon name="more-horizontal" :size="19" />
    </UiIconButton>
  </MobileTopbar>

  <main class="lore-mobile-page">
    <section class="lore-mobile-book-header">
      <div class="lore-mobile-book-cover large" aria-hidden="true">
        {{ book.name.slice(0, 1) }}
      </div>
      <div class="lore-mobile-book-info">
        <h1>{{ book.name }}</h1>
        <p>{{ chapterCount }} 章</p>
        <button
          v-if="hasChapters"
          type="button"
          class="lore-primary-button"
          @click="emit('continue')"
        >
          <UiIcon name="pen-line" :size="16" />
          继续写作
        </button>
      </div>
    </section>

    <section class="lore-mobile-section">
      <div class="lore-mobile-section-head">
        <h2>目录</h2>
        <button
          v-if="hasActions(allowed, book.relPath)"
          type="button"
          class="lore-link-button"
          @click="emit('action', bookTarget(book))"
        >
          管理
        </button>
      </div>
      <ul v-if="book.chapters.length > 0" class="lore-mobile-chapter-list">
        <MobileEntryRow
          v-for="chapter in book.chapters"
          :key="chapter.relPath"
          :label="chapter.title"
          icon="article"
          :action-label="hasActions(allowed, chapter.relPath) ? '更多操作' : ''"
          :action-title="`更多操作：${chapter.title}`"
          @select="emit('openChapter', chapter)"
          @action="chapterAction(chapter)"
        />
      </ul>
      <div v-for="volume in book.volumes" :key="volume.relPath" class="lore-mobile-volume">
        <div class="lore-mobile-volume-head">
          <h3>
            <UiIcon name="folder" :size="16" />
            <span>{{ volume.name }}</span>
          </h3>
          <UiIconButton
            v-if="hasActions(allowed, volume.relPath)"
            label="更多操作"
            :title="`更多操作：${volume.name}`"
            @click="emit('action', volumeTarget(book, volume.name, volume.relPath))"
          >
            <UiIcon name="more-horizontal" :size="18" />
          </UiIconButton>
        </div>
        <ul v-if="volume.chapters.length > 0" class="lore-mobile-chapter-list">
          <MobileEntryRow
            v-for="chapter in volume.chapters"
            :key="chapter.relPath"
            :label="chapter.title"
            icon="article"
            :action-label="hasActions(allowed, chapter.relPath) ? '更多操作' : ''"
            :action-title="`更多操作：${chapter.title}`"
            @select="emit('openChapter', chapter)"
            @action="chapterAction(chapter)"
          />
        </ul>
      </div>
    </section>

    <section
      v-if="book.directories.length > 0 || book.documents.length > 0"
      class="lore-mobile-section"
    >
      <div class="lore-mobile-section-head"><h2>文档与目录</h2></div>
      <ul class="lore-mobile-doc-list">
        <MobileEntryRow
          v-for="folder in book.directories"
          :key="folder.relPath"
          :label="folder.name"
          icon="folder"
          :action-label="hasActions(allowed, folder.relPath) ? '更多操作' : ''"
          :action-title="`更多操作：${folder.name}`"
          @select="emit('openFolder', folder)"
          @action="folderAction(folder)"
        />
        <MobileEntryRow
          v-for="document in book.documents"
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
    <SlotList
      name="book.page.sections"
      :slot-props="{ bookRelPath: book.relPath, bookName: book.name }"
    />
  </main>
</template>
