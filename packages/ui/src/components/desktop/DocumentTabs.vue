<script setup lang="ts">
import { nextTick, ref, watch } from "vue";

import UiIcon from "../ui/UiIcon.vue";

export interface DocumentTabItem {
  readonly id: string;
  readonly title: string;
  readonly kind: "chapter" | "document";
  readonly hasUnsaved: boolean;
}

const props = defineProps<{
  tabs: readonly DocumentTabItem[];
  activeId: string | null;
}>();

const emit = defineEmits<{
  activate: [id: string];
  close: [id: string];
}>();

const strip = ref<HTMLElement | null>(null);
const activeEl = ref<HTMLElement | null>(null);

function setActiveEl(el: unknown, id: string): void {
  if (id === props.activeId && el instanceof HTMLElement) {
    activeEl.value = el;
  }
}

function revealActive(): void {
  const el = activeEl.value;
  const container = strip.value;
  if (!el || !container) return;
  const reduceMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const behavior: ScrollBehavior = reduceMotion ? "auto" : "smooth";
  const elLeft = el.offsetLeft;
  const elRight = elLeft + el.offsetWidth;
  const viewLeft = container.scrollLeft;
  const viewRight = viewLeft + container.clientWidth;
  if (elLeft < viewLeft) {
    container.scrollTo({ left: Math.max(0, elLeft - 8), behavior });
  } else if (elRight > viewRight) {
    container.scrollTo({
      left: elRight - container.clientWidth + 8,
      behavior,
    });
  }
}

function focusTab(id: string): void {
  void nextTick(() => {
    const target = Array.from(
      strip.value?.querySelectorAll<HTMLElement>('[role="tab"][data-tab-id]') ?? [],
    ).find((el) => el.dataset.tabId === id);
    target?.focus();
  });
}

function onTabsWheel(event: WheelEvent): void {
  const container = strip.value;
  if (!container || container.scrollWidth <= container.clientWidth) return;
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  if (delta === 0) return;
  event.preventDefault();
  container.scrollLeft += delta;
}

function onTabKeydown(event: KeyboardEvent, id: string): void {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    emit("activate", id);
    return;
  }
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  if (props.tabs.length === 0) return;
  event.preventDefault();
  const index = props.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  let next = index;
  if (event.key === "ArrowLeft") next = (index - 1 + props.tabs.length) % props.tabs.length;
  else if (event.key === "ArrowRight") next = (index + 1) % props.tabs.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = props.tabs.length - 1;
  const target = props.tabs[next];
  if (!target) return;
  emit("activate", target.id);
  focusTab(target.id);
}

watch(
  () => props.activeId,
  async () => {
    await nextTick();
    revealActive();
  },
  { flush: "post" },
);
</script>

<template>
  <div
    v-if="tabs.length > 0"
    ref="strip"
    class="lore-tabs"
    role="tablist"
    aria-label="已打开"
    @wheel="onTabsWheel"
  >
    <div
      v-for="tab in tabs"
      :key="tab.id"
      :ref="(el) => setActiveEl(el, tab.id)"
      class="lore-tab"
      :class="{ active: tab.id === activeId }"
    >
      <button
        type="button"
        class="lore-tab-main"
        role="tab"
        :aria-selected="tab.id === activeId"
        :aria-label="tab.title"
        aria-controls="lore-editor-panel"
        :tabindex="tab.id === activeId ? 0 : -1"
        :data-tab-id="tab.id"
        :title="tab.title"
        @click="emit('activate', tab.id)"
        @keydown="onTabKeydown($event, tab.id)"
        @auxclick.middle.prevent="emit('close', tab.id)"
      >
        <UiIcon
          class="lore-tab-icon"
          :name="tab.kind === 'chapter' ? 'notebook' : 'file-text'"
          :size="15"
        />
        <span class="lore-tab-title">{{ tab.title }}</span>
        <span
          v-if="tab.hasUnsaved"
          class="lore-dot"
          role="img"
          aria-label="有未保存的修改"
          title="有未保存的修改"
        />
      </button>
      <button
        type="button"
        class="lore-tab-close"
        :aria-label="`关闭 ${tab.title}`"
        :title="`关闭 ${tab.title}`"
        @click="emit('close', tab.id)"
      >
        <UiIcon name="x" :size="13" />
      </button>
    </div>
  </div>
</template>
