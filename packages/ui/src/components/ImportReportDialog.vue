<script setup lang="ts">
import { ref } from "vue";

import type { ImportReport } from "@loreapp/host";

import { useModalFocus } from "./modal-focus";

withDefaults(defineProps<{ report: ImportReport; title: string; sheet?: boolean }>(), {
  sheet: false,
});
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLElement | null>(null);
useModalFocus(dialog, () => emit("close"));
</script>

<template>
  <div :class="sheet ? 'lore-mobile-sheet-backdrop' : 'lore-modal-backdrop'">
    <div
      ref="dialog"
      tabindex="-1"
      :class="sheet ? 'lore-mobile-sheet lore-sheet-form' : 'lore-modal'"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
    >
      <h2>{{ title }}</h2>
      <p v-if="report.isBook">
        共 {{ report.chapters }} 章<template v-if="report.volumes > 0"
          >，{{ report.volumes }} 卷</template
        >。
      </p>
      <p v-else>已作为普通文档导入。</p>
      <p class="lore-modal-note">
        源编码 {{ report.sourceEncoding }} · 换行
        {{ report.sourceNewline === "lf" ? "LF" : report.sourceNewline === "crlf" ? "CRLF" : "CR" }}
        <template v-if="report.sourceBom"> · 带 BOM</template>
        已规范为 UTF-8 / LF，源文件未修改。
      </p>
      <p v-if="report.usedFallback" class="lore-modal-note">
        没有识别到章节标题，已将整份文件作为一章导入。
      </p>
      <ul v-if="report.warnings.length > 0" class="lore-import-warnings">
        <li v-for="warning in report.warnings" :key="warning">{{ warning }}</li>
      </ul>
      <div class="lore-modal-actions">
        <button type="button" class="lore-primary-button" data-autofocus @click="emit('close')">
          知道了
        </button>
      </div>
    </div>
  </div>
</template>
