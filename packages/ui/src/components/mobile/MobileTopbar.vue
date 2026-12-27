<script setup lang="ts">
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

withDefaults(
  defineProps<{
    title?: string;
    backLabel?: string;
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
    <h1 v-if="title" class="lore-mobile-topbar-title">{{ title }}</h1>
    <slot />
  </header>
</template>
