<script setup lang="ts">
import { computed } from "vue";

import type { DocumentStatus } from "@loreapp/mod-api";

import { getWorkbenchRuntime } from "../../runtime";
import { newlineLabel, saveStateLabel } from "../../workbench/format";
import ChapterNavigation from "../ChapterNavigation.vue";
import UiIcon from "../ui/UiIcon.vue";
import type { IconName } from "../../icons";

const props = withDefaults(
  defineProps<{ activeTab: DocumentStatus | null; canSaveAs?: boolean }>(),
  { canSaveAs: false },
);
const emit = defineEmits<{
  retry: [id: string];
  overwrite: [id: string];
  reload: [id: string];
  saveAs: [id: string];
}>();

const runtime = getWorkbenchRuntime();
const { SlotKeyed } = runtime.slots;
const slotProps = computed(() => ({
  shell: "desktop" as const,
  tabId: props.activeTab?.id ?? null,
}));

const stateIcon = computed<IconName>(() => {
  switch (props.activeTab?.saveState) {
    case "saved":
      return "check-circle";
    case "error":
      return "alert-circle";
    case "saving":
      return "loader";
    default:
      return "circle-dot";
  }
});
</script>

<template>
  <footer class="lore-statusbar">
    <div class="lore-status-left">
      <template v-if="activeTab">
        <span class="lore-kind-badge">{{ activeTab.kind === "chapter" ? "章节" : "文档" }}</span>
        <ChapterNavigation
          v-if="
            activeTab.kind === 'chapter' &&
            !activeTab.recoveryError &&
            activeTab.saveState !== 'error'
          "
        />
        <span v-if="activeTab.needsNormalization" class="lore-status-badge">
          <template v-if="activeTab.lossy">有损解码 · </template>
          {{ activeTab.encoding }} / {{ newlineLabel(activeTab.newline) }} · 首次保存将转为 UTF-8 /
          LF
        </span>
      </template>
      <span v-else class="lore-status-title">就绪</span>
    </div>
    <div class="lore-status-right">
      <template v-if="activeTab">
        <span class="lore-status-words">{{ activeTab.wordCount }} 字</span>
        <span
          class="lore-status-save"
          :class="[activeTab.saveState, { 'is-loading': activeTab.saveState === 'saving' }]"
          :title="activeTab.saveError ?? undefined"
        >
          <UiIcon :name="stateIcon" :size="14" />
          <span>{{ saveStateLabel(activeTab) }}</span>
        </span>
        <span
          v-if="activeTab.recoveryError"
          class="lore-status-recovery-error"
          role="alert"
          :title="activeTab.recoveryError"
        >
          {{ activeTab.recoveryError }}
        </span>
        <span
          v-if="activeTab.saveState === 'error' && activeTab.saveError"
          class="lore-status-save-error"
          :title="activeTab.saveError"
        >
          {{ activeTab.saveError }}
        </span>
        <span v-if="activeTab.saveState === 'error'" class="lore-status-actions">
          <template v-if="activeTab.conflict">
            <button type="button" class="lore-link-button" @click="emit('overwrite', activeTab.id)">
              覆盖磁盘
            </button>
            <button type="button" class="lore-link-button" @click="emit('reload', activeTab.id)">
              加载磁盘版本
            </button>
            <button
              v-if="canSaveAs"
              type="button"
              class="lore-link-button"
              @click="emit('saveAs', activeTab.id)"
            >
              另存为新文档
            </button>
          </template>
          <button
            v-else
            type="button"
            class="lore-link-button"
            @click="emit('retry', activeTab.id)"
          >
            重试
          </button>
        </span>
      </template>
      <SlotKeyed name="statusbar.items" :slot-props="slotProps" />
    </div>
  </footer>
</template>
