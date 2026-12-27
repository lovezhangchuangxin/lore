<script setup lang="ts">
import type { DirectorySummary, DocumentSummary, SafActions } from "@loreapp/host";

import {
  hasActions,
  directoryTarget,
  documentTarget,
  type EntryTarget,
} from "../../workbench/actions";
import MobileEntryRow from "./MobileEntryRow.vue";

defineProps<{
  entries: Pick<DirectorySummary, "directories" | "documents">;
  allowed?: SafActions;
}>();
const emit = defineEmits<{
  openFolder: [folder: DirectorySummary];
  openDocument: [document: DocumentSummary];
  action: [target: EntryTarget];
}>();
</script>

<template>
  <ul class="lore-mobile-file-list" aria-label="目录和文档">
    <MobileEntryRow
      v-for="folder in entries.directories"
      :key="folder.relPath"
      :label="folder.name"
      icon="folder"
      :action-label="hasActions(allowed, folder.relPath) ? '更多操作' : ''"
      :action-title="'更多操作：' + folder.name"
      @select="emit('openFolder', folder)"
      @action="emit('action', directoryTarget(folder))"
    />
    <MobileEntryRow
      v-for="document in entries.documents"
      :key="document.relPath"
      :label="document.title"
      icon="file-text"
      :action-label="hasActions(allowed, document.relPath) ? '更多操作' : ''"
      :action-title="'更多操作：' + document.title"
      @select="emit('openDocument', document)"
      @action="emit('action', documentTarget(document))"
    />
  </ul>
</template>
