<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

import { createChapterEditor, type EditorHandle } from "@loreapp/editor-kernel";

const props = withDefaults(defineProps<{ doc: string; autofocus?: boolean }>(), {
  autofocus: true,
});

const emit = defineEmits<{ (event: "change", content: string): void }>();

const mountEl = ref<HTMLElement | null>(null);
// EditorView must never live inside Vue's deep reactivity.
let handle: EditorHandle | null = null;
let restoreFocusOnWindowFocus = false;

function editorOwnsFocus(): boolean {
  if (!handle) {
    return false;
  }
  if (handle.view.hasFocus) {
    return true;
  }
  const active = document.activeElement;
  return active !== null && handle.view.dom.contains(active);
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
  handle?.view.contentDOM.blur();
}

function onWindowFocus(): void {
  if (!restoreFocusOnWindowFocus) {
    return;
  }
  restoreFocusOnWindowFocus = false;
  window.requestAnimationFrame(() => {
    handle?.focus();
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
  handle = createChapterEditor({
    parent: mountEl.value,
    doc: props.doc,
    onChange: (text) => emit("change", text),
  });
  if (props.autofocus !== false) {
    handle.focus();
  }
});

function focus(): void {
  handle?.focus();
}

defineExpose({ focus });

onBeforeUnmount(() => {
  window.removeEventListener("blur", onWindowBlur);
  window.removeEventListener("focus", onWindowFocus);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  handle?.destroy();
  handle = null;
});
</script>

<template>
  <div ref="mountEl" class="lore-editor-mount" />
</template>
