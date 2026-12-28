<script setup lang="ts">
import { computed, ref } from "vue";

import {
  CHAPTER_TYPOGRAPHY_DEFAULTS,
  CHAPTER_TYPOGRAPHY_LIMITS as LIMITS,
  typographyFontStack,
  type TypographyFont,
} from "../workbench/typography";
import { useChapterTypography } from "../workbench/useChapterTypography";
import UiIcon from "./ui/UiIcon.vue";
import UiIconButton from "./ui/UiIconButton.vue";

withDefaults(defineProps<{ closable?: boolean }>(), { closable: false });
const emit = defineEmits<{ close: [] }>();
const { typography, cssVars, issue, update, replace } = useChapterTypography();
const sections = ["正文", "页面", "信纸"] as const;
const section = ref<(typeof sections)[number]>("正文");
const controls = ref<HTMLElement | null>(null);

const fonts: ReadonlyArray<{ value: TypographyFont; label: string }> = [
  { value: "wenkai", label: "霞鹜文楷" },
  { value: "serif", label: "宋体" },
  { value: "sans", label: "黑体" },
  { value: "kai", label: "楷体" },
];
const colors = [
  { value: null, label: "跟随主题" },
  { value: "#8a9098", label: "灰色" },
  { value: "#799aca", label: "蓝色" },
  { value: "#78a393", label: "绿色" },
  { value: "#ba9569", label: "棕色" },
];

type RangeKey = Exclude<keyof typeof LIMITS, "firstLineIndent">;
interface Slider {
  key: RangeKey;
  label: string;
  unit: string;
}
const sliders: Record<(typeof sections)[number], Slider[]> = {
  正文: [
    { key: "fontSize", label: "字号", unit: "px" },
    { key: "lineHeight", label: "行高", unit: "倍" },
    { key: "paragraphSpacing", label: "段间距", unit: "em" },
    { key: "letterSpacing", label: "字间距", unit: "px" },
  ],
  页面: [
    { key: "titleScale", label: "标题字号", unit: "倍" },
    { key: "titleSpacing", label: "标题下方", unit: "em" },
    { key: "contentWidth", label: "正文宽度", unit: "px" },
    { key: "horizontalPadding", label: "左右边距", unit: "px" },
    { key: "topPadding", label: "顶部留白", unit: "px" },
    { key: "bottomPadding", label: "底部留白", unit: "px" },
  ],
  信纸: [{ key: "gridOpacity", label: "线条深浅", unit: "%" }],
};

function rangeValue(key: RangeKey): string {
  const value = typography.value[key];
  return key === "gridOpacity" ? String(Math.round(value * 100)) : String(value);
}

function progress(key: RangeKey): string {
  const { min, max } = LIMITS[key];
  return ((typography.value[key] - min) / (max - min)) * 100 + "%";
}

function changeSlider(key: RangeKey, event: Event): void {
  update({ [key]: (event.target as HTMLInputElement).valueAsNumber });
}

// Scale only the font-size preference. If the three lines no longer fit,
// keep the pair relevant to this section rather than shrinking every glyph.
const sample = computed(() => {
  const t = typography.value;
  const size = 12 + (t.fontSize - LIMITS.fontSize.min) * 0.45;
  const body = size * t.lineHeight;
  const title = size * t.titleScale * 1.25;
  const titleGap = size * t.titleScale * t.titleSpacing * 0.38;
  const paragraphGap = size * t.paragraphSpacing * 0.6;
  const space = 120;
  const compact = title + titleGap + 2 * body + paragraphGap > space;
  return {
    title: !compact || section.value === "页面",
    second: !compact || section.value !== "页面",
    style: {
      ...cssVars.value,
      fontSize: size + "px",
      paddingInline: 12 + Math.min(30, t.horizontalPadding / 5) + "px",
      "--sample-title-gap": Math.min(titleGap, space - title - body) + "px",
      "--sample-paragraph-gap": Math.min(paragraphGap, space - 2 * body) + "px",
    },
  };
});

const customColor = computed(() => {
  const hex = typography.value.gridColor ?? "#8a9098";
  return hex.length === 4 ? "#" + hex.slice(1).replaceAll(/./g, (c) => c + c) : hex.slice(0, 7);
});

function changeSection(next: typeof section.value): void {
  section.value = next;
  if (controls.value) controls.value.scrollTop = 0;
}

function reset(): void {
  replace({ ...CHAPTER_TYPOGRAPHY_DEFAULTS });
}
</script>

<template>
  <section class="lore-typography-panel" aria-label="章节排版设置">
    <header class="lore-typography-header">
      <strong>排版设置</strong>
      <button type="button" class="lore-link-button" @click="reset">
        <UiIcon name="rotate-ccw" :size="14" />恢复默认
      </button>
      <UiIconButton v-if="closable" label="关闭排版设置" size="sm" @click="emit('close')">
        <UiIcon name="x" :size="16" />
      </UiIconButton>
    </header>

    <p v-if="issue" role="status" class="lore-type-warning">
      {{
        issue === "invalid" ? "无法识别已存的排版设置，已保留原件。" : "本机暂时无法保存排版设置。"
      }}本次调整仅在当前会话生效。
    </p>
    <div class="lore-type-sample" :style="sample.style" aria-hidden="true">
      <strong v-if="sample.title">第七章　初秋</strong>
      <p>回到巷口，灯还亮着。</p>
      <p v-if="sample.second">门前的桂花开了。</p>
    </div>

    <div class="lore-type-sections" role="group" aria-label="排版类别">
      <button
        v-for="item in sections"
        :key="item"
        type="button"
        :aria-pressed="item === section"
        :data-autofocus="item === '正文' ? '' : undefined"
        @click="changeSection(item)"
      >
        {{ item }}
      </button>
    </div>
    <div ref="controls" class="lore-typography-body">
      <div v-if="section === '正文'" class="lore-type-fonts" role="group" aria-label="字体">
        <button
          v-for="font in fonts"
          :key="font.value"
          type="button"
          :aria-pressed="typography.fontFamily === font.value"
          @click="update({ fontFamily: font.value })"
        >
          <span aria-hidden="true" :style="{ fontFamily: typographyFontStack(font.value) }"
            >文</span
          >
          {{ font.label }}
        </button>
      </div>
      <div v-if="section === '页面'" class="lore-typography-row">
        <span>标题对齐</span>
        <div class="lore-typography-seg" role="group" aria-label="标题对齐">
          <button
            v-for="align in ['left', 'center'] as const"
            :key="align"
            type="button"
            :aria-pressed="typography.titleAlign === align"
            @click="update({ titleAlign: align })"
          >
            {{ align === "left" ? "左对齐" : "居中" }}
          </button>
        </div>
      </div>
      <template v-if="section === '信纸'">
        <label class="lore-typography-row lore-grid-toggle">
          <span>信纸网格线</span>
          <input
            type="checkbox"
            :checked="typography.gridEnabled"
            @change="update({ gridEnabled: ($event.target as HTMLInputElement).checked })"
          />
        </label>
        <div class="lore-typography-row">
          <span>线条样式</span>
          <div class="lore-typography-seg" role="group" aria-label="网格线样式">
            <button
              v-for="style in ['dashed', 'solid'] as const"
              :key="style"
              type="button"
              :aria-pressed="typography.gridStyle === style"
              :disabled="!typography.gridEnabled"
              @click="update({ gridStyle: style })"
            >
              <span
                class="lore-line-swatch"
                :style="{ borderTopStyle: style }"
                aria-hidden="true"
              />
              {{ style === "dashed" ? "虚线" : "实线" }}
            </button>
          </div>
        </div>
      </template>
      <label
        v-for="{ key, label, unit } in sliders[section]"
        :key="key"
        class="lore-typography-row"
        :class="{ 'lore-type-divider': key === 'contentWidth' }"
      >
        <span>{{ label }}</span>
        <input
          type="range"
          :aria-label="label"
          :aria-valuetext="rangeValue(key) + unit"
          :min="LIMITS[key].min"
          :max="LIMITS[key].max"
          :step="LIMITS[key].step"
          :value="typography[key]"
          :style="{ '--progress': progress(key) }"
          :disabled="key === 'gridOpacity' && !typography.gridEnabled"
          @input="changeSlider(key, $event)"
        />
        <span class="lore-typography-value" aria-hidden="true"
          >{{ rangeValue(key) }}<small>{{ unit }}</small></span
        >
      </label>
      <div v-if="section === '正文'" class="lore-typography-row lore-type-divider">
        <span>首行缩进</span>
        <div class="lore-typography-seg" role="group" aria-label="首行缩进">
          <button
            v-for="indent in [0, 1, 2, 3, 4]"
            :key="indent"
            type="button"
            :aria-pressed="typography.firstLineIndent === indent"
            @click="update({ firstLineIndent: indent })"
          >
            {{ indent === 0 ? "无" : indent + " 字" }}
          </button>
        </div>
      </div>
      <div v-if="section === '信纸'" class="lore-typography-row">
        <span>线条颜色</span>
        <div class="lore-type-colors" role="group" aria-label="线条颜色">
          <button
            v-for="color in colors"
            :key="color.label"
            type="button"
            :title="color.label"
            :aria-label="color.label"
            :aria-pressed="typography.gridColor === color.value"
            :disabled="!typography.gridEnabled"
            @click="update({ gridColor: color.value })"
          >
            <span :style="{ background: color.value ?? undefined }" />
          </button>
          <label
            title="自定义颜色"
            :class="{ 'is-custom': !colors.some((color) => color.value === typography.gridColor) }"
          >
            <span :style="{ background: customColor }"><UiIcon name="plus" :size="14" /></span>
            <input
              type="color"
              aria-label="网格线颜色"
              :value="customColor"
              :disabled="!typography.gridEnabled"
              @input="update({ gridColor: ($event.target as HTMLInputElement).value })"
            />
          </label>
        </div>
      </div>
    </div>
  </section>
</template>
