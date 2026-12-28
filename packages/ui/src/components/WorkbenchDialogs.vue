<script setup lang="ts">
import type { ImportReport } from "@loreapp/host";
import type { DocumentStatus } from "@loreapp/mod-api";

import type { ConfirmOptions, PromptOptions } from "../workbench/actions";
import { newlineLabel } from "../workbench/format";
import ConfirmDialog from "./ConfirmDialog.vue";
import DiscardChangesDialog from "./DiscardChangesDialog.vue";
import ImportReportDialog from "./ImportReportDialog.vue";
import NormalizeFormatDialog from "./NormalizeFormatDialog.vue";
import PromptDialog from "./PromptDialog.vue";
import RecoveryDialog from "./RecoveryDialog.vue";

withDefaults(
  defineProps<{
    sheet?: boolean;
    explicitOverwrite?: boolean;
    prompt: PromptOptions | null;
    confirm: ConfirmOptions | null;
    dialogBusy: boolean;
    importReport: ImportReport | null;
    discardPrompt: { readonly title: string; readonly message: string } | null;
    normalizePrompt: DocumentStatus | null;
    recoveryPrompt: DocumentStatus | null;
  }>(),
  { sheet: false },
);

const emit = defineEmits<{
  confirmPrompt: [value: string];
  cancelPrompt: [];
  confirmConfirm: [];
  cancelConfirm: [];
  closeImportReport: [];
  cancelDiscard: [];
  confirmDiscard: [];
  cancelNormalize: [];
  confirmNormalize: [];
  discardNormalize: [];
  restoreRecovery: [];
  discardRecovery: [];
  dismissRecovery: [];
}>();
</script>

<template>
  <PromptDialog
    v-if="prompt"
    :sheet="sheet"
    :key="`${prompt.title}:${prompt.initial}`"
    :title="prompt.title"
    :label="prompt.label"
    :initial="prompt.initial"
    :confirm-label="prompt.confirmLabel"
    :busy="dialogBusy"
    @confirm="emit('confirmPrompt', $event)"
    @cancel="emit('cancelPrompt')"
  />
  <ConfirmDialog
    v-if="confirm"
    :sheet="sheet"
    :title="confirm.title"
    :message="confirm.message"
    :detail="confirm.detail"
    :confirm-label="confirm.confirmLabel"
    :busy="dialogBusy"
    @confirm="emit('confirmConfirm')"
    @cancel="emit('cancelConfirm')"
  />
  <!-- Finish closing the name prompt so the report can return focus to a live control. -->
  <ImportReportDialog
    v-if="importReport && !prompt"
    :sheet="sheet"
    :report="importReport"
    :title="importReport.usedFallback ? '导入完成（已使用兜底分章）' : '导入完成'"
    @close="emit('closeImportReport')"
  />
  <DiscardChangesDialog
    v-if="discardPrompt"
    :sheet="sheet"
    :title="discardPrompt.title"
    :message="discardPrompt.message"
    @cancel="emit('cancelDiscard')"
    @confirm="emit('confirmDiscard')"
  />
  <NormalizeFormatDialog
    v-if="normalizePrompt"
    :sheet="sheet"
    :encoding="normalizePrompt.encoding"
    :bom="normalizePrompt.bom"
    :newline="newlineLabel(normalizePrompt.newline)"
    :lossy="normalizePrompt.lossy"
    @cancel="emit('cancelNormalize')"
    @confirm="emit('confirmNormalize')"
    @discard="emit('discardNormalize')"
  />
  <RecoveryDialog
    v-if="recoveryPrompt?.recovery"
    :sheet="sheet"
    :title="recoveryPrompt.title"
    :recovery="recoveryPrompt.recovery"
    :explicit-overwrite="explicitOverwrite"
    @restore="emit('restoreRecovery')"
    @discard="emit('discardRecovery')"
    @cancel="emit('dismissRecovery')"
  />
</template>
