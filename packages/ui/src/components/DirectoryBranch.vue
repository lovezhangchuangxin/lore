<script setup lang="ts">
import { ref } from "vue";
import type { DirectorySummary, DocumentSummary } from "@loreapp/host";

import { directoryTarget, documentTarget, type EntryTarget } from "../workbench/actions";
import { useWorkbench } from "../workbench/useWorkbench";

const { activeId } = useWorkbench();

const props = defineProps<{
  directory: DirectorySummary;
  bookRelPath?: string;
  ownerRelPath: string | null;
}>();
const emit = defineEmits<{
  selectDocument: [document: DocumentSummary];
  action: [target: EntryTarget];
}>();
const expanded = ref(true);

function emitDirectoryAction(): void {
  emit(
    "action",
    directoryTarget(props.directory, {
      bookRelPath: props.bookRelPath,
      parentRelPath: props.ownerRelPath,
    }),
  );
}

function emitDocumentAction(document: DocumentSummary): void {
  emit(
    "action",
    documentTarget(document, {
      bookRelPath: props.bookRelPath,
      parentRelPath: props.directory.relPath,
    }),
  );
}
</script>

<template>
  <li class="lore-tree-dir">
    <div class="lore-tree-row">
      <button
        type="button"
        class="lore-tree-main lore-tree-toggle"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        <span class="lore-tree-chevron" :class="{ open: expanded }">›</span>
        <span class="lore-tree-label">{{ directory.name }}</span>
      </button>
      <button
        type="button"
        class="lore-row-more"
        aria-label="更多操作"
        :aria-description="`更多操作：${directory.name}`"
        :title="`更多操作：${directory.name}`"
        @click="emitDirectoryAction"
      >
        ⋯
      </button>
    </div>
    <ul v-if="expanded" class="lore-tree-list">
      <DirectoryBranch
        v-for="child in directory.directories"
        :key="child.relPath"
        :directory="child"
        :book-rel-path="bookRelPath"
        :owner-rel-path="directory.relPath"
        @select-document="emit('selectDocument', $event)"
        @action="emit('action', $event)"
      />
      <li v-for="document in directory.documents" :key="document.relPath" class="lore-tree-doc">
        <div class="lore-tree-row">
          <button
            type="button"
            class="lore-tree-main lore-document-item"
            :class="{ active: activeId === document.relPath }"
            :title="document.fileName"
            @click="emit('selectDocument', document)"
          >
            <span aria-hidden="true">▤</span>
            <span class="lore-tree-label">{{ document.title }}</span>
          </button>
          <button
            type="button"
            class="lore-row-more"
            aria-label="更多操作"
            :aria-description="`更多操作：${document.title}`"
            :title="`更多操作：${document.title}`"
            @click="emitDocumentAction(document)"
          >
            ⋯
          </button>
        </div>
      </li>
    </ul>
  </li>
</template>
