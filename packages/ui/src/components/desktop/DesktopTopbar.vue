<script setup lang="ts">
import { getWorkbenchRuntime } from "../../runtime";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

withDefaults(defineProps<{ leftCollapsed?: boolean; recoveryDisabled?: boolean }>(), {
  leftCollapsed: false,
  recoveryDisabled: false,
});
const emit = defineEmits<{ expandSidebar: []; recovery: [] }>();

const runtime = getWorkbenchRuntime();
const { SlotList } = runtime.slots;
const { search } = runtime.workbench;
const { nav } = search;
const platform = navigator.userAgent;
</script>

<template>
  <header class="lore-topbar">
    <div class="lore-brand">
      <span class="lore-brand-mark" aria-hidden="true">
        <UiIcon name="book-filled" :size="15" />
      </span>
      <span class="lore-brand-name">Lore</span>
    </div>
    <UiIconButton
      v-if="leftCollapsed"
      label="展开侧栏"
      title="展开侧栏"
      size="sm"
      @click="emit('expandSidebar')"
    >
      <UiIcon name="panel-left-open" :size="17" />
    </UiIconButton>
    <div class="lore-topbar-spacer" />
    <div class="lore-navigation-tools">
      <UiIconButton
        size="sm"
        label="导航后退"
        :disabled="!nav.canBack.value || nav.moving.value"
        @click="nav.travel('back')"
        ><UiIcon name="arrow-left" :size="17"
      /></UiIconButton>
      <UiIconButton
        size="sm"
        label="导航前进"
        :disabled="!nav.canForward.value || nav.moving.value"
        @click="nav.travel('forward')"
        ><UiIcon name="arrow-right" :size="17"
      /></UiIconButton>
      <button
        type="button"
        class="lore-jump-trigger"
        aria-label="快速跳转"
        aria-keyshortcuts="Meta+P Control+P"
        :disabled="!search.canUse.value"
        @click="search.open('jump')"
      >
        <UiIcon name="search" :size="15" /><span>快速跳转</span
        ><kbd>{{ /Mac/.test(platform) ? "⌘ P" : "Ctrl P" }}</kbd>
      </button>
      <button
        class="lore-link-button"
        type="button"
        v-if="nav.origin.value?.file"
        @click="search.original"
      >
        回到原稿
      </button>
    </div>
    <div class="lore-topbar-spacer" />
    <UiIconButton label="书库恢复" size="sm" :disabled="recoveryDisabled" @click="emit('recovery')"
      ><UiIcon name="rotate-ccw" :size="17"
    /></UiIconButton>
    <SlotList name="shell.topbar.actions" :slot-props="{ shell: 'desktop' }" />
  </header>
</template>
