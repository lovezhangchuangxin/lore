<script setup lang="ts">
import { ref } from "vue";

const props = withDefaults(
  defineProps<{
    label: string;
    title?: string;
    variant?: "ghost" | "filled";
    size?: "sm" | "md";
    disabled?: boolean;
    active?: boolean;
    opensDialog?: boolean;
  }>(),
  { variant: "ghost", size: "md", disabled: false, active: false },
);

const emit = defineEmits<{ click: [event: MouseEvent] }>();

const el = ref<HTMLButtonElement | null>(null);
defineExpose({ el, focus: () => el.value?.focus() });

function onClick(event: MouseEvent): void {
  // A WebKit tap need not focus the button. Give the dialog a return target.
  if (props.opensDialog) el.value?.focus({ preventScroll: true });
  emit("click", event);
}
</script>

<template>
  <button
    ref="el"
    type="button"
    class="ui-icon-button"
    :class="[`ui-icon-button--${variant}`, `ui-icon-button--${size}`, { 'is-active': active }]"
    :aria-label="title && title !== label ? title : label"
    :aria-haspopup="opensDialog ? 'dialog' : undefined"
    :title="title ?? label"
    :disabled="disabled"
    @click="onClick"
  >
    <slot />
  </button>
</template>
