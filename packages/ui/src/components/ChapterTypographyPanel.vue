<script setup lang="ts">
import {
  CHAPTER_TYPOGRAPHY_DEFAULTS,
  CHAPTER_TYPOGRAPHY_LIMITS as LIMITS,
  type ChapterTypography,
  type TypographyFont,
} from "../workbench/typography";
import { useChapterTypography } from "../workbench/useChapterTypography";
import UiIcon from "./ui/UiIcon.vue";
import UiIconButton from "./ui/UiIconButton.vue";

withDefaults(defineProps<{ closable?: boolean }>(), { closable: false });
const emit = defineEmits<{ close: [] }>();

const { typography, update, replace } = useChapterTypography();

const FONT_OPTIONS: ReadonlyArray<{ value: TypographyFont; label: string }> = [
  { value: "wenkai", label: "霞鹜文楷" },
  { value: "serif", label: "宋体" },
  { value: "sans", label: "黑体" },
  { value: "kai", label: "楷体" },
];

function numberValue(event: Event): number {
  return Number((event.target as HTMLInputElement).value);
}

function checkedValue(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}

function stringValue(event: Event): string {
  return (event.target as HTMLInputElement | HTMLSelectElement).value;
}

function patch(next: Partial<ChapterTypography>): void {
  update(next);
}

function reset(): void {
  replace({ ...CHAPTER_TYPOGRAPHY_DEFAULTS });
}
</script>

<template>
  <section class="lore-typography-panel" aria-label="章节排版设置">
    <header class="lore-typography-header">
      <strong>排版设置</strong>
      <div class="lore-typography-header-actions">
        <button type="button" class="lore-link-button" @click="reset">恢复默认</button>
        <UiIconButton
          v-if="closable"
          label="关闭排版设置"
          title="关闭排版设置"
          size="sm"
          @click="emit('close')"
        >
          <UiIcon name="x" :size="15" />
        </UiIconButton>
      </div>
    </header>

    <div class="lore-typography-body">
      <label class="lore-typography-row">
        <span>字体</span>
        <select
          class="lore-typography-select"
          aria-label="字体"
          :value="typography.fontFamily"
          @change="patch({ fontFamily: stringValue($event) as TypographyFont })"
        >
          <option v-for="font in FONT_OPTIONS" :key="font.value" :value="font.value">
            {{ font.label }}
          </option>
        </select>
      </label>

      <label class="lore-typography-row">
        <span>字号</span>
        <input
          type="range"
          aria-label="字号"
          :aria-valuetext="`${typography.fontSize}px`"
          :min="LIMITS.fontSize.min"
          :max="LIMITS.fontSize.max"
          :step="LIMITS.fontSize.step"
          :value="typography.fontSize"
          @input="patch({ fontSize: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true">{{ typography.fontSize }}px</span>
      </label>

      <label class="lore-typography-row">
        <span>行高</span>
        <input
          type="range"
          aria-label="行高"
          :aria-valuetext="typography.lineHeight.toFixed(2)"
          :min="LIMITS.lineHeight.min"
          :max="LIMITS.lineHeight.max"
          :step="LIMITS.lineHeight.step"
          :value="typography.lineHeight"
          @input="patch({ lineHeight: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true">
          {{ typography.lineHeight.toFixed(2) }}
        </span>
      </label>

      <label class="lore-typography-row">
        <span>段间距</span>
        <input
          type="range"
          aria-label="段间距"
          :aria-valuetext="`${typography.paragraphSpacing.toFixed(1)}em`"
          :min="LIMITS.paragraphSpacing.min"
          :max="LIMITS.paragraphSpacing.max"
          :step="LIMITS.paragraphSpacing.step"
          :value="typography.paragraphSpacing"
          @input="patch({ paragraphSpacing: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true">
          {{ typography.paragraphSpacing.toFixed(1) }}em
        </span>
      </label>

      <label class="lore-typography-row">
        <span>字间距</span>
        <input
          type="range"
          aria-label="字间距"
          :aria-valuetext="`${typography.letterSpacing.toFixed(1)}px`"
          :min="LIMITS.letterSpacing.min"
          :max="LIMITS.letterSpacing.max"
          :step="LIMITS.letterSpacing.step"
          :value="typography.letterSpacing"
          @input="patch({ letterSpacing: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true">
          {{ typography.letterSpacing.toFixed(1) }}px
        </span>
      </label>

      <div class="lore-typography-row">
        <span>首行缩进</span>
        <div class="lore-typography-seg" role="group" aria-label="首行缩进">
          <button
            v-for="indent in [0, 1, 2, 4]"
            :key="indent"
            type="button"
            :class="{ active: typography.firstLineIndent === indent }"
            :aria-pressed="typography.firstLineIndent === indent"
            @click="patch({ firstLineIndent: indent })"
          >
            {{ indent === 0 ? "无" : `${indent}字` }}
          </button>
        </div>
      </div>

      <label class="lore-typography-row">
        <span>正文宽度</span>
        <input
          type="range"
          aria-label="正文宽度"
          :aria-valuetext="`${typography.contentWidth}px`"
          :min="LIMITS.contentWidth.min"
          :max="LIMITS.contentWidth.max"
          :step="LIMITS.contentWidth.step"
          :value="typography.contentWidth"
          @input="patch({ contentWidth: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true"
          >{{ typography.contentWidth }}px</span
        >
      </label>

      <label class="lore-typography-row">
        <span>左右边距</span>
        <input
          type="range"
          aria-label="左右边距"
          :aria-valuetext="`${typography.horizontalPadding}px`"
          :min="LIMITS.horizontalPadding.min"
          :max="LIMITS.horizontalPadding.max"
          :step="LIMITS.horizontalPadding.step"
          :value="typography.horizontalPadding"
          @input="patch({ horizontalPadding: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true">
          {{ typography.horizontalPadding }}px
        </span>
      </label>

      <label class="lore-typography-row">
        <span>顶部留白</span>
        <input
          type="range"
          aria-label="顶部留白"
          :aria-valuetext="`${typography.topPadding}px`"
          :min="LIMITS.topPadding.min"
          :max="LIMITS.topPadding.max"
          :step="LIMITS.topPadding.step"
          :value="typography.topPadding"
          @input="patch({ topPadding: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true">{{ typography.topPadding }}px</span>
      </label>

      <label class="lore-typography-row">
        <span>底部留白</span>
        <input
          type="range"
          aria-label="底部留白"
          :aria-valuetext="`${typography.bottomPadding}px`"
          :min="LIMITS.bottomPadding.min"
          :max="LIMITS.bottomPadding.max"
          :step="LIMITS.bottomPadding.step"
          :value="typography.bottomPadding"
          @input="patch({ bottomPadding: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true"
          >{{ typography.bottomPadding }}px</span
        >
      </label>

      <div class="lore-typography-divider" aria-hidden="true" />

      <label class="lore-typography-row">
        <span>标题字号</span>
        <input
          type="range"
          aria-label="标题字号"
          :aria-valuetext="`${typography.titleScale.toFixed(2)}倍`"
          :min="LIMITS.titleScale.min"
          :max="LIMITS.titleScale.max"
          :step="LIMITS.titleScale.step"
          :value="typography.titleScale"
          @input="patch({ titleScale: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true">
          {{ typography.titleScale.toFixed(2) }}×
        </span>
      </label>

      <div class="lore-typography-row">
        <span>标题对齐</span>
        <div class="lore-typography-seg" role="group" aria-label="标题对齐">
          <button
            type="button"
            :class="{ active: typography.titleAlign === 'left' }"
            :aria-pressed="typography.titleAlign === 'left'"
            @click="patch({ titleAlign: 'left' })"
          >
            左对齐
          </button>
          <button
            type="button"
            :class="{ active: typography.titleAlign === 'center' }"
            :aria-pressed="typography.titleAlign === 'center'"
            @click="patch({ titleAlign: 'center' })"
          >
            居中
          </button>
        </div>
      </div>

      <label class="lore-typography-row">
        <span>标题下方</span>
        <input
          type="range"
          aria-label="标题下方"
          :aria-valuetext="`${typography.titleSpacing.toFixed(1)}em`"
          :min="LIMITS.titleSpacing.min"
          :max="LIMITS.titleSpacing.max"
          :step="LIMITS.titleSpacing.step"
          :value="typography.titleSpacing"
          @input="patch({ titleSpacing: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true">
          {{ typography.titleSpacing.toFixed(1) }}em
        </span>
      </label>

      <div class="lore-typography-divider" aria-hidden="true" />

      <label class="lore-typography-row">
        <span>信纸网格线</span>
        <input
          type="checkbox"
          :checked="typography.gridEnabled"
          @change="patch({ gridEnabled: checkedValue($event) })"
        />
      </label>

      <div class="lore-typography-row">
        <span>线条样式</span>
        <div class="lore-typography-seg" role="group" aria-label="网格线样式">
          <button
            type="button"
            :class="{ active: typography.gridStyle === 'dashed' }"
            :aria-pressed="typography.gridStyle === 'dashed'"
            @click="patch({ gridStyle: 'dashed' })"
          >
            虚线
          </button>
          <button
            type="button"
            :class="{ active: typography.gridStyle === 'solid' }"
            :aria-pressed="typography.gridStyle === 'solid'"
            @click="patch({ gridStyle: 'solid' })"
          >
            实线
          </button>
        </div>
      </div>

      <label class="lore-typography-row">
        <span>线条深浅</span>
        <input
          type="range"
          aria-label="线条深浅"
          :aria-valuetext="`${Math.round(typography.gridOpacity * 100)}%`"
          :min="LIMITS.gridOpacity.min"
          :max="LIMITS.gridOpacity.max"
          :step="LIMITS.gridOpacity.step"
          :value="typography.gridOpacity"
          @input="patch({ gridOpacity: numberValue($event) })"
        />
        <span class="lore-typography-value" aria-hidden="true">
          {{ Math.round(typography.gridOpacity * 100) }}%
        </span>
      </label>

      <div class="lore-typography-row">
        <span>线条颜色</span>
        <div class="lore-typography-color">
          <input
            type="color"
            aria-label="网格线颜色"
            :value="typography.gridColor ?? '#8a8f98'"
            @input="patch({ gridColor: stringValue($event) })"
          />
          <button
            type="button"
            class="lore-link-button"
            :disabled="typography.gridColor === null"
            @click="patch({ gridColor: null })"
          >
            跟随主题
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
