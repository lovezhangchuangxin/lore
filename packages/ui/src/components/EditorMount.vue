<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { getWorkbenchRuntime } from "../runtime";

const props = withDefaults(defineProps<{ activeId: string; autofocus?: boolean }>(), {
  autofocus: true,
});

const mountEl = ref<HTMLElement | null>(null);
// The editor core owns the single EditorView; it must never live inside Vue's
// deep reactivity. Switching documents reuses the view, so undo history and
// scroll position survive (ADR-0012).
const editorCore = getWorkbenchRuntime().editorCore;
let restoreFocusOnWindowFocus = false;

function editorOwnsFocus(): boolean {
  return editorCore.hasFocus();
}

/**
 * WKWebView can keep an IME composition alive when the window loses key
 * (minimize / app switch), leaving the input method stuck after returning.
 * Blurring the content DOM ends/cancels the composition while the window is
 * inactive, then we restore editor focus when the window becomes active again.
 */
function onWindowBlur(): void {
  if (!editorOwnsFocus()) {
    return;
  }
  restoreFocusOnWindowFocus = true;
  editorCore.blurContent();
}

function onWindowFocus(): void {
  if (!restoreFocusOnWindowFocus) {
    return;
  }
  restoreFocusOnWindowFocus = false;
  window.requestAnimationFrame(() => {
    editorCore.focus();
  });
}

function onVisibilityChange(): void {
  if (document.visibilityState === "hidden") {
    onWindowBlur();
  } else if (document.visibilityState === "visible") {
    onWindowFocus();
  }
}

onMounted(() => {
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("focus", onWindowFocus);
  document.addEventListener("visibilitychange", onVisibilityChange);

  if (!mountEl.value) {
    return;
  }
  editorCore.mount(mountEl.value);
  if (props.autofocus) {
    editorCore.focus();
  }
});

watch(
  () => props.activeId,
  async () => {
    // The core has already switched to the new document; keep typing where it left off.
    if (props.autofocus) {
      await nextTick();
      editorCore.focus();
    }
  },
);

function focus(): void {
  editorCore.focus();
}

defineExpose({ focus });

onBeforeUnmount(() => {
  window.removeEventListener("blur", onWindowBlur);
  window.removeEventListener("focus", onWindowFocus);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  // Document states stay in the core for the next mount.
  editorCore.unmount();
});
</script>

<template>
  <div ref="mountEl" class="lore-editor-mount" />
</template>
