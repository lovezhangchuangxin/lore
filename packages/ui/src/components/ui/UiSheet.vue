<script setup lang="ts">
import { ref } from "vue";

import { useModalFocus } from "../modal-focus";

defineProps<{ label: string }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLElement | null>(null);
useModalFocus(dialog, () => emit("close"));
</script>

<template>
  <div class="lore-mobile-sheet-backdrop" @click.self="emit('close')">
    <div
      ref="dialog"
      tabindex="-1"
      class="lore-mobile-sheet"
      role="dialog"
      aria-modal="true"
      :aria-label="label"
    >
      <slot />
    </div>
  </div>
</template>
