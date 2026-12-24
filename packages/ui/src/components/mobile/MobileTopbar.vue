<script setup lang="ts">
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

withDefaults(
  defineProps<{
    title?: string;
    backLabel?: string;
    brand?: boolean;
  }>(),
  { title: "", backLabel: "", brand: false },
);

const emit = defineEmits<{ back: [] }>();
</script>

<template>
  <header class="lore-mobile-topbar">
    <template v-if="brand">
      <div class="lore-brand">
        <span class="lore-brand-mark" aria-hidden="true">
          <UiIcon name="book-filled" :size="15" />
        </span>
        <span class="lore-brand-name">Lore</span>
      </div>
      <div class="lore-mobile-topbar-spacer" />
    </template>
    <UiIconButton v-else-if="backLabel" :label="backLabel" :title="backLabel" @click="emit('back')">
      <UiIcon name="chevron-left" :size="20" />
    </UiIconButton>
    <h1 v-if="title" class="lore-mobile-topbar-title">{{ title }}</h1>
    <slot />
  </header>
</template>
