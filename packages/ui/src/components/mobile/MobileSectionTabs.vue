<script setup lang="ts" generic="T extends string">
import { nextTick } from "vue";

import { isImeComposing } from "../../ime";

const props = defineProps<{
  prefix: string;
  label: string;
  tabs: readonly { id: T; label: string }[];
}>();
const selected = defineModel<T>({ required: true });

function onTabKey(event: KeyboardEvent): void {
  if (isImeComposing(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return;
  const tabs = props.tabs;
  let index = tabs.findIndex((tab) => tab.id === selected.value);
  if (event.key === "Home") index = 0;
  else if (event.key === "End") index = tabs.length - 1;
  else if (event.key === "ArrowLeft") index = (index + tabs.length - 1) % tabs.length;
  else if (event.key === "ArrowRight") index = (index + 1) % tabs.length;
  else return;
  const tab = tabs[index];
  if (!tab) return;
  event.preventDefault();
  selected.value = tab.id;
  void nextTick(() => document.getElementById(props.prefix + "-" + tab.id + "-tab")?.focus());
}
</script>

<template>
  <div class="lore-library-tabs" role="tablist" :aria-label="label" @keydown="onTabKey">
    <button
      v-for="tab in tabs"
      :id="prefix + '-' + tab.id + '-tab'"
      :key="tab.id"
      type="button"
      role="tab"
      :aria-selected="selected === tab.id"
      :aria-controls="prefix + '-' + tab.id"
      :tabindex="selected === tab.id ? 0 : -1"
      @click="selected = tab.id"
    >
      {{ tab.label }}
    </button>
  </div>
</template>
