<script setup lang="ts">
import { ref } from "vue";

import { useModalFocus } from "./modal-focus";

const props = withDefaults(defineProps<{ title: string; message: string; sheet?: boolean }>(), {
  sheet: false,
});
const emit = defineEmits<{ cancel: []; confirm: [] }>();
const dialog = ref<HTMLElement | null>(null);
useModalFocus(dialog, () => emit("cancel"));
</script>

<template>
  <div :class="sheet ? 'lore-mobile-sheet-backdrop' : 'lore-modal-backdrop'">
    <div
      ref="dialog"
      tabindex="-1"
      :class="sheet ? 'lore-mobile-sheet lore-sheet-form' : 'lore-modal'"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lore-discard-title"
    >
      <h2 id="lore-discard-title">放弃未保存的修改？</h2>
      <p>“{{ props.title }}”保存失败：{{ props.message }}</p>
      <p class="lore-modal-note">
        {{ sheet ? "关闭会放弃尚未写入磁盘的修改。" : "关闭标签会放弃尚未写入磁盘的修改。" }}
      </p>
      <div class="lore-modal-actions">
        <button type="button" class="lore-ghost-button" data-autofocus @click="emit('cancel')">
          取消
        </button>
        <button type="button" class="lore-primary-button" @click="emit('confirm')">
          放弃并关闭
        </button>
      </div>
    </div>
  </div>
</template>
