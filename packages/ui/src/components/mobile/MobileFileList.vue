<script setup lang="ts">
import type { BookSummary, DirectorySummary, DocumentSummary, SafActions } from "@loreapp/host";

import {
  hasActions,
  bookTarget,
  directoryTarget,
  documentTarget,
  type EntryTarget,
} from "../../workbench/actions";
import MobileEntryRow from "./MobileEntryRow.vue";

defineProps<{
  entries: Pick<DirectorySummary, "directories" | "documents">;
  books?: readonly BookSummary[];
  busy: boolean;
  allowed?: SafActions;
}>();
const emit = defineEmits<{
  openBook: [book: BookSummary];
  openFolder: [folder: DirectorySummary];
  openDocument: [document: DocumentSummary];
  action: [target: EntryTarget];
}>();
</script>

<template>
  <ul class="lore-mobile-file-list" :aria-label="books ? '书库文件' : '目录和文档'">
    <MobileEntryRow
      v-for="folder in entries.directories"
      :key="folder.relPath"
      :data-path="folder.relPath"
      :label="folder.name"
      icon="folder"
      description="目录"
      :action-disabled="busy"
      :action-label="hasActions(allowed, folder.relPath) ? '更多操作' : ''"
      :action-title="'更多操作：' + folder.name"
      @select="emit('openFolder', folder)"
      @action="emit('action', directoryTarget(folder))"
    />
    <MobileEntryRow
      v-for="document in entries.documents"
      :key="document.relPath"
      :data-path="document.relPath"
      :label="document.title"
      icon="file-text"
      description="文档"
      :action-disabled="busy"
      :action-label="hasActions(allowed, document.relPath) ? '更多操作' : ''"
      :action-title="'更多操作：' + document.title"
      @select="emit('openDocument', document)"
      @action="emit('action', documentTarget(document))"
    />
    <!-- The shelf already gives novels first position. Keep loose files within reach here. -->
    <MobileEntryRow
      v-for="book in books"
      :key="book.relPath"
      :data-path="book.relPath"
      class="lore-mobile-file-book"
      description="书籍"
      :action-disabled="busy"
      :label="book.name"
      icon="book-open"
      :action-label="hasActions(allowed, book.relPath) ? '更多操作' : ''"
      :action-title="'更多操作：' + book.name"
      @select="emit('openBook', book)"
      @action="emit('action', bookTarget(book))"
    />
  </ul>
</template>
