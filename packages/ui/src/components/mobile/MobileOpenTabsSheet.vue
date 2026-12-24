<script setup lang="ts">
import type { DocumentStatus } from "@loreapp/mod-api";

import MobileTabRows from "./MobileTabRows.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSheet from "../ui/UiSheet.vue";

defineProps<{
  open: boolean;
  tabs: readonly DocumentStatus[];
  activeId: string | null;
}>();

const emit = defineEmits<{ select: [id: string]; closeTab: [id: string]; close: [] }>();
</script>

<template>
  <UiSheet v-if="open" label="已打开" @close="emit('close')">
    <div class="lore-mobile-sheet-header">
      <strong>已打开 {{ tabs.length }}</strong>
      <UiIconButton label="关闭已打开列表" title="关闭已打开列表" @click="emit('close')">
        <UiIcon name="x" :size="18" />
      </UiIconButton>
    </div>
    <p v-if="tabs.length === 0" class="lore-mobile-empty">还没有打开的文档。</p>
    <MobileTabRows
      v-else
      :tabs="tabs"
      :active-id="activeId"
      label="已打开的文档"
      @select="emit('select', $event)"
      @close="emit('closeTab', $event)"
    />
  </UiSheet>
</template>
