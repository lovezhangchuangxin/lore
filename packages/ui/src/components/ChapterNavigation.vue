<script setup lang="ts">
import { computed } from "vue";

import { getWorkbenchRuntime } from "../runtime";
import { bookChapters, findBookForPath } from "../workbench/tree";
import UiIcon from "./ui/UiIcon.vue";
import UiIconButton from "./ui/UiIconButton.vue";

const { activeId, tree, busy, loading, selectChapter } = getWorkbenchRuntime().workbench;
const book = computed(() =>
  activeId.value ? findBookForPath(tree.value, activeId.value) : undefined,
);
const chapters = computed(() => (book.value ? bookChapters(book.value) : []));
const index = computed(() =>
  chapters.value.findIndex((chapter) => chapter.relPath === activeId.value),
);
const previous = computed(() => chapters.value[index.value - 1]);
const next = computed(() => chapters.value[index.value + 1]);
</script>

<template>
  <nav
    v-if="index >= 0 && chapters.length > 1"
    class="lore-chapter-navigation"
    aria-label="章节导航"
  >
    <UiIconButton
      size="sm"
      label="上一章"
      :title="previous && '上一章 · ' + previous.title"
      @mousedown.prevent
      :disabled="busy || loading || !previous"
      @click="previous && selectChapter(previous)"
    >
      <UiIcon name="chevron-left" :size="16" />
    </UiIconButton>
    <span>{{ index + 1 }} / {{ chapters.length }}</span>
    <UiIconButton
      size="sm"
      label="下一章"
      :title="next && '下一章 · ' + next.title"
      @mousedown.prevent
      :disabled="busy || loading || !next"
      @click="next && selectChapter(next)"
    >
      <UiIcon name="chevron-right" :size="16" />
    </UiIconButton>
  </nav>
</template>
