<script setup lang="ts">
import { computed } from "vue";

import { getWorkbenchRuntime } from "../../runtime";
import { pathAffected } from "../../workbench/tree";
import UiIcon from "../ui/UiIcon.vue";

const props = defineProps<{
  kind: "book" | "manuscript" | "volume" | "directory";
  path: string;
  label: string;
  depth: number;
  count?: number;
}>();
const { activeId, isExpanded, toggleBranch } = getWorkbenchRuntime().workbench;
const expanded = computed(() => isExpanded(props.path));
const containsActive = computed(
  () => !expanded.value && !!activeId.value && pathAffected(activeId.value, props.path),
);
const icon = computed(() => {
  if (props.kind === "book") return "book-open";
  if (props.kind === "manuscript") return "list";
  if (props.kind === "volume") return "layers";
  return expanded.value ? "folder-open" : "folder";
});
</script>

<template>
  <li>
    <div class="lore-tree-row" :class="{ 'lore-book-row': kind === 'book' }">
      <button
        type="button"
        class="lore-tree-main lore-tree-toggle"
        :class="{
          'lore-book-header': kind === 'book',
          'lore-volume-toggle': kind === 'volume',
          'has-current': containsActive,
        }"
        :data-path="path"
        :aria-expanded="expanded"
        :title="label"
        @click="toggleBranch(path)"
      >
        <span class="lore-tree-twisty">
          <UiIcon
            class="lore-tree-chevron"
            :class="{ open: expanded }"
            name="chevron-right"
            :size="15"
          />
        </span>
        <UiIcon class="lore-tree-icon" :class="'lore-tree-icon--' + kind" :name="icon" :size="18" />
        <span class="lore-tree-label">{{ label }}</span>
        <span v-if="count !== undefined" class="lore-book-count">{{ count }} 章</span>
      </button>
      <slot name="actions" />
    </div>
    <ul
      v-if="expanded"
      class="lore-tree-list"
      :style="{ '--lore-tree-depth': depth + 1 }"
      :aria-label="label"
    >
      <slot />
    </ul>
  </li>
</template>
