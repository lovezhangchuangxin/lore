<script setup lang="ts">
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSheet from "../ui/UiSheet.vue";

defineProps<{ allowed?: import("@loreapp/host").SafActions }>();
const emit = defineEmits<{
  newBook: [];
  newDocument: [];
  newDirectory: [];
  importBook: [];
  importDocument: [];
  close: [];
}>();
</script>

<template>
  <UiSheet :label="allowed ? '新建' : '新建或导入'" @close="emit('close')">
    <div class="lore-mobile-sheet-header">
      <strong>{{ allowed ? "新建" : "新建或导入" }}</strong>
      <UiIconButton label="关闭新建菜单" title="关闭新建菜单" @click="emit('close')">
        <UiIcon name="x" :size="18" />
      </UiIconButton>
    </div>
    <div class="lore-action-list lore-mobile-action-list">
      <button v-if="!allowed" type="button" class="lore-action-item" @click="emit('newBook')">
        <UiIcon name="book-plus" :size="18" />
        <span>新建书</span>
      </button>
      <button
        v-if="!allowed || allowed['']?.includes('new-document')"
        type="button"
        class="lore-action-item"
        @click="emit('newDocument')"
      >
        <UiIcon name="file-plus" :size="18" />
        <span>新建文档</span>
      </button>
      <button
        v-if="!allowed || allowed['']?.includes('new-directory')"
        type="button"
        class="lore-action-item"
        @click="emit('newDirectory')"
      >
        <UiIcon name="folder-plus" :size="18" />
        <span>新建目录</span>
      </button>
      <button v-if="!allowed" type="button" class="lore-action-item" @click="emit('importBook')">
        <UiIcon name="upload" :size="18" />
        <span>导入 TXT 为书</span>
      </button>
      <button
        v-if="!allowed"
        type="button"
        class="lore-action-item"
        @click="emit('importDocument')"
      >
        <UiIcon name="upload" :size="18" />
        <span>导入 TXT / Markdown 为文档</span>
      </button>
    </div>
  </UiSheet>
</template>
