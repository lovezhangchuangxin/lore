<script setup lang="ts">
import type { EditorPresentation } from "@loreapp/editor-kernel";
import type { DocumentStatus } from "@loreapp/mod-api";

import EditorActions from "../EditorActions.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import MobileTopbar from "./MobileTopbar.vue";

defineProps<{ tab: DocumentStatus; mode: EditorPresentation; backLabel: string }>();
const emit = defineEmits<{ back: []; toggleRead: [] }>();
</script>

<template>
  <MobileTopbar
    :search-in-footer="mode !== 'reading'"
    :title="tab.title"
    :back-label="backLabel"
    @back="emit('back')"
  >
    <EditorActions :path="tab.id" :kind="tab.kind" :mode="mode" mobile />
    <slot />
    <UiIconButton
      :label="mode === 'reading' ? '切换到编辑模式' : '切换到阅读模式'"
      @mousedown.prevent
      @click="emit('toggleRead')"
    >
      <UiIcon :name="mode === 'reading' ? 'pen-line' : 'eye'" :size="20" />
    </UiIconButton>
  </MobileTopbar>
</template>
