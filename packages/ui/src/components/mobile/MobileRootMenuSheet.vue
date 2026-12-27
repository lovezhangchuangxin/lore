<script setup lang="ts">
import { computed } from "vue";

import type { SafActions } from "@loreapp/host";

import { getWorkbenchRuntime } from "../../runtime";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSheet from "../ui/UiSheet.vue";

const props = defineProps<{
  menu: "create" | "more";
  allowed?: SafActions;
  busy: boolean;
  hasPanels: boolean;
  hasLocalRecovery: boolean;
}>();
const emit = defineEmits<{
  chooseVault: [];
  openLocalRecovery: [];
  togglePanel: [];
  newBook: [];
  newDocument: [];
  newDirectory: [];
  importBook: [];
  importDocument: [];
  close: [];
}>();
const { SlotList } = getWorkbenchRuntime().slots;
const title = computed(() =>
  props.menu === "more" ? "书库更多操作" : props.allowed ? "新建" : "新建或导入",
);
</script>

<template>
  <UiSheet :label="title" @close="emit('close')">
    <div class="lore-mobile-sheet-header lore-library-menu-header">
      <strong>{{ menu === "more" ? "更多操作" : title }}</strong>
      <UiIconButton
        :label="menu === 'more' ? '关闭更多操作' : '关闭新建菜单'"
        @click="emit('close')"
      >
        <UiIcon name="x" :size="18" />
      </UiIconButton>
    </div>
    <div v-if="menu === 'more'" class="lore-action-list lore-mobile-action-list">
      <button
        type="button"
        class="lore-action-item"
        :disabled="busy"
        @click="
          emit('close');
          emit('chooseVault');
        "
      >
        <UiIcon name="folder-open" :size="18" />
        <span>切换书库</span>
      </button>
      <button
        type="button"
        class="lore-action-item"
        @click="
          emit('close');
          emit('openLocalRecovery');
        "
      >
        <UiIcon name="rotate-ccw" :size="18" />
        <span>{{ hasLocalRecovery ? "本机恢复中心" : "书库恢复" }}</span>
      </button>
      <button
        v-if="hasPanels"
        type="button"
        class="lore-action-item"
        @click="
          emit('close');
          emit('togglePanel');
        "
      >
        <UiIcon name="panel-right" :size="18" />
        <span>辅助面板</span>
      </button>
      <div class="lore-library-mod-actions">
        <SlotList name="shell.topbar.actions" :slot-props="{ shell: 'mobile' }" />
      </div>
    </div>
    <div v-else class="lore-action-list lore-mobile-action-list">
      <button v-if="!allowed" type="button" class="lore-action-item" @click="emit('newBook')">
        <UiIcon name="book-plus" :size="18" />
        <span>新建书</span>
      </button>
      <button
        v-if="!allowed || allowed['']?.includes('new-document')"
        type="button"
        class="lore-action-item"
        @click="emit('newDocument')"
      >
        <UiIcon name="file-plus" :size="18" />
        <span>新建文档</span>
      </button>
      <button
        v-if="!allowed || allowed['']?.includes('new-directory')"
        type="button"
        class="lore-action-item"
        @click="emit('newDirectory')"
      >
        <UiIcon name="folder-plus" :size="18" />
        <span>新建目录</span>
      </button>
      <button
        v-if="!allowed"
        type="button"
        class="lore-action-item lore-library-import"
        @click="emit('importBook')"
      >
        <UiIcon name="upload" :size="18" />
        <span>导入 TXT 为书</span>
      </button>
      <button
        v-if="!allowed"
        type="button"
        class="lore-action-item"
        @click="emit('importDocument')"
      >
        <UiIcon name="upload" :size="18" />
        <span>导入 TXT / Markdown 为文档</span>
      </button>
    </div>
  </UiSheet>
</template>
