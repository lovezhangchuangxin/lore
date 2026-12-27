<script setup lang="ts">
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

withDefaults(
  defineProps<{
    title?: string;
    backLabel?: string;
    parentPath?: readonly string[];
  }>(),
  { title: "", backLabel: "" },
);

const emit = defineEmits<{ back: [] }>();
</script>

<template>
  <header class="lore-mobile-topbar">
    <UiIconButton v-if="backLabel" :label="backLabel" :title="backLabel" @click="emit('back')">
      <UiIcon name="chevron-left" :size="20" />
    </UiIconButton>
    <div v-if="parentPath?.length" class="lore-folder-heading">
      <div class="lore-folder-parents" :title="parentPath.join(' / ')">
        <template v-if="parentPath.length > 1">
          <span>{{ parentPath.slice(0, -1).join(" / ") }}</span>
          <span> / </span>
        </template>
        <span>{{ parentPath.at(-1) }}</span>
      </div>
      <h1 class="lore-mobile-topbar-title">{{ title }}</h1>
    </div>
    <h1 v-else-if="title" class="lore-mobile-topbar-title">{{ title }}</h1>
    <slot />
  </header>
</template>
