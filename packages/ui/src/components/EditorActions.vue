<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { EditorPresentation, Emphasis } from "@loreapp/editor-kernel";

import { getWorkbenchRuntime } from "../runtime";
import UiIcon from "./ui/UiIcon.vue";
import UiIconButton from "./ui/UiIconButton.vue";

const props = defineProps<{
  path: string;
  kind: "chapter" | "document";
  mode: EditorPresentation;
  mobile?: boolean;
}>();
const emit = defineEmits<{ format: [] }>();
const editor = getWorkbenchRuntime().editorCore;
const hasSelection = ref(false);
const canUndo = ref(false);
const canRedo = ref(false);
const formatHint = ref("");
const composing = ref(false);
let disposed = false;

// Only booleans cross into the UI. Never measure the document on a keystroke
// or count provisional preedit text as an undo step.
function update() {
  if (disposed) return;
  const selection = editor.getSelection();
  const editable = selection?.documentId === props.path && !editor.isReadOnly();
  formatHint.value = "";
  if (editable && editor.isComposing()) {
    if (!composing.value) {
      composing.value = true;
      void editor.whenCompositionSettled().then(() => {
        composing.value = false;
        update();
      });
    }
    return;
  }
  hasSelection.value = editable && selection.from < selection.to;
  if (props.mobile) {
    canUndo.value = editable && editor.canChangeHistory("undo");
    canRedo.value = editable && editor.canChangeHistory("redo");
  }
}
const stop = editor.onSelectionChange(update);
onMounted(() => void nextTick(update));
watch([() => props.path, () => props.mode], update, { flush: "post" });
onBeforeUnmount(() => {
  disposed = true;
  stop();
});

function formatSelection(format: Emphasis) {
  if (editor.isComposing() || editor.getSelection()?.documentId !== props.path) return;
  emit("format");
  if (!editor.toggleEmphasis(format)) {
    formatHint.value =
      props.kind === "chapter"
        ? "请选择一行内的文字，两侧需是行首、行尾、空格或标点。"
        : "请在同一行选择可设置格式的正文。";
  }
  if (!props.mobile) editor.focus();
}

function changeHistory(action: "undo" | "redo") {
  if (editor.getSelection()?.documentId === props.path) editor.changeHistory(action);
}
</script>

<template>
  <div
    v-if="mode === 'formatted' && hasSelection"
    class="lore-format-tools"
    role="group"
    @mousedown.prevent
    aria-label="选区格式"
  >
    <button
      type="button"
      aria-label="粗体"
      :disabled="composing"
      aria-keyshortcuts="Meta+B Control+B"
      :title="mobile ? '粗体' : '切换粗体（⌘ B / Ctrl+B）'"
      @click="formatSelection('bold')"
    >
      <strong>B</strong>
    </button>
    <button
      type="button"
      aria-label="斜体"
      :disabled="composing"
      aria-keyshortcuts="Meta+I Control+I"
      :title="mobile ? '斜体' : '切换斜体（⌘ I / Ctrl+I）'"
      @click="formatSelection('italic')"
    >
      <em>I</em>
    </button>
    <span v-if="formatHint" class="lore-format-hint" role="status">{{ formatHint }}</span>
  </div>
  <div
    v-if="
      mobile && mode !== 'reading' && (canUndo || canRedo || (hasSelection && mode === 'formatted'))
    "
    class="lore-history-tools"
    role="group"
    @mousedown.prevent
    aria-label="编辑历史"
  >
    <UiIconButton label="撤销" :disabled="composing || !canUndo" @click="changeHistory('undo')">
      <UiIcon name="undo" :size="19" />
    </UiIconButton>
    <UiIconButton label="重做" :disabled="composing || !canRedo" @click="changeHistory('redo')">
      <UiIcon name="redo" :size="19" />
    </UiIconButton>
  </div>
</template>
