<script setup lang="ts">
import { computed, nextTick, ref, watch, onMounted } from "vue";
import type { SearchGroup, SearchHit } from "@loreapp/host";
import { getWorkbenchRuntime } from "../../runtime";
import { isImeComposing } from "../../ime";
import { useModalFocus } from "../modal-focus";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = defineProps<{ shell: "desktop" | "mobile"; tabId: string | null }>();
const {
  workbench: { search },
  editorCore,
} = getWorkbenchRuntime();
const { query, matchCase, earlier, nav, content, returning, extensions } = search;
const { sources, provider, rows: suggestions } = extensions;
const {
  scope,
  kind,
  reverse,
  containers,
  progress,
  page,
  searching,
  more,
  selected,
  expanded,
  index,
  boundary,
} = content;
const input = ref<HTMLInputElement | null>(null),
  list = ref<HTMLDivElement | null>(null);
const composing = ref(false);
const root = ref<HTMLElement | null>(null);
if (props.shell === "mobile") useModalFocus(root, close);
const failure = computed(() => content.error.value || index.error.value);
const partial = computed(() => progress.value.ready < progress.value.total || !!failure.value);
const visible = (group: SearchGroup) =>
  expanded.value.has(group.path) ? group.hits : group.hits.slice(0, 2);
const rows = computed(() =>
  page.value.groups.flatMap((group) =>
    visible(group).map((hit) => ({ group, hit, key: content.key(group, hit) })),
  ),
);
const rowIndex = computed(() => rows.value.findIndex((row) => row.key === selected.value));
const title = (path: string) =>
  nav.titles.value.get(path) || nav.paths.value.get(path)?.title || path;
const icons = { chapter: "article", document: "file-text" } as const;
const fileIcon = (path: string) =>
  icons[nav.paths.value.get(path)?.kind === "chapter" ? "chapter" : "document"];
function snippet(text: string, before = false) {
  const points = Array.from(text);
  return (before ? points.slice(-28) : points.slice(0, 28)).join("");
}
function caption(group: SearchGroup, hit: SearchHit) {
  return "打开 " + title(group.path) + " 第 " + hit.paragraph + " 段，" + hit.matched;
}
async function focus() {
  await nextTick();
  input.value?.focus();
  input.value?.select();
}
function close() {
  if (composing.value) return;
  search.closeResults();
  if (props.shell === "desktop") editorCore.focus();
}
function choose(group: SearchGroup, hit: SearchHit) {
  if (composing.value) return;
  void content.visit(group, hit);
}
function keydown(event: KeyboardEvent) {
  if (isImeComposing(event) || composing.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close();
    return;
  }
  if (event.target !== input.value) return;
  if (provider.value) {
    if (event.key === "Enter" && suggestions.value[0]) {
      event.preventDefault();
      void extensions.choose(suggestions.value[0]);
    }
    return;
  }
  if (!rows.value.length) return;
  if (event.key === "Enter") {
    event.preventDefault();
    const row = rows.value[selected.value ? rowIndex.value : 0];
    if (row && !searching.value) choose(row.group, row.hit);
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const at = Math.min(
    rows.value.length - 1,
    Math.max(0, rowIndex.value + (event.key === "ArrowDown" ? 1 : -1)),
  );
  selected.value = rows.value[at]!.key;
  void nextTick(() =>
    list.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" }),
  );
}
watch(search.focusRequest, focus);
watch(content.scroll, (y) => {
  if (y === 0 && list.value) list.value.scrollTop = 0;
});
onMounted(() => {
  if (returning.value === "results") {
    if (list.value) {
      list.value.scrollTop = content.scroll.value;
      list.value.focus({ preventScroll: true });
    }
  } else void focus();
});
</script>

<template>
  <section
    ref="root"
    class="lore-content-search"
    :class="{ 'lore-content-search--page': shell === 'mobile' }"
    :role="shell === 'mobile' ? 'dialog' : 'search'"
    :aria-modal="shell === 'mobile' ? true : undefined"
    :aria-label="earlier ? '查前文' : '搜索内容'"
    @keydown="keydown"
  >
    <div v-if="shell === 'mobile'" class="lore-results-header">
      <UiIconButton label="退出搜索" @click="close"
        ><UiIcon name="chevron-left" :size="22"
      /></UiIconButton>
      <strong>{{ earlier ? "查前文" : "搜索内容" }}</strong>
      <button
        v-if="returning === 'results' && nav.origin.value?.file"
        type="button"
        class="lore-link-button"
        @click="search.original"
      >
        回到原稿
      </button>
    </div>
    <div class="lore-results-form">
      <div class="lore-search-field">
        <UiIcon name="search" :size="16" />
        <input
          ref="input"
          :data-autofocus="returning === 'results' ? undefined : ''"
          v-model="query"
          :placeholder="earlier ? '搜索前文' : '输入要查找的文字'"
          aria-label="搜索关键词"
          autocomplete="off"
          spellcheck="false"
          @compositionstart="composing = true"
          @compositionend="composing = false"
        />
        <UiIconButton
          v-if="query"
          label="清空检索词"
          size="sm"
          @click="
            query = '';
            focus();
          "
          ><UiIcon name="x" :size="14"
        /></UiIconButton>
        <button
          v-if="!provider"
          type="button"
          class="lore-case"
          aria-label="区分大小写"
          title="区分大小写"
          :aria-pressed="matchCase"
          @click="matchCase = !matchCase"
        >
          Aa
        </button>
      </div>
      <div v-if="!earlier && sources.length" class="lore-search-options">
        <select v-model="provider" aria-label="搜索来源">
          <option value="">正文和资料</option>
          <option v-for="s in sources" :value="s.id" :key="s.id">{{ s.title }}</option>
        </select>
      </div>
      <div v-if="provider" class="lore-search-status" role="status">
        {{
          extensions.error.value ||
          (extensions.pending.value
            ? "正在搜索…"
            : query
              ? suggestions.length + " 条扩展结果"
              : "输入检索词")
        }}
      </div>
      <template v-else>
        <template v-if="earlier">
          <div class="lore-earlier-anchor" :title="boundary?.path">
            <UiIcon name="book-open" :size="15" /><span
              >查前文 · {{ boundary?.path && title(boundary.path) }}</span
            ><small>起点在第 {{ boundary?.paragraph }} 段</small>
          </div>
          <div class="lore-search-tabs" role="group" aria-label="前文顺序">
            <button type="button" :aria-pressed="reverse" @click="reverse = true">最近提到</button>
            <button type="button" :aria-pressed="!reverse" @click="reverse = false">
              最早提到
            </button>
            <button type="button" class="lore-link-button" @click="content.leaveEarlier">
              搜索本书
            </button>
          </div>
        </template>
        <template v-else>
          <div class="lore-search-options">
            <select v-model="scope" aria-label="搜索范围">
              <option value="">全库</option>
              <option v-for="c in containers" :key="c.path" :value="c.path">
                {{ c.kind === "book" ? "书 · " : c.kind === "volume" ? "卷 · " : "目录 · "
                }}{{ c.path }}
              </option>
            </select>
            <select v-model="kind" aria-label="文件类型">
              <option value="all">全部类型</option>
              <option value="chapter">仅正文</option>
              <option value="document">仅资料</option>
            </select>
          </div>
        </template>
        <div v-if="nav.mode.value" class="lore-search-related">
          <button type="button" class="lore-link-button" @click="search.open('find', query)">
            篇内查找
          </button>
          <button
            v-if="!earlier && nav.context.value?.kind === 'chapter'"
            type="button"
            class="lore-link-button"
            @click="search.open('earlier', query || undefined)"
          >
            查前文
          </button>
        </div>
        <div v-if="index.warning.value" class="lore-search-warning">{{ index.warning.value }}</div>
        <div v-if="failure || progress.failed" role="alert" class="lore-search-warning">
          <span v-if="progress.failed">{{ progress.failed }} 个文件未能读取。 </span>{{ failure }}
          <button type="button" class="lore-link-button" @click="content.retry">重试</button>
        </div>
        <div class="lore-search-status" role="status">
          <span v-if="query && page.total"
            >{{ partial ? "部分结果 · " : "" }}{{ page.total }} 处 ·
            {{ page.fileCount }} 个文件</span
          >
          <span v-else-if="searching">正在搜索…</span>
          <span v-else-if="partial">{{
            index.building.value ? "正在建立索引" : "搜索未完成"
          }}</span>
          <span v-else-if="query">没有匹配的内容</span>
          <span v-else>可搜索 {{ progress.ready }} 个文件</span>
          <span v-if="partial">{{ progress.ready }} / {{ progress.total }}</span>
        </div>
      </template>
    </div>
    <div
      ref="list"
      :data-autofocus="returning === 'results' ? '' : undefined"
      class="lore-search-list"
      tabindex="-1"
      aria-label="搜索结果"
      @scroll="content.scroll.value = list?.scrollTop ?? 0"
    >
      <div v-if="provider" class="lore-search-group">
        <button
          v-for="(row, i) in suggestions"
          :key="i"
          type="button"
          class="lore-search-result"
          @click="extensions.choose(row)"
        >
          <span>{{ row.label }} · {{ row.match.path }}</span
          ><span
            >{{ row.match.before }}<mark>{{ row.match.matched }}</mark>{{ row.match.after }}</span
          >
        </button>
      </div>
      <div v-else-if="!query && !partial" class="lore-search-empty">
        {{ earlier ? "只搜索当前起点之前的正文。" : "可以输入单字、词语或一句话。" }}
      </div>
      <article
        v-for="group in page.groups"
        :key="group.path"
        class="lore-search-group"
        :aria-label="group.path"
      >
        <div class="lore-search-group-title">
          <UiIcon :name="fileIcon(group.path)" :size="16" /><strong>{{ title(group.path) }}</strong
          ><span v-if="content.versions.value.has(group.path)">{{
            content.versions.value.get(group.path)
          }}</span>
          <span>{{ group.count }} 处</span>
        </div>
        <small :title="group.path">{{ group.path }}</small>
        <button
          v-for="hit in visible(group)"
          :key="hit.offset"
          type="button"
          class="lore-search-result"
          :class="{ 'is-expanded': expanded.has(group.path) }"
          :aria-current="content.key(group, hit) === selected"
          :aria-label="caption(group, hit)"
          @click="choose(group, hit)"
        >
          <span>第 {{ hit.paragraph }} 段</span>
          <span
            >{{ expanded.has(group.path) ? hit.before : snippet(hit.before, true)
            }}<mark>{{ hit.matched }}</mark
            >{{ expanded.has(group.path) ? hit.after : snippet(hit.after) }}</span
          >
        </button>
        <div class="lore-search-related">
          <button
            type="button"
            class="lore-link-button"
            :disabled="more || !!content.loadingGroup.value"
            @click="
              expanded.has(group.path) ? content.collapse(group) : content.detail(group, false)
            "
          >
            {{ expanded.has(group.path) ? "收起上下文" : "展开上下文" }}
          </button>
          <button
            v-if="expanded.has(group.path) && group.count > group.hits.length"
            type="button"
            class="lore-link-button"
            :disabled="more || !!content.loadingGroup.value"
            @click="content.detail(group, true)"
          >
            更多命中
          </button>
        </div>
      </article>
      <button
        v-if="page.fileCount > page.groups.length"
        class="lore-link-button lore-search-more"
        type="button"
        :disabled="more || searching || !!content.loadingGroup.value"
        @click="content.loadMore"
      >
        {{ more ? "正在加载…" : "加载更多文件" }}
      </button>
    </div>
  </section>
</template>
