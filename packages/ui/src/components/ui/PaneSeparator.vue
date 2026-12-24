<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";

import { isImeComposing } from "../../ime";

const props = withDefaults(
  defineProps<{
    label: string;
    value: number;
    min: number;
    max: number;
    disabled?: boolean;
  }>(),
  { disabled: false },
);

const emit = defineEmits<{
  start: [];
  move: [deltaX: number];
  end: [];
  cancel: [];
  reset: [];
  step: [deltaX: number];
}>();

const el = ref<HTMLElement | null>(null);
const dragging = ref(false);
let pointerId: number | null = null;
let startX = 0;
let latestDelta = 0;
let frame: number | null = null;

function flush(): void {
  if (frame !== null) {
    cancelAnimationFrame(frame);
    frame = null;
  }
  emit("move", latestDelta);
}

function scheduleMove(deltaX: number): void {
  latestDelta = deltaX;
  if (frame !== null) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    emit("move", latestDelta);
  });
}

function onPointerDown(event: PointerEvent): void {
  if (props.disabled || event.button !== 0 || !el.value) return;
  event.preventDefault();
  try {
    el.value.setPointerCapture(event.pointerId);
  } catch {
    return;
  }
  pointerId = event.pointerId;
  startX = event.clientX;
  latestDelta = 0;
  dragging.value = true;
  el.value.focus({ preventScroll: true });
  document.body.classList.add("lore-is-resizing");
  emit("start");
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging.value || event.pointerId !== pointerId) return;
  scheduleMove(event.clientX - startX);
}

function finish(commit: boolean): void {
  if (!dragging.value) return;
  if (commit) flush();
  dragging.value = false;
  const releasedPointer = pointerId;
  pointerId = null;
  if (frame !== null) {
    cancelAnimationFrame(frame);
    frame = null;
  }
  document.body.classList.remove("lore-is-resizing");
  if (releasedPointer !== null && el.value?.hasPointerCapture(releasedPointer)) {
    el.value.releasePointerCapture(releasedPointer);
  }
  if (commit) emit("end");
  else emit("cancel");
}

function onPointerUp(event: PointerEvent): void {
  if (event.pointerId !== pointerId) return;
  finish(true);
}

function onPointerCancel(event: PointerEvent): void {
  if (event.pointerId !== pointerId) return;
  finish(false);
}

function onLostPointerCapture(event: PointerEvent): void {
  if (event.pointerId !== pointerId) return;
  finish(true);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && dragging.value) {
    if (isImeComposing(event)) return;
    event.preventDefault();
    event.stopPropagation();
    finish(false);
    return;
  }
  if (props.disabled) return;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const amount = event.shiftKey ? 64 : 16;
  emit("step", event.key === "ArrowRight" ? amount : -amount);
}

onBeforeUnmount(() => {
  // A separator can disappear mid-drag (panel removed, window crossed the dock
  // breakpoint, shell switch). Cancel so the parent drops its frozen preview.
  if (dragging.value) finish(false);
  if (frame !== null) cancelAnimationFrame(frame);
  document.body.classList.remove("lore-is-resizing");
});
</script>

<template>
  <div
    ref="el"
    class="lore-pane-separator"
    :class="{ 'is-dragging': dragging, 'is-disabled': disabled }"
    role="separator"
    aria-orientation="vertical"
    :aria-label="label"
    :aria-valuenow="Math.round(value)"
    :aria-valuemin="Math.round(min)"
    :aria-valuemax="Math.round(max)"
    :aria-disabled="disabled || undefined"
    :tabindex="disabled ? -1 : 0"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
    @lostpointercapture="onLostPointerCapture"
    @keydown="onKeydown"
    @dblclick="!disabled && emit('reset')"
  >
    <span class="lore-pane-separator-line" aria-hidden="true" />
  </div>
</template>
