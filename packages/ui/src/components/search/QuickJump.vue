<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { displayPosition, projectText, type Heading } from "@loreapp/editor-kernel";
import { getWorkbenchRuntime } from "../../runtime";
import { isImeComposing } from "../../ime";
import { isFile, jumpMatches, type Destination } from "../../workbench/search/catalog";
import type { JumpMode } from "../../workbench/search/controller";
import { useModalFocus } from "../modal-focus";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const runtime = getWorkbenchRuntime();
const { search, docFor, contentRevision } = runtime.workbench;
const { nav, jump } = search;
const { context, mode } = nav;
// A shortcut may open the dialog before window reactivation restores the editor.
const returnToEditor = !nav.mobile.value && mode.value && document.activeElement === document.body;
const root = ref<HTMLElement | null>(null);
const field = ref<HTMLInputElement | null>(null);
const query = ref("");
const folder = ref<string>();
const cursor = ref(0);
const limit = ref(40);
const composing = ref(false);
const labels = { file: "文件", heading: "本篇标题", position: "目录位置" };
const icons = {
  book: "book-open",
  chapter: "article",
  volume: "layers",
  document: "file-text",
  folder: "folder",
} as const;
const placeholder = computed(() =>
  jump.value === "position"
    ? "输入目录位置，包含序章和番外"
    : jump.value === "heading"
      ? "输入小节标题"
      : "标题、路径或卷章，如 2/12",
);
const outline = computed(() => {
  const current = context.value;
  if (jump.value !== "heading" || !current || !isFile(current)) return [];
  // Only the open document needs parsing, even in a large library.
  void contentRevision.value;
  const projection = projectText(docFor(current.path), current.kind);
  const parents: Heading[] = [];
  return projection.headings.map((heading, index, all) => {
    while (parents.length && parents.at(-1)!.level >= heading.level) parents.pop();
    const parent = parents.at(-1)?.title;
    parents.push(heading);
    const from = displayPosition(projection, heading.to);
    const next = all[index + 1];
    const until = next ? displayPosition(projection, next.from) : projection.text.length;
    const preview = projection.text
      .slice(from, Math.min(from + 120, until))
      .trim()
      .split("\n", 1)[0];
    const hint = ["第 " + heading.line + " 行", parent, preview?.replace(/[\uD800-\uDBFF]$/, "")]
      .filter(Boolean)
      .join(" · ");
    return { entry: current, heading, hint };
  });
});
const rows = computed<{ entry: Destination; heading?: Heading; hint?: string }[]>(() => {
  if (jump.value === "heading")
    return outline.value.filter((row) =>
      row.heading.title.toLowerCase().includes(query.value.trim().toLowerCase()),
    );
  const recent = [...new Set([...nav.recent.value, ...nav.titles.value.keys()])];
  return jumpMatches(nav.entries.value, query.value, {
    current: context.value,
    recent,
    titles: nav.titles.value,
    folder: folder.value,
    ordinal: jump.value === "position",
  }).map((entry) => ({ entry }));
});
const page = computed(() => rows.value.slice(0, limit.value));
watch([jump, query, folder], () => {
  limit.value = 40;
  cursor.value = 0;
  root.value?.querySelector(".lore-jump-list")?.scrollTo(0, 0);
});
watch([rows, query, jump, folder], ([next, q, currentTab, dir], [prev, was, oldTab, oldDir]) => {
  if (q !== was || currentTab !== oldTab || dir !== oldDir) return;
  const old = prev[cursor.value];
  const at = old
    ? next.findIndex(
        (item) => item.entry.path === old.entry.path && item.heading?.from === old.heading?.from,
      )
    : -1;
  cursor.value = at >= 0 && at < limit.value ? at : 0;
});
function close() {
  if (composing.value) return;
  jump.value = null;
  if (returnToEditor) runtime.editorCore.focus();
}
useModalFocus(root, close);
function tab(value: JumpMode) {
  jump.value = value;
  query.value = "";
  folder.value = undefined;
  field.value?.focus();
}
function select(index: number) {
  if (composing.value || !search.canUse.value) return;
  const row = rows.value[index];
  if (!row) return;
  if (!isFile(row.entry)) {
    folder.value = row.entry.path;
    query.value = "";
    field.value?.focus();
    return;
  }
  void search.choose(row.entry, row.heading);
}
function onKey(event: KeyboardEvent) {
  if (isImeComposing(event) || composing.value) return;
  if (event.key === "Enter") {
    event.preventDefault();
    select(cursor.value);
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const count = rows.value.length;
  if (!count) return;
  cursor.value = Math.max(
    0,
    Math.min(count - 1, cursor.value + (event.key === "ArrowDown" ? 1 : -1)),
  );
  if (cursor.value >= limit.value) limit.value += 40;
  void nextTick(() =>
    root.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }),
  );
}
function more(event: Event) {
  const el = event.currentTarget as HTMLElement;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 100 && limit.value < rows.value.length)
    limit.value += 40;
}
</script>

<template>
  <div class="lore-jump-backdrop" @click.self="close">
    <section
      ref="root"
      role="dialog"
      aria-modal="true"
      aria-label="快速跳转"
      class="lore-jump"
      tabindex="-1"
    >
      <div class="lore-jump-input">
        <UiIcon name="search" :size="20" />
        <input
          ref="field"
          role="combobox"
          aria-label="跳转目标"
          aria-autocomplete="list"
          aria-controls="jump-results"
          :aria-expanded="true"
          :aria-activedescendant="page.length ? 'jump-item-' + cursor : undefined"
          data-autofocus
          :placeholder="placeholder"
          v-model="query"
          autocomplete="off"
          spellcheck="false"
          @keydown="onKey"
          @compositionstart="composing = true"
          @compositionend="composing = false"
        />
        <UiIconButton label="关闭快速跳转" size="sm" @click="close"
          ><UiIcon name="x"
        /></UiIconButton>
      </div>
      <div class="lore-search-tabs" role="group" aria-label="跳转方式">
        <template v-for="(title, key) in labels" :key="key">
          <button
            v-if="key === 'file' || (key === 'position' ? context?.book : mode)"
            type="button"
            :aria-pressed="jump === key"
            @click="tab(key)"
          >
            {{ title }}
          </button>
        </template>
        <span role="status">{{ rows.length }} 项</span>
      </div>
      <button
        v-if="folder"
        type="button"
        class="lore-jump-path lore-link-button"
        @click="tab('file')"
      >
        <UiIcon name="arrow-left" :size="15" /> {{ folder }}
      </button>
      <div
        id="jump-results"
        class="lore-jump-list"
        role="listbox"
        aria-label="跳转候选"
        @scroll="more"
      >
        <div
          v-for="({ entry, heading, hint }, index) in page"
          :key="entry.path + ':' + (heading?.from ?? '')"
          :id="'jump-item-' + index"
          class="lore-jump-row"
          role="option"
          :aria-selected="index === cursor"
          @pointermove="cursor = index"
          @mousedown.prevent
          @click="select(index)"
        >
          <UiIcon :name="heading ? 'list' : icons[entry.kind]" :size="18" />
          <div>
            <strong>{{ heading?.title || entry.title }}</strong>
            <small :title="hint ?? entry.path">{{ hint ?? entry.path }}</small>
          </div>
          <span v-if="jump === 'position'">第 {{ entry.position }} 项</span>
          <span v-else-if="heading">H{{ heading.level }}</span>
          <UiIcon v-else-if="!isFile(entry)" name="chevron-right" :size="16" />
          <span v-else-if="entry.path === context?.path">当前</span>
          <span v-else-if="nav.titles.value.has(entry.path)">已打开</span>
          <span v-else-if="nav.recent.value.includes(entry.path)">最近</span>
        </div>
        <div v-if="!page.length" class="lore-search-empty">
          {{ jump === "heading" && !outline.length ? "本篇没有小节标题" : "没有匹配的目标" }}
        </div>
      </div>
      <footer class="lore-jump-footer">
        <button
          class="lore-link-button"
          type="button"
          @click="
            search.open('search', query || undefined, 'file', !page.length && query ? '' : folder)
          "
        >
          {{ !page.length && query ? "搜索全库" : "搜索内容" }}
        </button>
        <button
          v-if="mode"
          class="lore-link-button"
          type="button"
          @click="search.open('find', query || undefined)"
        >
          篇内查找
        </button>
        <button
          v-if="mode && context?.kind === 'chapter'"
          class="lore-link-button"
          type="button"
          @click="search.open('earlier', query || undefined)"
        >
          查前文
        </button>
        <button
          v-if="nav.origin.value?.file"
          class="lore-link-button"
          type="button"
          @click="search.original"
        >
          回到原稿
        </button>
        <span v-else>↑ ↓ 选择　↵ 打开</span>
      </footer>
    </section>
  </div>
</template>
