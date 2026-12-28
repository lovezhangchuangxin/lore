<script setup lang="ts">
import { computed } from "vue";
import type { EditorPresentation } from "@loreapp/editor-kernel";
import UiIcon from "./ui/UiIcon.vue";

const props = defineProps<{ mode: EditorPresentation }>();
const label = computed(() => (props.mode === "source" ? "返回正文" : "查看 Markdown 源码"));
const emit = defineEmits<{ toggle: [] }>();
</script>

<template>
  <button
    v-if="mode !== 'reading'"
    class="lore-editor-source"
    type="button"
    :title="label"
    :aria-label="label"
    @mousedown.prevent
    @click="emit('toggle')"
  >
    <UiIcon :name="mode === 'source' ? 'arrow-left' : 'code'" :size="16" />
    <span v-if="mode === 'source'">返回正文</span>
  </button>
</template>
