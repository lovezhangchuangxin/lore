<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";

import { customFontFamily, customFontLabel } from "../../workbench/fonts/custom-fonts";
import type { CustomFontEntry } from "../../workbench/fonts/custom-font-store";
import {
  isCustomFont,
  sameFont,
  typographyFontStack,
  type FontSelection,
  type TypographyFont,
} from "../../workbench/typography";
import { useChapterTypography } from "../../workbench/useChapterTypography";
import { useCustomFonts } from "../../workbench/useCustomFonts";
import { detectShellKind } from "../../platform";
import ConfirmDialog from "../ConfirmDialog.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const { typography, update } = useChapterTypography();
const store = useCustomFonts();
const { fonts: customFonts, adding } = store;
const group = ref<HTMLElement | null>(null);
// The mobile shell confirms from a bottom sheet, like its other dialogs.
const sheet = detectShellKind() === "mobile";
const removing = ref<CustomFontEntry | null>(null);

const presets: ReadonlyArray<{ value: TypographyFont; label: string }> = [
  { value: "wenkai", label: "霞鹜文楷" },
  { value: "serif", label: "宋体" },
  { value: "sans", label: "黑体" },
  { value: "kai", label: "楷体" },
];

function selected(selection: FontSelection): boolean {
  return sameFont(typography.value.fontFamily, selection);
}

const selectedId = computed(() => {
  const selection = typography.value.fontFamily;
  return isCustomFont(selection) ? selection.id : null;
});

// The glyph previews a custom font once it is registered; until then it shows
// the fallback the text itself uses.
function previewStack(font: CustomFontEntry): string {
  return font.state === "ready" ? customFontFamily(font.id) : typographyFontStack("wenkai");
}

function choose(font: CustomFontEntry): void {
  update({ fontFamily: { kind: "custom", id: font.id } });
  void store.ensureLoaded(font.id);
}

function add(): void {
  void store.add();
}

// The watcher below settles the selection and the focus once the copy is gone;
// a removal that fails leaves both as they were.
async function confirmRemove(): Promise<void> {
  const font = removing.value;
  removing.value = null;
  if (font) await store.remove(font.id);
}

// A notice belongs to the visit that caused it.
onBeforeUnmount(() => store.clearNotice());

// Removing the font in use drops the text back to the preset; the choice
// follows once the copy is really gone. The removed tile also takes its
// remove button, and with it the keyboard focus, away: hand it to a
// neighbouring tile or to the add button.
watch(
  customFonts,
  (fonts, before) => {
    const removed = before.find((font) => !fonts.some((other) => other.id === font.id));
    if (!removed) return;
    if (removed.id === selectedId.value) update({ fontFamily: "wenkai" });
    if (document.activeElement !== document.body) return;
    const tiles = group.value?.querySelectorAll<HTMLElement>(".lore-type-custom-select");
    const index = before.indexOf(removed);
    const next =
      tiles?.[index] ??
      tiles?.[index - 1] ??
      group.value?.querySelector<HTMLElement>(".lore-type-add-font");
    next?.focus({ preventScroll: true });
  },
  { flush: "post" },
);

const status = computed(() => {
  if (store.notice.value) return { text: store.notice.value, tone: store.noticeTone.value };
  const issue = store.issue.value;
  if (issue === "invalid")
    return {
      text: "无法识别已存的自定义字体列表，已保留原件；本次导入仅在当前会话生效。",
      tone: "warning" as const,
    };
  if (issue === "unavailable")
    return {
      text: "本机暂时无法保存自定义字体列表；本次导入仅在当前会话生效。",
      tone: "warning" as const,
    };
  const loading = customFonts.value.find(
    (font) => font.state === "loading" && font.id === selectedId.value,
  );
  return loading
    ? { text: `正在加载字体「${customFontLabel(loading)}」…`, tone: "info" as const }
    : null;
});
</script>

<template>
  <div ref="group" class="lore-type-fonts" role="group" aria-label="字体">
    <button
      v-for="font in presets"
      :key="font.value"
      type="button"
      :aria-pressed="selected(font.value)"
      @click="update({ fontFamily: font.value })"
    >
      <span aria-hidden="true" :style="{ fontFamily: typographyFontStack(font.value) }">文</span>
      {{ font.label }}
    </button>
    <div
      v-for="font in customFonts"
      :key="font.id"
      class="lore-type-custom"
      :data-font-state="font.state"
    >
      <button
        type="button"
        class="lore-type-custom-select"
        :aria-pressed="font.id === selectedId"
        :title="font.problem ?? customFontLabel(font)"
        @click="choose(font)"
      >
        <span aria-hidden="true" :style="{ fontFamily: previewStack(font) }">文</span>
        <span class="lore-type-custom-name">{{ customFontLabel(font) }}</span>
      </button>
      <UiIconButton
        class="lore-type-custom-remove"
        label="移除字体"
        :title="`移除字体 ${customFontLabel(font)}`"
        size="sm"
        opens-dialog
        @click="removing = font"
      >
        <UiIcon name="x" :size="12" />
      </UiIconButton>
    </div>
    <button type="button" class="lore-type-add-font" :disabled="adding" @click="add">
      <UiIcon name="plus" :size="18" />
      <span>{{ adding ? "正在导入…" : "添加字体" }}</span>
    </button>
  </div>
  <p
    v-if="status"
    role="status"
    class="lore-type-font-status"
    :class="status.tone === 'warning' ? 'lore-type-warning' : 'lore-type-font-status-info'"
  >
    {{ status.text }}
  </p>
  <ConfirmDialog
    v-if="removing"
    :sheet="sheet"
    title="移除字体"
    :message="`从这台设备移除「${customFontLabel(removing)}」？导入时的原文件不受影响。`"
    confirm-label="移除"
    @confirm="confirmRemove"
    @cancel="removing = null"
  />
</template>
