<script setup lang="ts">
import { computed } from "vue";
import type { SafActions } from "@loreapp/host";

import { actionsFor, type EntryTarget } from "../../workbench/actions";
import UiButton from "../ui/UiButton.vue";

const props = defineProps<{
  target: EntryTarget;
  busy: boolean;
  allowed?: SafActions;
}>();
const emit = defineEmits<{ create: [id: string] }>();
const actions = computed(() => actionsFor(props.target, props.allowed, "files"));
</script>

<template>
  <div class="lore-library-empty">
    <p>{{ target.kind === "book" ? "暂无资料" : "空目录" }}</p>
    <div v-if="actions.length" class="lore-library-empty-actions">
      <UiButton
        v-for="(action, index) in actions"
        :key="action.id"
        :variant="index === 0 ? 'primary' : action.id === 'import-document' ? 'secondary' : 'ghost'"
        :disabled="busy"
        @click="emit('create', action.id)"
        >{{ action.id === "import-document" ? "导入文档" : action.label }}</UiButton
      >
    </div>
  </div>
</template>
