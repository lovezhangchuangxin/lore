<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { getWorkbenchRuntime } from "../../runtime";
import { isImeComposing } from "../../ime";
import UiIconButton from "../ui/UiIconButton.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiButton from "../ui/UiButton.vue";

const props = defineProps<{ tabId: string }>();
const { workbench, editorCore: editor } = getWorkbenchRuntime();
const { search, activeTab, contentRevision } = workbench;
const { query, matchCase, find, nav } = search;
const input = ref<HTMLInputElement | null>(null);
const replace = ref(false);
const insert = ref("");
const count = ref(0),
  at = ref(-1);
const notice = ref("");
const preview = shallowRef<ReturnType<typeof editor.find.prepare>>(null);
const composing = ref(false),
  locked = ref(true);
function updatePermission() {
  locked.value = editor.isReadOnly();
}
const unsubscribe = editor.onSelectionChange(updatePermission);
const editable = computed(
  () =>
    !locked.value &&
    nav.mode.value !== "reading" &&
    search.canUse.value &&
    !activeTab.value?.unconfirmed &&
    !activeTab.value?.conflict,
);
function display(result: { count: number; index: number } | null) {
  count.value = result?.count ?? 0;
  at.value = result?.index ?? -1;
}
function run(scroll = true) {
  preview.value = null;
  notice.value = "";
  if (!find.value || editor.getSelection()?.documentId !== props.tabId) return;
  lastSource = workbench.docFor(props.tabId);
  updatePermission();
  display(editor.find.start(query.value, matchCase.value, scroll));
}
function step(direction: 1 | -1) {
  if (composing.value) return;
  preview.value = null;
  const result = editor.find.step(direction);
  if (!result) {
    run();
    return;
  }
  display(result);
  notice.value = result.wrapped ? (direction === 1 ? "已回到第一处" : "已回到最后一处") : "";
}
function close() {
  find.value = false;
  if (!nav.mobile.value) editor.focus();
}
function onKey(event: KeyboardEvent) {
  if (isImeComposing(event) || composing.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (preview.value) preview.value = null;
    else close();
  } else if (event.key === "Enter" && event.target === input.value) {
    event.preventDefault();
    step(event.shiftKey ? -1 : 1);
  }
}
function replaceMatches(all: boolean) {
  if (!editable.value || composing.value || props.tabId !== workbench.activeId.value) return;
  const draft = preview.value;
  const plan = all && draft ? draft : editor.find.prepare(insert.value, all);
  if (!plan) {
    preview.value = null;
    notice.value = "内容或编辑权限已变化，请重新查找。";
    return;
  }
  if (!plan.count) {
    notice.value = "替换可能改变格式，请逐处核对或在源码中修改。";
    return;
  }
  if (all && !draft) {
    preview.value = plan;
    notice.value = "";
    return;
  }
  if (!plan.apply()) {
    preview.value = null;
    notice.value = "内容已变化，请重新查找。";
    return;
  }
  run(!all);
  notice.value =
    "已替换 " + plan.count + " 处" + (plan.skipped ? "，跳过 " + plan.skipped + " 处" : "");
}
let lastSource = "";
watch(
  [find, query, matchCase, nav.mode],
  () => {
    if (!find.value) {
      preview.value = null;
      replace.value = false;
      insert.value = "";
      return;
    }
    run();
  },
  { flush: "post", immediate: true },
);
watch(
  [search.focusRequest, find],
  async () => {
    if (!find.value) return;
    await nextTick();
    input.value?.focus();
    input.value?.select();
  },
  { immediate: true, flush: "post" },
);
watch(
  contentRevision,
  () => {
    if (!find.value) return;
    const next = workbench.docFor(props.tabId);
    if (next === lastSource) return;
    lastSource = next;
    if (!editor.isComposing()) run(false);
    else
      void editor.whenCompositionSettled().then(() => {
        if (find.value && lastSource === next) run(false);
      });
  },
  { flush: "post" },
);
watch([insert, editable, replace], () => {
  preview.value = null;
  notice.value = "";
});
onBeforeUnmount(() => {
  unsubscribe();
  if (find.value) editor.find.clear();
});
</script>

<template>
  <section
    v-if="find"
    class="lore-find"
    role="search"
    aria-label="篇内查找"
    @keydown="onKey"
    @compositionstart="composing = true"
    @compositionend="composing = false"
  >
    <div class="lore-find-row">
      <UiIconButton
        v-if="editable"
        label="展开替换"
        size="sm"
        :aria-expanded="replace"
        :active="replace"
        @click="replace = !replace"
        ><UiIcon :name="replace ? 'chevron-down' : 'chevron-right'" :size="16"
      /></UiIconButton>
      <div class="lore-search-field">
        <input
          ref="input"
          v-model="query"
          spellcheck="false"
          autocomplete="off"
          :placeholder="nav.mode.value === 'source' ? '查找源码' : '查找文字'"
          aria-label="查找文字"
        />
        <button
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
      <span class="lore-find-count" aria-live="polite">{{ at + 1 }} / {{ count }}</span>
      <UiIconButton label="上一处" size="sm" :disabled="!count" @click="step(-1)"
        ><UiIcon name="chevron-down" class="lore-find-up" :size="16"
      /></UiIconButton>
      <UiIconButton label="下一处" size="sm" :disabled="!count" @click="step(1)"
        ><UiIcon name="chevron-down" :size="16"
      /></UiIconButton>
      <UiIconButton label="关闭查找" size="sm" @click="close"
        ><UiIcon name="x" :size="16"
      /></UiIconButton>
    </div>
    <div v-if="replace && editable" class="lore-find-row">
      <div class="lore-search-field">
        <input
          v-model="insert"
          placeholder="替换为"
          aria-label="替换为"
          spellcheck="false"
          autocomplete="off"
        />
      </div>
      <UiButton
        size="sm"
        variant="ghost"
        :disabled="!count || composing"
        @click="replaceMatches(false)"
        >替换</UiButton
      >
      <UiButton
        size="sm"
        variant="ghost"
        :disabled="!count || composing"
        @click="replaceMatches(true)"
        >{{ preview ? "确认替换" : "全部替换" }}</UiButton
      >
    </div>
    <div class="lore-find-foot">
      <span v-if="preview" role="status"
        >将替换 {{ preview.count }} 处，跳过 {{ preview.skipped }} 处</span
      >
      <span v-else-if="notice" role="status">{{ notice }}</span>
      <span v-else-if="query && !count" role="status">没有匹配</span>
      <span v-else-if="!editable">只读</span>
      <span v-else>{{ nav.mode.value === "source" ? "源码" : "当前文件" }}</span>
      <button v-if="preview" class="lore-link-button" @click="preview = null">取消</button>
      <template v-else>
        <button
          v-if="nav.context.value?.kind === 'chapter'"
          type="button"
          class="lore-link-button"
          @click="search.open('earlier', query)"
        >
          查前文
        </button>
        <button type="button" class="lore-link-button" @click="search.open('search', query)">
          {{ nav.context.value?.book ? "搜索本书" : "搜索全库" }}
        </button>
      </template>
    </div>
  </section>
</template>
