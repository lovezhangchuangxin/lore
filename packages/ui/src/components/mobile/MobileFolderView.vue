<script setup lang="ts">
import { computed } from "vue";

import type { DirectorySummary, DocumentSummary, SafActions } from "@loreapp/host";

import { directoryTarget, type EntryTarget, type EntryActionGroup } from "../../workbench/actions";
import MobileFileList from "./MobileFileList.vue";
import MobileTopbar from "./MobileTopbar.vue";
import MobileFileTools from "./MobileFileTools.vue";
import MobileEmptyFolder from "./MobileEmptyFolder.vue";

const props = defineProps<{ allowed?: SafActions; folder: DirectorySummary; busy: boolean }>();
const emit = defineEmits<{
  back: [];
  openFolder: [folder: DirectorySummary];
  openDocument: [document: DocumentSummary];
  action: [target: EntryTarget, group?: EntryActionGroup];
  create: [target: EntryTarget, id: string];
}>();
const target = computed(() => directoryTarget(props.folder));
const hasFiles = computed(
  () => !!(props.folder.directories.length || props.folder.documents.length),
);
const parents = computed(() => props.folder.relPath.split("/").slice(0, -1));
</script>

<template>
  <MobileTopbar
    class="lore-folder-topbar"
    :title="folder.name"
    :parent-path="parents"
    back-label="返回上一级"
    @back="emit('back')"
  >
    <MobileFileTools
      :target="target"
      :allowed="allowed"
      :busy="busy"
      :has-files="hasFiles"
      @action="(entry, group) => emit('action', entry, group)"
    />
  </MobileTopbar>
  <main class="lore-mobile-page lore-library-page">
    <MobileFileList
      v-if="hasFiles"
      :entries="folder"
      :busy="busy"
      :allowed="allowed"
      @open-folder="emit('openFolder', $event)"
      @open-document="emit('openDocument', $event)"
      @action="emit('action', $event)"
    />
    <MobileEmptyFolder
      v-else
      :target="target"
      :allowed="allowed"
      :busy="busy"
      @create="emit('create', target, $event)"
    />
  </main>
</template>
