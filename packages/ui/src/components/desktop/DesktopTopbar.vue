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
    <UiIconButton label="书库恢复" size="sm" :disabled="recoveryDisabled" @click="emit('recovery')"
      ><UiIcon name="rotate-ccw" :size="17"
    /></UiIconButton>
    <SlotList name="shell.topbar.actions" :slot-props="{ shell: 'desktop' }" />
  </header>
</template>
