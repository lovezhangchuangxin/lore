<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";

import type { EditorPresentation } from "@loreapp/editor-kernel";
import { getWorkbenchRuntime } from "../../runtime";
import { isImeComposing } from "../../ime";
import EditorActions from "../EditorActions.vue";
import ChapterTypographyPanel from "../ChapterTypographyPanel.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = defineProps<{
  path: string;
  kind: "chapter" | "document";
}>();

const mode = defineModel<EditorPresentation>("mode", { required: true });
const modes = [
  { value: "formatted", icon: "pen-line", label: "编辑" },
  { value: "reading", icon: "book-open", label: "阅读" },
  { value: "source", icon: "code", label: "源码" },
] as const;

const editor = getWorkbenchRuntime().editorCore;
const segments = computed(() => props.path.split(/[\\/]/).filter(Boolean));
const open = ref(false);
const anchor = ref<HTMLElement | null>(null);
const trigger = ref<InstanceType<typeof UiIconButton> | null>(null);

function close(restoreFocus: boolean): void {
  if (!open.value) return;
  open.value = false;
  if (restoreFocus) trigger.value?.focus();
}

function onOutsidePointer(event: PointerEvent): void {
  const target = event.target;
  if (!(target instanceof Node) || anchor.value?.contains(target)) return;
  close(false);
}

function onKeydown(event: KeyboardEvent): void {
  if (!open.value || event.key !== "Escape" || event.isComposing || isImeComposing(event)) return;
  event.preventDefault();
  event.stopPropagation();
  close(true);
}

function onFocusIn(event: FocusEvent): void {
  const target = event.target;
  if (!open.value || !(target instanceof Node) || anchor.value?.contains(target)) return;
  close(false);
}

function removeListeners(): void {
  document.removeEventListener("pointerdown", onOutsidePointer, true);
  document.removeEventListener("keydown", onKeydown, true);
  document.removeEventListener("focusin", onFocusIn, true);
}

watch(open, (isOpen) => {
  if (isOpen) {
    document.addEventListener("pointerdown", onOutsidePointer, true);
    document.addEventListener("keydown", onKeydown, true);
    document.addEventListener("focusin", onFocusIn, true);
  } else {
    removeListeners();
  }
});

// Switching tabs to an ordinary document (or another chapter) must not leave
// the chapter-only popover behind; its trigger disappears with `kind`.
watch(
  () => [props.kind, props.path],
  () => close(false),
);

onBeforeUnmount(removeListeners);
</script>

<template>
  <div ref="anchor" class="lore-pathbar" role="group" :aria-label="`当前文件路径：${path}`">
    <UiIcon
      class="lore-pathbar-icon"
      :name="kind === 'chapter' ? 'article' : 'file-text'"
      :size="15"
    />
    <span class="lore-pathbar-path" :title="path">
      <template v-for="(segment, index) in segments" :key="`${index}:${segment}`">
        <span v-if="index > 0" class="lore-pathbar-sep" aria-hidden="true">/</span>
        <span class="lore-pathbar-segment">{{ segment }}</span>
      </template>
    </span>
    <EditorActions :path="path" :kind="kind" :mode="mode" @format="close(false)" />
    <div class="lore-editor-modes" role="group" aria-label="显示模式">
      <button
        v-for="item in modes"
        :key="item.value"
        type="button"
        :aria-pressed="mode === item.value"
        :title="item.label"
        @mousedown.prevent
        @click="
          close(false);
          mode = item.value;
        "
      >
        <UiIcon :name="item.icon" :size="14" />
        <span>{{ item.label }}</span>
      </button>
    </div>
    <UiIconButton
      v-if="kind === 'chapter' && mode !== 'source'"
      ref="trigger"
      class="lore-pathbar-typography-trigger"
      label="排版设置"
      title="排版设置"
      :active="open"
      opens-dialog
      :aria-expanded="open"
      @pointerdown="editor.isComposing() && editor.blurContent()"
      @click="open = !open"
    >
      <span class="lore-pathbar-aa" aria-hidden="true">Aa</span>
    </UiIconButton>
    <div
      v-if="open && kind === 'chapter' && mode !== 'source'"
      class="lore-typography-popover"
      role="dialog"
      aria-label="排版设置"
    >
      <ChapterTypographyPanel closable @close="close(true)" />
    </div>
  </div>
</template>
