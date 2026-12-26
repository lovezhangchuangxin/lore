<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { LocalRecovery, LocalRecoveryEntry } from "@loreapp/host";
import { isImeComposing } from "../../ime";
import { formatRecoveryTime } from "../../workbench/format";
import { recoverySources, recordSize } from "./recovery-labels";
import UiButton from "../ui/UiButton.vue";
import UiIcon from "../ui/UiIcon.vue";

const props = defineProps<{
  inventory?: Awaited<ReturnType<LocalRecovery["list"]>>;
  busy: boolean;
  loading: boolean;
  query: string;
  offset: number;
}>();
const emit = defineEmits<{
  inspect: [entry: LocalRecoveryEntry];
  pick: [];
  check: [id: string];
  exportRaw: [id: string];
  page: [offset: number, query: string];
}>();
const operations = {
  rename: "改名",
  document: "新建文档",
  directory: "新建目录",
  damaged: "计划损坏",
};
const pageSize = 30;
const disabled = computed(() => props.busy || props.loading);
const search = ref(props.query);
const importButton = ref<InstanceType<typeof UiButton>>();
const rows = ref<HTMLElement[]>([]);
const searchBox = ref<HTMLInputElement>();
watch(
  () => props.query,
  (value) => {
    search.value = value;
  },
);
function submit() {
  if (disabled.value) return;
  searchBox.value?.blur();
  emit("page", 0, search.value.trim());
}
function keydown(event: KeyboardEvent) {
  if (!isImeComposing(event)) submit();
}
function focus(id?: string) {
  const row = rows.value.find((item) => item.dataset.id === id);
  if (row) row.focus();
  else importButton.value?.focus();
}
defineExpose({ focus });
</script>

<template>
  <section v-for="op in inventory?.operations" :key="op.id" class="pending-operation">
    <strong>待核对 · {{ operations[op.kind] }}</strong>
    <p>{{ op.tree }}</p>
    <p v-if="op.kind === 'damaged'" role="alert">
      计划原件有异常，已保留证据。只有副本和现场都能核实时才可继续。无法确认影响范围时，整座书库暂停编辑和结构操作。
    </p>
    <p v-if="op.from">原位置　{{ op.from }}</p>
    <p v-if="op.to">目标位置　{{ op.to }}</p>
    <details v-if="op.protected.length">
      <summary>受保护的记录（{{ op.protected.length }}）</summary>
      <p v-for="record in op.protected" :key="record">{{ record }}</p>
    </details>
    <p>
      {{
        op.publishing ? "正在迁移本机记录。" : ""
      }}核对时重新读取目录和内容，仅在结果明确时完成本机处理。不会再次改名或新建。
    </p>
    <UiButton block :disabled="disabled" @click="emit('check', op.id)">重新核对并继续</UiButton>
    <template v-if="op.rawIds.length">
      <p>计划可能包含私人路径。请先将原始字节另存到可信测试目录。</p>
      <UiButton
        v-for="(id, index) in op.rawIds"
        :key="id"
        block
        :disabled="disabled"
        @click="emit('exportRaw', id)"
        >另存计划原件 {{ index + 1 }}</UiButton
      >
    </template>
  </section>
  <UiButton ref="importButton" block :disabled="disabled" @click="emit('pick')"
    >选择完整归档备份</UiButton
  >
  <p>
    只读打开 Lore 备份（.lore），每个版本最多 16
    MiB。卸载、清除数据或设备损坏会丢失本机记录，请在其他设备保留备份。
  </p>
  <div class="recovery-search">
    <input
      ref="searchBox"
      v-model="search"
      type="search"
      enterkeyhint="search"
      aria-label="搜索恢复记录"
      placeholder="书库、路径或设备"
      maxlength="256"
      @keydown.enter="keydown"
    />
    <UiButton :disabled="disabled" @click="submit">搜索</UiButton>
    <UiButton
      v-if="query"
      variant="ghost"
      :disabled="disabled"
      @click="
        search = '';
        submit();
      "
      >清空搜索</UiButton
    >
  </div>
  <template v-if="inventory">
    <strong
      >{{ query ? "匹配 " : "" }}{{ inventory.totalEntries }} 份记录 · 本机共
      {{ recordSize(inventory.totalBytes) }}</strong
    >
    <p>
      中断归档 {{ recordSize(inventory.archiveBytes) }}，导入
      {{ recordSize(inventory.importedBytes) }}，异常
      {{
        recordSize(inventory.damagedBytes)
      }}。列表只检查结构，预览时校验所选版本。归档完整备份并确认后才可移除。
    </p>
    <p v-if="inventory.archiveBytes + inventory.importedBytes >= 32 * 1024 ** 2" role="status">
      归档已占用较多空间，建议备份后逐份核对。
    </p>
    <p v-if="inventory.unreadable" role="alert">
      有 {{ inventory.unreadable }} 项无法读取，未计入大小。
    </p>
  </template>
  <p v-if="loading" role="status">正在读取…</p>
  <p v-else-if="inventory && !inventory.entries.length">
    {{ query ? "没有匹配的记录。" : "暂无可读取的记录。" }}
  </p>
  <nav
    v-if="inventory && (offset > 0 || inventory.totalEntries > pageSize)"
    aria-label="恢复记录分页"
  >
    <UiButton
      size="sm"
      :disabled="disabled || offset === 0"
      @click="emit('page', offset - pageSize, query)"
      >上一页</UiButton
    >
    <small
      >{{ Math.floor(offset / pageSize) + 1 }} /
      {{ Math.ceil(inventory.totalEntries / pageSize) }}</small
    >
    <UiButton
      size="sm"
      :disabled="disabled || offset + pageSize >= inventory.totalEntries"
      @click="emit('page', offset + pageSize, query)"
      >下一页</UiButton
    >
  </nav>
  <button
    v-for="item in inventory?.entries"
    ref="rows"
    :key="item.id"
    :data-id="item.id"
    type="button"
    class="recovery-row"
    :disabled="disabled"
    @click="emit('inspect', item)"
  >
    <span><bdi>{{ item.relPath }}</bdi></span>
    <small
      >{{ recoverySources[item.source] }} · {{ recordSize(item.byteCount)
      }}<template v-if="item.savedAtMs !== null">
        · {{ formatRecoveryTime(item.savedAtMs) }}</template
      ></small
    >
    <UiIcon name="chevron-right" :size="16" />
  </button>
</template>

<style scoped>
.pending-operation {
  padding: 12px;
  margin-bottom: 14px;
  background: var(--lore-surface-low);
  border-radius: var(--lore-radius-md);
}
.recovery-search,
nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}
.recovery-search input {
  flex: 1;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--lore-border);
  background: var(--lore-surface-low);
  color: inherit;
  border-radius: var(--lore-radius-md);
  font: inherit;
}
.recovery-row {
  display: grid;
  width: 100%;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 3px 10px;
  align-items: center;
  padding: 13px 0;
  background: none;
  border: 0;
  border-top: 1px solid var(--lore-border);
  text-align: left;
}
.recovery-row span {
  font-weight: 600;
}
.recovery-row small {
  grid-column: 1;
  color: var(--lore-muted);
}
.recovery-row .ui-icon {
  grid-column: 2;
  grid-row: 1 / 3;
}
</style>
