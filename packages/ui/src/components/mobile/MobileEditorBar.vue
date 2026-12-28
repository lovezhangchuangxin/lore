<script setup lang="ts">
import { computed } from "vue";

import type { EditorPresentation } from "@loreapp/editor-kernel";
import type { DocumentStatus } from "@loreapp/mod-api";

import { getWorkbenchRuntime } from "../../runtime";
import { newlineLabel, saveStateLabel } from "../../workbench/format";
import ChapterNavigation from "../ChapterNavigation.vue";
import UiIcon from "../ui/UiIcon.vue";

const props = withDefaults(
  defineProps<{
    tab: DocumentStatus;
    mode: EditorPresentation;
    contentsButton?: boolean;
    canSaveAs?: boolean;
  }>(),
  { contentsButton: false, canSaveAs: false },
);

const emit = defineEmits<{
  toc: [];
  toggleSource: [];
  retry: [id: string];
  overwrite: [id: string];
  reload: [id: string];
  saveAs: [id: string];
}>();

const runtime = getWorkbenchRuntime();
const { SlotKeyed } = runtime.slots;
const slotProps = computed(() => ({ shell: "mobile" as const, tabId: props.tab.id }));
</script>

<template>
  <div v-if="tab.recoveryError" class="lore-mobile-save-error" role="alert">
    <span class="lore-mobile-save-error-text">{{ tab.recoveryError }}</span>
  </div>

  <div
    v-if="tab.saveState === 'error' && tab.saveError"
    class="lore-mobile-save-error"
    role="alert"
  >
    <span class="lore-mobile-save-error-text">{{ tab.saveError }}</span>
    <span v-if="tab.conflict" class="lore-mobile-save-error-actions">
      <button
        type="button"
        class="lore-mobile-bar-button"
        aria-label="用当前内容替换磁盘上的文件"
        @click="emit('overwrite', tab.id)"
      >
        覆盖磁盘
      </button>
      <button
        type="button"
        class="lore-mobile-bar-button"
        aria-label="放弃本地修改，重新读取磁盘上的文件"
        @click="emit('reload', tab.id)"
      >
        加载磁盘
      </button>
      <button
        v-if="canSaveAs"
        type="button"
        class="lore-mobile-bar-button"
        aria-label="将当前内容另存为新的文档"
        @click="emit('saveAs', tab.id)"
      >
        另存为新文档
      </button>
    </span>
    <button v-else type="button" class="lore-mobile-bar-button" @click="emit('retry', tab.id)">
      重试
    </button>
  </div>

  <footer class="lore-mobile-editor-bar">
    <button v-if="contentsButton" type="button" class="lore-mobile-bar-button" @click="emit('toc')">
      <UiIcon name="list" :size="17" />
      <span>目录</span>
    </button>
    <span v-else class="lore-kind-badge">文档</span>
    <button
      v-if="mode !== 'reading'"
      type="button"
      class="lore-mobile-bar-button lore-mobile-source"
      :aria-label="mode === 'source' ? '返回排版编辑' : '切换到源码模式'"
      :aria-pressed="mode === 'source'"
      @mousedown.prevent
      @click="emit('toggleSource')"
    >
      <UiIcon :name="mode === 'source' ? 'pen-line' : 'code'" :size="17" />
      <span>{{ mode === "source" ? "编辑" : "源码" }}</span>
    </button>
    <ChapterNavigation v-if="contentsButton && mode === 'reading'" />
    <div class="lore-mobile-editor-meta">
      <span class="lore-status-words">{{ tab.wordCount }} 字</span>
      <span
        v-if="tab.needsNormalization"
        class="lore-status-badge"
        :title="`${tab.encoding} / ${newlineLabel(tab.newline)}`"
      >
        {{ tab.encoding }} / {{ newlineLabel(tab.newline) }}
      </span>
      <span class="lore-status-save" :class="tab.saveState">{{ saveStateLabel(tab) }}</span>
      <SlotKeyed v-if="mode !== 'reading'" name="statusbar.items" :slot-props="slotProps" />
    </div>
  </footer>
</template>
