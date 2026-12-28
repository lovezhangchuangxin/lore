<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import type { EditorPresentation } from "@loreapp/editor-kernel";
import { getWorkbenchRuntime } from "../runtime";

const props = defineProps<{ activeId: string; mode: EditorPresentation }>();

const mountEl = ref<HTMLElement | null>(null);
// The editor core owns the single EditorView; it must never live inside Vue's
// deep reactivity. Switching documents reuses the view, so undo history and
// scroll position survive (ADR-0012).
const editorCore = getWorkbenchRuntime().editorCore;
let restoreFocusOnWindowFocus = false;
let resizeObserver: ResizeObserver | null = null;
let lastEditorSize = "";

function editorOwnsFocus(): boolean {
  return editorCore.hasFocus();
}

/**
 * WKWebView can keep an IME composition alive when the window loses key
 * (minimize / app switch), leaving the input method stuck after returning.
 * The core discards the uncommitted preedit, rebuilds the view and blurs the
 * content DOM while the window is inactive; focus is restored when it returns.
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
  editorCore.setPresentation(props.mode);
  editorCore.mount(mountEl.value);
  editorCore.focus();

  // Opening or closing the soft keyboard and rotating the device resize the
  // editor area. Keep a focused caret visible after the new frame settles.
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box || box.width === 0 || box.height === 0) {
        return;
      }
      const size = `${Math.round(box.width)}x${Math.round(box.height)}`;
      if (size === lastEditorSize) {
        return;
      }
      lastEditorSize = size;
      if (props.mode !== "reading" && editorCore.hasFocus()) {
        editorCore.revealSelection();
      }
    });
    resizeObserver.observe(mountEl.value);
  }
});

watch(
  () => props.mode,
  (mode) => {
    editorCore.setPresentation(mode);
    editorCore.focus();
  },
);

watch(
  () => props.activeId,
  async () => {
    // The core has already switched to the new document; keep typing where it left off.
    await nextTick();
    editorCore.focus();
  },
);

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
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
