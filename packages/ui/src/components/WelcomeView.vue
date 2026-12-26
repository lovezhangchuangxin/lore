<script setup lang="ts">
import UiButton from "./ui/UiButton.vue";
import UiIcon from "./ui/UiIcon.vue";

withDefaults(defineProps<{ loading?: boolean }>(), { loading: false });
const emit = defineEmits<{ choose: [] }>();
</script>

<template>
  <div class="lore-welcome">
    <div class="lore-welcome-card">
      <span class="lore-brand-mark" aria-hidden="true">
        <UiIcon name="book-filled" :size="22" />
      </span>
      <h1>作者自己的写作与知识库</h1>
      <p class="lore-welcome-text">
        选择一个文件夹作为书库。书稿以 Markdown 文件保存在本地，离开 Lore 也能读写。
      </p>
      <UiButton variant="primary" :disabled="loading" @click="emit('choose')">
        {{ loading ? "正在打开…" : "选择书库文件夹" }}
      </UiButton>
      <slot />
    </div>
  </div>
</template>
