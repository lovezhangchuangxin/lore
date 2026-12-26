<script setup lang="ts">
import type { SafActions } from "@loreapp/host";
import { computed } from "vue";

import type { DirectorySummary, DocumentSummary } from "@loreapp/host";

import {
  hasActions,
  directoryTarget,
  documentTarget,
  type EntryTarget,
} from "../../workbench/actions";
import { pathBasename } from "../../workbench/tree";
import MobileEntryRow from "./MobileEntryRow.vue";
import MobileTopbar from "./MobileTopbar.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = defineProps<{ allowed?: SafActions; folder: DirectorySummary }>();

const emit = defineEmits<{
  back: [];
  openFolder: [folder: DirectorySummary];
  openDocument: [document: DocumentSummary];
  action: [target: EntryTarget];
}>();

const title = computed(() => pathBasename(props.folder.relPath));
const isEmpty = computed(
  () => props.folder.directories.length === 0 && props.folder.documents.length === 0,
);

function emitFolderAction(folder: DirectorySummary): void {
  emit("action", directoryTarget(folder));
}

function emitDocumentAction(document: DocumentSummary): void {
  emit("action", documentTarget(document));
}
</script>

<template>
  <MobileTopbar :title="title" back-label="返回上一级" @back="emit('back')">
    <UiIconButton
      v-if="hasActions(allowed, folder.relPath)"
      label="更多操作"
      :title="`更多操作：${folder.name}`"
      @click="emit('action', directoryTarget(folder))"
    >
      <UiIcon name="more-horizontal" :size="19" />
    </UiIconButton>
  </MobileTopbar>

  <main class="lore-mobile-page">
    <section class="lore-mobile-section">
      <div class="lore-mobile-section-head"><h2>目录</h2></div>
      <div v-if="isEmpty" class="lore-mobile-empty">
        这个目录还是空的。
        <button
          v-if="!allowed || allowed[folder.relPath]?.includes('new-document')"
          type="button"
          class="lore-link-button"
          @click="emit('action', directoryTarget(folder))"
        >
          新建内容
        </button>
      </div>
      <ul v-else class="lore-mobile-doc-list">
        <MobileEntryRow
          v-for="child in folder.directories"
          :key="child.relPath"
          :label="child.name"
          icon="folder"
          :action-label="hasActions(allowed, child.relPath) ? '更多操作' : ''"
          :action-title="`更多操作：${child.name}`"
          @select="emit('openFolder', child)"
          @action="emitFolderAction(child)"
        />
        <MobileEntryRow
          v-for="document in folder.documents"
          :key="document.relPath"
          :label="document.title"
          icon="file-text"
          :action-label="hasActions(allowed, document.relPath) ? '更多操作' : ''"
          :action-title="`更多操作：${document.title}`"
          @select="emit('openDocument', document)"
          @action="emitDocumentAction(document)"
        />
      </ul>
    </section>
  </main>
</template>
