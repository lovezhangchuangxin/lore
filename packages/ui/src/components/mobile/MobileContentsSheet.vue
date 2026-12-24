<script setup lang="ts">
import type { ChapterSummary } from "@loreapp/host";
import type { DocumentStatus } from "@loreapp/mod-api";

import MobileEntryRow from "./MobileEntryRow.vue";
import MobileTabRows from "./MobileTabRows.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSheet from "../ui/UiSheet.vue";

defineProps<{
  open: boolean;
  section: "toc" | "open";
  chapters: readonly ChapterSummary[];
  tabs: readonly DocumentStatus[];
  activeId: string | null;
}>();

const emit = defineEmits<{
  selectSection: [section: "toc" | "open"];
  selectChapter: [chapter: ChapterSummary];
  selectTab: [id: string];
  closeTab: [id: string];
  close: [];
}>();
</script>

<template>
  <UiSheet
    v-if="open"
    :label="section === 'toc' ? '章节目录' : '已打开章节'"
    @close="emit('close')"
  >
    <div class="lore-mobile-sheet-header">
      <div class="lore-mobile-sheet-tabs">
        <button
          type="button"
          class="lore-mobile-panel-tab"
          :class="{ active: section === 'toc' }"
          :aria-pressed="section === 'toc'"
          @click="emit('selectSection', 'toc')"
        >
          目录
        </button>
        <button
          type="button"
          class="lore-mobile-panel-tab"
          :class="{ active: section === 'open' }"
          :aria-pressed="section === 'open'"
          @click="emit('selectSection', 'open')"
        >
          已打开 {{ tabs.length }}
        </button>
      </div>
      <UiIconButton label="关闭目录" title="关闭目录" @click="emit('close')">
        <UiIcon name="x" :size="18" />
      </UiIconButton>
    </div>

    <ul v-if="section === 'toc'" class="lore-mobile-chapter-list">
      <MobileEntryRow
        v-for="chapter in chapters"
        :key="chapter.relPath"
        :label="chapter.title"
        icon="notebook"
        :active="chapter.relPath === activeId"
        @select="emit('selectChapter', chapter)"
      />
    </ul>
    <template v-else>
      <p v-if="tabs.length === 0" class="lore-mobile-empty">还没有打开的章节。</p>
      <MobileTabRows
        v-else
        :tabs="tabs"
        :active-id="activeId"
        label="已打开章节"
        @select="emit('selectTab', $event)"
        @close="emit('closeTab', $event)"
      />
    </template>
  </UiSheet>
</template>
