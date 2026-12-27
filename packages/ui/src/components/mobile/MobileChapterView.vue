<script setup lang="ts">
import { ref } from "vue";

import type { ChapterSummary } from "@loreapp/host";
import type { DocumentStatus } from "@loreapp/mod-api";

import { useChapterTypography } from "../../workbench/useChapterTypography";
import type { ReadBlock } from "../../workbench/read-blocks";
import ChapterTypographyPanel from "../ChapterTypographyPanel.vue";
import EditorMount from "../EditorMount.vue";
import UiSheet from "../ui/UiSheet.vue";
import MobileContentsSheet from "./MobileContentsSheet.vue";
import MobileEditorBar from "./MobileEditorBar.vue";
import MobileTopbar from "./MobileTopbar.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

defineProps<{
  tab: DocumentStatus;
  chapters: readonly ChapterSummary[];
  tabs: readonly DocumentStatus[];
  blocks: readonly ReadBlock[];
  readMode: boolean;
  hasPanels: boolean;
  tocOpen: boolean;
  tocSection: "toc" | "open";
  typographyOpen: boolean;
  canSaveAs?: boolean;
}>();

const emit = defineEmits<{
  back: [];
  togglePanel: [];
  toggleRead: [];
  toggleToc: [];
  toggleTypography: [];
  closeTypography: [];
  selectTocSection: [section: "toc" | "open"];
  openChapter: [chapter: ChapterSummary];
  switchTab: [id: string];
  closeTab: [id: string];
  retry: [id: string];
  overwrite: [id: string];
  reload: [id: string];
  saveAs: [id: string];
}>();

const editorRef = ref<InstanceType<typeof EditorMount> | null>(null);
const { cssVars: typographyVars } = useChapterTypography();

function focusEditor(): void {
  editorRef.value?.focus();
}

defineExpose({ focusEditor });
</script>

<template>
  <MobileTopbar :title="tab.title" back-label="返回书页面" @back="emit('back')">
    <UiIconButton label="排版设置" title="排版设置" @click="emit('toggleTypography')">
      <span class="lore-mobile-topbar-aa" aria-hidden="true">Aa</span>
    </UiIconButton>
    <UiIconButton v-if="hasPanels" label="辅助面板" title="辅助面板" @click="emit('togglePanel')">
      <UiIcon name="panel-right" :size="19" />
    </UiIconButton>
    <UiIconButton
      :label="readMode ? '切换到写作模式' : '切换到阅读模式'"
      :title="readMode ? '切换到写作模式' : '切换到阅读模式'"
      @click="emit('toggleRead')"
    >
      <UiIcon :name="readMode ? 'pen-line' : 'eye'" :size="20" />
    </UiIconButton>
  </MobileTopbar>

  <main class="lore-mobile-editor-area">
    <EditorMount v-show="!readMode" ref="editorRef" :active-id="tab.id" :autofocus="!readMode" />
    <article
      v-show="readMode"
      class="lore-mobile-read"
      :style="typographyVars"
      aria-label="阅读模式"
    >
      <template v-for="(block, index) in blocks" :key="index">
        <h1 v-if="block.kind === 'title'">{{ block.text }}</h1>
        <h2 v-else-if="block.kind === 'h2'">{{ block.text }}</h2>
        <h3 v-else-if="block.kind === 'h3'">{{ block.text }}</h3>
        <div v-else-if="block.kind === 'empty'" class="lore-mobile-read-empty" aria-hidden="true" />
        <p v-else>{{ block.text }}</p>
      </template>
    </article>
  </main>

  <MobileEditorBar
    :tab="tab"
    contents-button
    :can-save-as="canSaveAs"
    @toc="emit('toggleToc')"
    @retry="emit('retry', $event)"
    @overwrite="emit('overwrite', $event)"
    @reload="emit('reload', $event)"
    @save-as="emit('saveAs', $event)"
  />

  <MobileContentsSheet
    :open="tocOpen"
    :section="tocSection"
    :chapters="chapters"
    :tabs="tabs"
    :active-id="tab.id"
    @select-section="emit('selectTocSection', $event)"
    @select-chapter="emit('openChapter', $event)"
    @select-tab="emit('switchTab', $event)"
    @close-tab="emit('closeTab', $event)"
    @close="emit('toggleToc')"
  />

  <UiSheet v-if="typographyOpen" label="排版设置" @close="emit('closeTypography')">
    <ChapterTypographyPanel closable @close="emit('closeTypography')" />
  </UiSheet>
</template>
