<script setup lang="ts">
import { ref } from "vue";

import { useModalFocus } from "./modal-focus";

const props = withDefaults(
  defineProps<{
    title: string;
    message: string;
    detail?: string;
    confirmLabel?: string;
    busy?: boolean;
    sheet?: boolean;
  }>(),
  { detail: "", confirmLabel: "确认", busy: false, sheet: false },
);
const emit = defineEmits<{ confirm: []; cancel: [] }>();

function cancel(): void {
  if (!props.busy) {
    emit("cancel");
  }
}
const dialog = ref<HTMLElement | null>(null);
useModalFocus(
  dialog,
  () => {
    if (!props.busy) {
      emit("cancel");
    }
  },
  () => props.busy,
);
</script>

<template>
  <div :class="sheet ? 'lore-mobile-sheet-backdrop' : 'lore-modal-backdrop'">
    <div
      ref="dialog"
      tabindex="-1"
      :class="sheet ? 'lore-mobile-sheet lore-sheet-form' : 'lore-modal'"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
    >
      <h2>{{ title }}</h2>
      <p>{{ message }}</p>
      <p v-if="detail" class="lore-modal-note">{{ detail }}</p>
      <div class="lore-modal-actions">
        <button
          type="button"
          class="lore-ghost-button"
          data-autofocus
          :disabled="busy"
          @click="cancel"
        >
          取消
        </button>
        <button type="button" class="lore-danger-button" :disabled="busy" @click="emit('confirm')">
          {{ busy ? "处理中…" : confirmLabel }}
        </button>
      </div>
    </div>
  </div>
</template>
