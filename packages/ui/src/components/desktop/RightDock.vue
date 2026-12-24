<script setup lang="ts">
import { computed } from "vue";

import type { SlotEntry } from "@loreapp/mod-api";

import { getWorkbenchRuntime } from "../../runtime";
import { panelView } from "../../workbench/panels";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = withDefaults(
  defineProps<{
    entries: readonly SlotEntry[];
    activePanel: string | null;
    mode?: "docked" | "rail" | "overlay";
    panelWidth?: number;
    tabId?: string | null;
  }>(),
  { mode: "docked", panelWidth: 320, tabId: null },
);

const emit = defineEmits<{ select: [id: string]; close: [] }>();

const runtime = getWorkbenchRuntime();
const { SlotKeyed } = runtime.slots;

const panels = computed(() => props.entries.map(panelView));
const activeEntry = computed(
  () => panels.value.find((panel) => panel.id === props.activePanel) ?? null,
);
const activeTitle = computed(() => activeEntry.value?.title ?? "");
const slotProps = computed(() => ({
  shell: "desktop" as const,
  tabId: props.tabId,
}));
</script>

<template>
  <aside
    v-if="mode === 'overlay' && activeEntry"
    class="lore-right-overlay"
    :style="{ width: `${panelWidth}px` }"
    aria-label="辅助面板"
  >
    <section class="lore-right-panel" :aria-label="activeTitle">
      <header class="lore-right-panel-header">
        <span class="lore-right-panel-title">{{ activeTitle }}</span>
        <UiIconButton label="关闭面板" title="关闭面板" size="sm" @click="emit('close')">
          <UiIcon name="x" :size="15" />
        </UiIconButton>
      </header>
      <div class="lore-right-panel-body">
        <SlotKeyed name="app.panels" :entry-key="activeEntry.id" :slot-props="slotProps" />
      </div>
    </section>
  </aside>

  <aside
    v-else-if="entries.length > 0"
    class="lore-rightbar"
    :class="{ 'lore-rightbar--docked': mode === 'docked' }"
    aria-label="辅助面板"
  >
    <section
      v-if="mode === 'docked' && activeEntry"
      class="lore-right-panel"
      :style="{ width: `${panelWidth}px` }"
      :aria-label="activeTitle"
    >
      <header class="lore-right-panel-header">
        <span class="lore-right-panel-title">{{ activeTitle }}</span>
        <UiIconButton label="关闭面板" title="关闭面板" size="sm" @click="emit('close')">
          <UiIcon name="x" :size="15" />
        </UiIconButton>
      </header>
      <div class="lore-right-panel-body">
        <SlotKeyed name="app.panels" :entry-key="activeEntry.id" :slot-props="slotProps" />
      </div>
    </section>
    <nav class="lore-right-toolbar" aria-label="辅助面板入口">
      <button
        v-for="panel in panels"
        :key="panel.id"
        type="button"
        class="lore-right-tab"
        :data-panel-id="panel.id"
        :class="{ active: mode !== 'overlay' && activePanel === panel.id }"
        :aria-pressed="mode !== 'overlay' && activePanel === panel.id"
        :title="panel.title"
        :aria-label="panel.title"
        @click="emit('select', panel.id)"
      >
        <span class="lore-right-tab-icon" aria-hidden="true">
          <UiIcon
            v-if="panel.iconName || !panel.glyph"
            :name="panel.iconName ?? 'panel-right'"
            :size="19"
          />
          <template v-else>{{ panel.glyph }}</template>
        </span>
        <span class="lore-right-tab-label">{{ panel.title }}</span>
      </button>
    </nav>
  </aside>
</template>
