<script setup lang="ts">
import { shallowRef, watch } from "vue";
import type { ChapterSummary, DocumentSummary } from "@loreapp/host";

import { isImeComposing } from "../../ime";
import { getWorkbenchRuntime } from "../../runtime";
import { chapterTarget, documentTarget, type EntryTarget } from "../../workbench/actions";
import EntryMenu from "./EntryMenu.vue";
import UiIcon from "../ui/UiIcon.vue";

type Leaf = ChapterSummary | DocumentSummary;
const { activeId } = getWorkbenchRuntime().workbench;
const props = defineProps<{ kind: "document" | "chapter"; entries: readonly Leaf[] }>();
const emit = defineEmits<{
  open: [entry: Leaf];
  action: [target: EntryTarget, actionId: string];
}>();
// Keep every row focusable and searchable without mounting thousands of inactive menus.
const menu = shallowRef<{ anchor: HTMLButtonElement; target: EntryTarget } | null>(null);
function showMenu(event: MouseEvent | KeyboardEvent, entry: Leaf) {
  if (event instanceof KeyboardEvent) {
    if (isImeComposing(event) || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    event.preventDefault();
  }
  const anchor = event.currentTarget;
  if (!(anchor instanceof HTMLButtonElement)) return;
  if (menu.value?.anchor === anchor) {
    menu.value = null;
    return;
  }
  const target = props.kind === "chapter" ? chapterTarget(entry) : documentTarget(entry);
  menu.value = { anchor, target };
}
watch(
  () => props.entries,
  () => {
    menu.value = null;
  },
);
function forwardAction(target: EntryTarget, actionId: string): void {
  emit("action", target, actionId);
}
</script>

<template>
  <li
    v-for="entry in entries"
    :key="entry.relPath"
    class="lore-tree-row"
    :class="{ 'lore-tree-doc': kind === 'document' }"
  >
    <button
      type="button"
      class="lore-tree-main"
      :class="[
        kind === 'chapter' ? 'lore-chapter-item' : 'lore-document-item',
        { active: activeId === entry.relPath },
      ]"
      :aria-current="activeId === entry.relPath ? 'page' : undefined"
      :title="entry.fileName"
      :data-path="entry.relPath"
      @click="emit('open', entry)"
    >
      <template v-if="kind === 'document'">
        <span class="lore-tree-twisty" aria-hidden="true"></span>
        <UiIcon class="lore-tree-icon" name="file-text" :size="18" />
      </template>
      <span class="lore-tree-label">{{ entry.title }}</span>
    </button>
    <span class="ui-menu-anchor">
      <button
        type="button"
        class="ui-icon-button ui-icon-button--sm"
        :class="{ 'is-active': menu?.target.relPath === entry.relPath }"
        :aria-label="'更多操作：' + entry.title"
        :title="'更多操作：' + entry.title"
        aria-haspopup="menu"
        :aria-expanded="menu?.target.relPath === entry.relPath"
        @click="showMenu($event, entry)"
        @keydown="showMenu($event, entry)"
      >
        <UiIcon name="more-horizontal" :size="16" />
      </button>
    </span>
  </li>
  <EntryMenu
    v-if="menu"
    :key="menu.target.relPath"
    :anchor="menu.anchor"
    :target="menu.target"
    @close="menu = null"
    @action="forwardAction"
  />
</template>
