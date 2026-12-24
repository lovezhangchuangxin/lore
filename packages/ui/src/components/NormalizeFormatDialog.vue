<script setup lang="ts">
import { ref } from "vue";

import { useModalFocus } from "./modal-focus";

const props = withDefaults(
  defineProps<{
    encoding: string;
    bom: boolean;
    newline: string;
    lossy: boolean;
    sheet?: boolean;
  }>(),
  { sheet: false },
);
const emit = defineEmits<{ cancel: []; confirm: []; discard: [] }>();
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
      aria-labelledby="lore-normalize-title"
    >
      <h2 id="lore-normalize-title">保存前转换文件格式？</h2>
      <p>
        这个文件目前是
        <code>{{ props.encoding }}</code>
        <template v-if="props.bom">（带 BOM）</template>
        、<code>{{ props.newline }}</code> 换行。保存后会统一写为 UTF-8（无 BOM）、LF 换行。
      </p>
      <p v-if="props.lossy" class="lore-modal-note">
        文件中有无法可靠解码的字节，转换后会以替代字符保存，请先备份原文件。
      </p>
      <p class="lore-modal-note">原编码无法保留；正文内容不会改变。</p>
      <p class="lore-modal-note">“不保存并关闭”会丢弃本次修改，磁盘上的文件保持原样。</p>
      <div class="lore-modal-actions">
        <button
          type="button"
          class="lore-ghost-button lore-modal-action-aside"
          @click="emit('discard')"
        >
          不保存并关闭
        </button>
        <button type="button" class="lore-ghost-button" data-autofocus @click="emit('cancel')">
          取消
        </button>
        <button type="button" class="lore-primary-button" @click="emit('confirm')">
          转换并保存
        </button>
      </div>
    </div>
  </div>
</template>
