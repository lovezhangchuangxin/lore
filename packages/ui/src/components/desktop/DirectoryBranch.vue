<script setup lang="ts">
import { ref } from "vue";
import type { DirectorySummary, DocumentSummary } from "@loreapp/host";

import { directoryTarget, documentTarget, type EntryTarget } from "../../workbench/actions";
import { useWorkbench } from "../../workbench/useWorkbench";
import UiIcon from "../ui/UiIcon.vue";
import EntryMenu from "./EntryMenu.vue";

const { activeId } = useWorkbench();

const props = defineProps<{
  directory: DirectorySummary;
  bookRelPath?: string;
}>();
const emit = defineEmits<{
  selectDocument: [document: DocumentSummary];
  action: [target: EntryTarget, actionId: string];
}>();
const expanded = ref(true);

function directoryTargetValue(): EntryTarget {
  return directoryTarget(props.directory);
}

function documentTargetValue(document: DocumentSummary): EntryTarget {
  return documentTarget(document);
}

function forwardAction(target: EntryTarget, actionId: string): void {
  emit("action", target, actionId);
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
        <span class="lore-tree-twisty">
          <UiIcon
            class="lore-tree-chevron"
            :class="{ open: expanded }"
            name="chevron-right"
            :size="16"
          />
        </span>
        <UiIcon class="lore-tree-icon" :name="expanded ? 'folder-open' : 'folder'" :size="18" />
        <span class="lore-tree-label">{{ directory.name }}</span>
      </button>
      <EntryMenu :target="directoryTargetValue()" @action="forwardAction" />
    </div>
    <ul v-if="expanded" class="lore-tree-list">
      <DirectoryBranch
        v-for="child in directory.directories"
        :key="child.relPath"
        :directory="child"
        :book-rel-path="bookRelPath"
        @select-document="emit('selectDocument', $event)"
        @action="forwardAction"
      />
      <li v-for="document in directory.documents" :key="document.relPath" class="lore-tree-doc">
        <div class="lore-tree-row">
          <button
            type="button"
            class="lore-tree-main lore-document-item"
            :class="{ active: activeId === document.relPath }"
            :aria-current="activeId === document.relPath ? 'page' : undefined"
            :title="document.fileName"
            @click="emit('selectDocument', document)"
          >
            <span class="lore-tree-twisty" aria-hidden="true"></span>
            <UiIcon class="lore-tree-icon" name="file-text" :size="18" />
            <span class="lore-tree-label">{{ document.title }}</span>
          </button>
          <EntryMenu :target="documentTargetValue(document)" @action="forwardAction" />
        </div>
      </li>
    </ul>
  </li>
</template>
