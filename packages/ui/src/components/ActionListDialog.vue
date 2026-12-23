<script setup lang="ts">
import { ref } from "vue";

import { useModalFocus } from "./modal-focus";

export interface ActionListItem {
  readonly id: string;
  readonly label: string;
  readonly danger?: boolean;
}

const props = defineProps<{
  title: string;
  actions: readonly ActionListItem[];
  sheet?: boolean;
}>();
const emit = defineEmits<{ select: [id: string]; cancel: [] }>();
const dialog = ref<HTMLElement | null>(null);
useModalFocus(dialog, () => emit("cancel"));
</script>

<template>
  <div
    :class="sheet ? 'lore-mobile-sheet-backdrop' : 'lore-modal-backdrop'"
    @click.self="emit('cancel')"
  >
    <div
      :class="sheet ? 'lore-mobile-sheet lore-action-sheet' : 'lore-modal lore-action-dialog'"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
    >
      <h2>{{ title }}</h2>
      <div class="lore-action-list">
        <button
          v-for="(action, index) in actions"
          :key="action.id"
          type="button"
          class="lore-action-item"
          :class="{ danger: action.danger }"
          :data-autofocus="index === 0 ? '' : undefined"
          @click="emit('select', action.id)"
        >
          {{ action.label }}
        </button>
      </div>
      <div class="lore-modal-actions">
        <button type="button" class="lore-ghost-button" @click="emit('cancel')">取消</button>
      </div>
    </div>
  </div>
</template>
