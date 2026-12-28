<script setup lang="ts">
import type { EditorPresentation } from "@loreapp/editor-kernel";

import type { ChapterSummary } from "@loreapp/host";
import type { DocumentStatus } from "@loreapp/mod-api";

import ChapterTypographyPanel from "../ChapterTypographyPanel.vue";
import EditorMount from "../EditorMount.vue";
import UiSheet from "../ui/UiSheet.vue";
import MobileContentsSheet from "./MobileContentsSheet.vue";
import MobileEditorBar from "./MobileEditorBar.vue";
import MobileEditorTopbar from "./MobileEditorTopbar.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

defineProps<{
  tab: DocumentStatus;
  fromDocument: boolean;
  chapters: readonly ChapterSummary[];
  tabs: readonly DocumentStatus[];
  mode: EditorPresentation;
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
  toggleSource: [];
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
</script>

<template>
  <MobileEditorTopbar
    :tab="tab"
    :mode="mode"
    :back-label="fromDocument ? '返回上一页' : '返回书页面'"
    @back="emit('back')"
    @toggle-read="emit('toggleRead')"
  >
    <UiIconButton
      v-if="mode !== 'source'"
      opens-dialog
      label="排版设置"
      title="排版设置"
      @click="emit('toggleTypography')"
    >
      <span class="lore-mobile-topbar-aa" aria-hidden="true">Aa</span>
    </UiIconButton>
    <UiIconButton v-if="hasPanels" label="辅助面板" title="辅助面板" @click="emit('togglePanel')">
      <UiIcon name="panel-right" :size="19" />
    </UiIconButton>
  </MobileEditorTopbar>

  <main class="lore-mobile-editor-area">
    <EditorMount :mode="mode" :active-id="tab.id" />
  </main>

  <MobileEditorBar
    :tab="tab"
    contents-button
    :mode="mode"
    @toggle-source="emit('toggleSource')"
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
