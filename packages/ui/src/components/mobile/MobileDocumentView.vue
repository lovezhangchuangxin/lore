<script setup lang="ts">
import type { EditorPresentation } from "@loreapp/editor-kernel";
import type { SafActions } from "@loreapp/host";
import type { DocumentStatus } from "@loreapp/mod-api";

import { hasActions, documentTarget, type EntryTarget } from "../../workbench/actions";
import { pathBasename } from "../../workbench/tree";
import EditorMount from "../EditorMount.vue";
import MobileEditorBar from "./MobileEditorBar.vue";
import MobileOpenTabsSheet from "./MobileOpenTabsSheet.vue";
import MobileEditorTopbar from "./MobileEditorTopbar.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = defineProps<{
  allowed?: SafActions;
  mode: EditorPresentation;
  tab: DocumentStatus;
  tabs: readonly DocumentStatus[];
  openTabsOpen: boolean;
  canSaveAs?: boolean;
}>();

const emit = defineEmits<{
  back: [];
  toggleRead: [];
  toggleSource: [];
  toggleOpenTabs: [];
  switchTab: [id: string];
  closeTab: [id: string];
  action: [target: EntryTarget];
  retry: [id: string];
  overwrite: [id: string];
  reload: [id: string];
  saveAs: [id: string];
}>();

function tabActionTarget(): EntryTarget {
  return documentTarget({
    title: props.tab.title,
    relPath: props.tab.id,
    fileName: pathBasename(props.tab.id),
  });
}
</script>

<template>
  <MobileEditorTopbar
    :tab="tab"
    :mode="mode"
    back-label="返回上一页"
    @back="emit('back')"
    @toggle-read="emit('toggleRead')"
  >
    <UiIconButton label="已打开文档" title="已打开文档" @click="emit('toggleOpenTabs')">
      <UiIcon name="layers" :size="19" />
    </UiIconButton>
    <UiIconButton
      v-if="hasActions(allowed, tab.id)"
      label="更多操作"
      :title="`更多操作：${tab.title}`"
      @click="emit('action', tabActionTarget())"
    >
      <UiIcon name="more-horizontal" :size="19" />
    </UiIconButton>
  </MobileEditorTopbar>

  <main class="lore-mobile-editor-area">
    <EditorMount :active-id="tab.id" :mode="mode" />
  </main>

  <MobileEditorBar
    :mode="mode"
    @toggle-source="emit('toggleSource')"
    :tab="tab"
    :can-save-as="canSaveAs"
    @retry="emit('retry', $event)"
    @overwrite="emit('overwrite', $event)"
    @reload="emit('reload', $event)"
    @save-as="emit('saveAs', $event)"
  />

  <MobileOpenTabsSheet
    :open="openTabsOpen"
    :tabs="tabs"
    :active-id="tab.id"
    @select="emit('switchTab', $event)"
    @close-tab="emit('closeTab', $event)"
    @close="emit('toggleOpenTabs')"
  />
</template>
