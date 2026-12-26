<script setup lang="ts">
import { computed, ref } from "vue";

import type { DocumentRecovery } from "@loreapp/mod-api";

import { formatRecoveryTime } from "../workbench/format";
import { useModalFocus } from "./modal-focus";

const props = withDefaults(
  defineProps<{
    title: string;
    recovery: DocumentRecovery;
    sheet?: boolean;
    explicitOverwrite?: boolean;
  }>(),
  { sheet: false },
);
const emit = defineEmits<{ restore: []; discard: []; cancel: [] }>();

const time = computed(() => formatRecoveryTime(props.recovery.savedAtMs));
const dialog = ref<HTMLElement | null>(null);
useModalFocus(dialog, () => emit("cancel"));
</script>

<template>
  <div :class="sheet ? 'lore-mobile-sheet-backdrop' : 'lore-modal-backdrop'">
    <div
      ref="dialog"
      tabindex="-1"
      :class="sheet ? 'lore-mobile-sheet lore-sheet-form' : 'lore-modal'"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lore-recovery-title"
    >
      <h2 id="lore-recovery-title">发现未保存的恢复日志</h2>
      <p>
        “{{ props.title }}”有一份未保存的恢复日志（来源设备：{{ props.recovery.deviceName }}，{{
          time
        }}）。
      </p>
      <p v-if="props.recovery.stale" class="lore-modal-note">
        这份恢复日志早于磁盘文件当前的修改时间或与其相同，恢复前请确认内容。
      </p>
      <p v-else-if="props.recovery.fromOtherDevice" class="lore-modal-note">
        这份日志来自另一台设备。
      </p>
      <p v-if="explicitOverwrite" class="lore-modal-note">
        恢复后请在编辑器中核对草稿。只有选择“覆盖磁盘”才会写回文件。丢弃日志会保留磁盘现状。
        选择“稍后处理”后继续编辑时，原草稿会先归档到本机恢复中心。
      </p>
      <p v-else class="lore-modal-note">
        恢复后会正常自动保存。丢弃只删除这份日志。选择“稍后处理”会保留这份草稿，继续编辑和保存都不会清理它。重新打开文档可再次查看。
      </p>
      <p v-if="!explicitOverwrite" class="lore-modal-note" style="overflow-wrap: anywhere">
        {{ props.recovery.content.slice(0, 100) || "（空白草稿）"
        }}{{ props.recovery.content.length > 100 ? "…" : "" }}
      </p>
      <div class="lore-modal-actions">
        <button
          type="button"
          class="lore-ghost-button lore-modal-action-aside"
          @click="emit('discard')"
        >
          丢弃日志
        </button>
        <button type="button" class="lore-ghost-button" data-autofocus @click="emit('cancel')">
          稍后处理
        </button>
        <button type="button" class="lore-primary-button" @click="emit('restore')">恢复内容</button>
      </div>
    </div>
  </div>
</template>
