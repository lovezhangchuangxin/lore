<script setup lang="ts">
import { computed } from "vue";

import UiIcon from "../ui/UiIcon.vue";

const props = defineProps<{
  path: string;
  kind: "chapter" | "document";
}>();

const segments = computed(() => props.path.split(/[\\/]/).filter(Boolean));
</script>

<template>
  <div class="lore-pathbar" role="group" :aria-label="`当前文件路径：${path}`" :title="path">
    <UiIcon
      class="lore-pathbar-icon"
      :name="kind === 'chapter' ? 'notebook' : 'file-text'"
      :size="15"
    />
    <span class="lore-pathbar-path">
      <template v-for="(segment, index) in segments" :key="`${index}:${segment}`">
        <span v-if="index > 0" class="lore-pathbar-sep" aria-hidden="true">/</span>
        <span class="lore-pathbar-segment">{{ segment }}</span>
      </template>
    </span>
  </div>
</template>
