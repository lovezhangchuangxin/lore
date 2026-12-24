<script setup lang="ts">
import type { DocumentStatus } from "@loreapp/mod-api";

import MobileEntryRow from "./MobileEntryRow.vue";

defineProps<{
  tabs: readonly DocumentStatus[];
  activeId: string | null;
  label: string;
}>();

const emit = defineEmits<{ select: [id: string]; close: [id: string] }>();
</script>

<template>
  <ul class="lore-mobile-chapter-list" :aria-label="label">
    <MobileEntryRow
      v-for="tab in tabs"
      :key="tab.id"
      :label="tab.title"
      :icon="tab.kind === 'chapter' ? 'notebook' : 'file-text'"
      :active="tab.id === activeId"
      :action-label="`关闭 ${tab.title}`"
      :action-title="`关闭 ${tab.title}`"
      action-icon="x"
      @select="emit('select', tab.id)"
      @action="emit('close', tab.id)"
    />
  </ul>
</template>
