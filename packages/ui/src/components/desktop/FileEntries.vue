<script setup lang="ts">
import type { DirectorySummary, DocumentSummary } from "@loreapp/host";

import { directoryTarget, type EntryTarget } from "../../workbench/actions";
import EntryMenu from "./EntryMenu.vue";
import TreeBranch from "./TreeBranch.vue";
import LeafEntries from "./LeafEntries.vue";

defineProps<{
  entries: Pick<DirectorySummary, "directories" | "documents">;
  depth: number;
}>();
const emit = defineEmits<{
  open: [document: DocumentSummary];
  action: [target: EntryTarget, actionId: string];
}>();
function forwardAction(target: EntryTarget, actionId: string): void {
  emit("action", target, actionId);
}
</script>

<template>
  <TreeBranch
    v-for="folder in entries.directories"
    :key="folder.relPath"
    class="lore-tree-dir"
    kind="directory"
    :path="folder.relPath"
    :label="folder.name"
    :depth="depth"
  >
    <template #actions>
      <EntryMenu :target="directoryTarget(folder)" @action="forwardAction" />
    </template>
    <FileEntries
      :entries="folder"
      :depth="depth + 1"
      @open="emit('open', $event)"
      @action="forwardAction"
    />
  </TreeBranch>
  <LeafEntries
    kind="document"
    :entries="entries.documents"
    @open="emit('open', $event)"
    @action="forwardAction"
  />
</template>
