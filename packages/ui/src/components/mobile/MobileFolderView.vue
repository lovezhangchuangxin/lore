<script setup lang="ts">
import { computed } from "vue";

import type { DirectorySummary, DocumentSummary, SafActions } from "@loreapp/host";

import { actionsFor, directoryTarget, type EntryTarget } from "../../workbench/actions";
import MobileFileList from "./MobileFileList.vue";
import MobileTopbar from "./MobileTopbar.vue";
import UiButton from "../ui/UiButton.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = defineProps<{ allowed?: SafActions; folder: DirectorySummary; busy: boolean }>();
const emit = defineEmits<{
  back: [];
  openFolder: [folder: DirectorySummary];
  openDocument: [document: DocumentSummary];
  action: [target: EntryTarget];
  create: [target: EntryTarget, id: string];
}>();
const target = computed(() => directoryTarget(props.folder));
const actions = computed(() => actionsFor(target.value, props.allowed));
const create = computed(() =>
  actions.value.find(({ id }) => id === "new-document" || id === "new-directory"),
);
</script>

<template>
  <MobileTopbar
    class="lore-folder-topbar"
    :title="folder.name"
    back-label="返回上一级"
    @back="emit('back')"
  >
    <UiIconButton
      v-if="actions.length"
      label="更多操作"
      :title="'更多操作：' + folder.name"
      @click="emit('action', target)"
    >
      <UiIcon name="more-horizontal" :size="23" />
    </UiIconButton>
  </MobileTopbar>
  <main class="lore-mobile-page lore-library-page">
    <MobileFileList
      v-if="folder.directories.length || folder.documents.length"
      :entries="folder"
      :allowed="allowed"
      @open-folder="emit('openFolder', $event)"
      @open-document="emit('openDocument', $event)"
      @action="emit('action', $event)"
    />
    <div v-else class="lore-library-empty">
      <p>空目录</p>
      <UiButton
        v-if="create"
        variant="primary"
        :disabled="busy"
        @click="emit('create', target, create.id)"
      >
        {{ create.label }}
      </UiButton>
    </div>
  </main>
</template>
