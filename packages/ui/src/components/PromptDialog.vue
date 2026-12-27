<script setup lang="ts">
import { ref } from "vue";

import { useModalFocus } from "./modal-focus";

const props = withDefaults(
  defineProps<{
    title: string;
    label: string;
    initial?: string;
    placeholder?: string;
    confirmLabel?: string;
    busy?: boolean;
    allowEmpty?: boolean;
    sheet?: boolean;
  }>(),
  {
    initial: "",
    placeholder: "",
    confirmLabel: "确定",
    busy: false,
    allowEmpty: false,
    sheet: false,
  },
);
const emit = defineEmits<{ confirm: [value: string]; cancel: [] }>();
const dialog = ref<HTMLElement | null>(null);
const input = ref<HTMLInputElement | null>(null);
const value = ref(props.initial);

useModalFocus(
  dialog,
  () => {
    if (!props.busy) {
      emit("cancel");
    }
  },
  () => props.busy,
);

function cancel(): void {
  if (!props.busy) {
    emit("cancel");
  }
}

function submit(): void {
  if (props.busy) return;
  const trimmed = value.value.trim();
  if (!props.allowEmpty && trimmed.length === 0) return;
  emit("confirm", trimmed);
}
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
      <form class="lore-form" @submit.prevent="submit">
        <label class="lore-field">
          <span>{{ label }}</span>
          <input
            ref="input"
            v-model="value"
            data-autofocus
            type="text"
            :placeholder="placeholder"
          />
        </label>
        <div class="lore-modal-actions">
          <button type="button" class="lore-ghost-button" :disabled="busy" @click="cancel">
            取消
          </button>
          <button
            type="submit"
            class="lore-primary-button"
            :disabled="busy || (!allowEmpty && value.trim().length === 0)"
          >
            {{ busy ? "处理中…" : confirmLabel }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
