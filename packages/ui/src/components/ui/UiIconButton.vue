<script setup lang="ts">
import { ref } from "vue";

withDefaults(
  defineProps<{
    label: string;
    title?: string;
    variant?: "ghost" | "filled";
    size?: "sm" | "md";
    disabled?: boolean;
    active?: boolean;
  }>(),
  { variant: "ghost", size: "md", disabled: false, active: false },
);

defineEmits<{ click: [event: MouseEvent] }>();

const el = ref<HTMLButtonElement | null>(null);
defineExpose({ el, focus: () => el.value?.focus() });
</script>

<template>
  <button
    ref="el"
    type="button"
    class="ui-icon-button"
    :class="[`ui-icon-button--${variant}`, `ui-icon-button--${size}`, { 'is-active': active }]"
    :aria-label="title && title !== label ? title : label"
    :title="title ?? label"
    :disabled="disabled"
    @click="$emit('click', $event)"
  >
    <slot />
  </button>
</template>
