<script setup lang="ts">
import { ref } from "vue";

withDefaults(
  defineProps<{
    variant?: "primary" | "secondary" | "ghost" | "danger" | "danger-ghost";
    size?: "sm" | "md";
    type?: "button" | "submit" | "reset";
    disabled?: boolean;
    block?: boolean;
  }>(),
  { variant: "secondary", size: "md", type: "button", disabled: false, block: false },
);

defineEmits<{ click: [event: MouseEvent] }>();

const el = ref<HTMLButtonElement | null>(null);
defineExpose({ el, focus: () => el.value?.focus() });
</script>

<template>
  <button
    ref="el"
    :type="type"
    class="ui-button"
    :class="[`ui-button--${variant}`, `ui-button--${size}`, { 'ui-button--block': block }]"
    :disabled="disabled"
    @click="$emit('click', $event)"
  >
    <slot />
  </button>
</template>
