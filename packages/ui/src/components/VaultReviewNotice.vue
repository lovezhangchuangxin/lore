<script setup lang="ts">
import { getWorkbenchRuntime } from "../runtime";
const {
  pendingRename,
  operationUncertain,
  needsReview,
  localRecovery,
  busy,
  loading,
  tree,
  acknowledgeUncertain,
} = getWorkbenchRuntime().workbench;
const emit = defineEmits<{ open: [] }>();
</script>

<template>
  <div
    v-if="pendingRename || operationUncertain"
    class="lore-error-banner lore-review-notice"
    role="status"
  >
    <span>{{ pendingRename ? "有未完成的改名，请核对原位置和新位置。" : needsReview }}</span>
    <button
      type="button"
      class="lore-link-button"
      :disabled="busy || loading"
      @click="emit('open')"
    >
      {{ localRecovery ? "查看本机记录" : "前往核对" }}
    </button>
    <button
      v-if="localRecovery && !tree?.safPending && !pendingRename"
      type="button"
      class="lore-link-button"
      :disabled="busy || loading"
      @click="acknowledgeUncertain"
    >
      我已核对实际文件
    </button>
  </div>
</template>

<style scoped>
.lore-review-notice {
  background: var(--lore-secondary-container);
  color: var(--lore-on-secondary-container);
  gap: 12px;
}
.lore-review-notice button {
  flex: none;
}
</style>
