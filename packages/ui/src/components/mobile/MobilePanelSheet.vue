<script setup lang="ts">
import { computed } from "vue";

import type { SlotEntry } from "@loreapp/mod-api";

import { getWorkbenchRuntime } from "../../runtime";
import { panelView } from "../../workbench/panels";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSheet from "../ui/UiSheet.vue";

const props = defineProps<{
  entries: readonly SlotEntry[];
  activePanel: string | null;
  activeTabId: string | null;
}>();

const emit = defineEmits<{ select: [id: string]; close: [] }>();

const runtime = getWorkbenchRuntime();
const { SlotKeyed } = runtime.slots;

const panels = computed(() => props.entries.map(panelView));

const slotProps = computed(() => ({ shell: "mobile" as const, tabId: props.activeTabId }));
</script>

<template>
  <UiSheet label="辅助面板" @close="emit('close')">
    <div class="lore-mobile-sheet-header">
      <strong>辅助面板</strong>
      <UiIconButton label="关闭辅助面板" title="关闭辅助面板" @click="emit('close')">
        <UiIcon name="x" :size="18" />
      </UiIconButton>
    </div>
    <div class="lore-mobile-panel-tabs">
      <button
        v-for="panel in panels"
        :key="panel.id"
        type="button"
        class="lore-mobile-panel-tab"
        :class="{ active: activePanel === panel.id }"
        :aria-pressed="activePanel === panel.id"
        @click="emit('select', panel.id)"
      >
        <UiIcon v-if="panel.iconName" :name="panel.iconName" :size="16" />
        <span v-else aria-hidden="true">{{ panel.glyph ?? "◆" }}</span>
        {{ panel.title }}
      </button>
    </div>
    <div v-if="activePanel" class="lore-mobile-panel-content">
      <SlotKeyed name="app.panels" :entry-key="activePanel" :slot-props="slotProps" />
    </div>
  </UiSheet>
</template>
