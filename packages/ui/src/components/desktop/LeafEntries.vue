<script setup lang="ts">
import { nextTick, onBeforeUnmount, shallowRef, watch } from "vue";
import type { ChapterSummary, DocumentSummary } from "@loreapp/host";

import { isImeComposing } from "../../ime";
import { getWorkbenchRuntime } from "../../runtime";
import { chapterTarget, documentTarget, type EntryTarget } from "../../workbench/actions";
import EntryMenu from "./EntryMenu.vue";
import UiIcon from "../ui/UiIcon.vue";

type Leaf = ChapterSummary | DocumentSummary;
const { activeId, entryActionsDisabled } = getWorkbenchRuntime().workbench;
const props = defineProps<{ kind: "document" | "chapter"; entries: readonly Leaf[] }>();
const emit = defineEmits<{
  open: [entry: Leaf];
  action: [target: EntryTarget, actionId: string];
}>();
// Keep every row focusable and searchable without mounting thousands of inactive menus.
const menu = shallowRef<{
  anchor: HTMLButtonElement;
  target: EntryTarget;
  entryKey: string;
} | null>(null);
function showMenu(event: MouseEvent | KeyboardEvent, entry: Leaf) {
  if (entryActionsDisabled.value) return;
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
  menu.value = { anchor, target, entryKey: entry.entryKey };
}

function restoreRowFocus(anchor: HTMLButtonElement) {
  const row = anchor.closest("li");
  const sidebar = anchor.closest(".lore-sidebar");
  const nearby = [
    row?.nextElementSibling,
    row?.previousElementSibling,
    row?.parentElement?.closest("li"),
  ];
  void nextTick(() => {
    if (document.activeElement !== document.body || !sidebar?.isConnected) return;
    const neighbor = nearby.find((node) => node?.isConnected);
    const fallback =
      neighbor?.querySelector<HTMLElement>(".lore-tree-main") ??
      sidebar.querySelector<HTMLElement>(".lore-sidebar-toolbar button:enabled");
    (anchor.isConnected ? anchor : fallback)?.focus();
  });
}

watch(
  () => props.entries,
  (entries) => {
    if (!menu.value) return;
    const { anchor, target, entryKey } = menu.value;
    const current = entries.find((entry) => entry.relPath === target.relPath);
    if (current?.entryKey === entryKey && current.title === target.title) return;

    // A rescan replaced or removed this file. Never act on the replacement.
    restoreRowFocus(anchor);
    menu.value = null;
  },
);
// Removing the last root document unmounts the entire tree before the watcher runs.
onBeforeUnmount(() => {
  if (menu.value) restoreRowFocus(menu.value.anchor);
});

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
        :disabled="entryActionsDisabled"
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
