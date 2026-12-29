<script setup lang="ts">
import { nextTick, onMounted, onBeforeUnmount, ref, shallowRef } from "vue";
import {
  HostError,
  type LocalRecovery,
  type LocalRecoveryCopy,
  type LocalRecoveryEntry,
} from "@loreapp/host";
import { errorText, formatRecoveryTime } from "../../workbench/format";
import UiButton from "../ui/UiButton.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSheet from "../ui/UiSheet.vue";
import LocalRecoveryList from "./LocalRecoveryList.vue";
import { recoverySources, recordSize } from "./recovery-labels";

type Version = LocalRecoveryCopy["version"];
const props = defineProps<{ recovery: LocalRecovery }>();
const emit = defineEmits<{ close: []; checked: [] }>();
const labels = { draft: "待写正文", before: "写前原稿", prior: "较早草稿" };
const inventory = shallowRef<Awaited<ReturnType<LocalRecovery["list"]>>>();
const query = ref("");
const offset = ref(0);
const entry = shallowRef<LocalRecoveryEntry>();
const selected = shallowRef<LocalRecoveryCopy>();
const versionConfirmed = ref(false);
const stale = ref(false);
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const message = ref("");
const preview = ref("");
const backup = shallowRef<Awaited<ReturnType<LocalRecovery["backupArchive"]>>>();
const keepButton = ref<InstanceType<typeof UiButton>>();
const backupButton = ref<InstanceType<typeof UiButton>>();
const list = ref<InstanceType<typeof LocalRecoveryList>>();
const backButton = ref<InstanceType<typeof UiIconButton>>();
const status = ref<HTMLElement>();
let disposed = false;
let read = 0;
function release() {
  if (!preview.value) return;
  const id = preview.value;
  preview.value = "";
  void props.recovery.releasePreview(id).catch((cause: unknown) => {
    if (!disposed) error.value = "释放归档预览失败。" + errorText(cause);
    else console.warn("释放归档预览失败", cause);
  });
}
onBeforeUnmount(() => {
  disposed = true;
  read++;
  release();
});
function reset() {
  message.value = error.value = "";
}
function back() {
  if (busy.value) return;
  if (backup.value) {
    backup.value = null;
    message.value = "已取消移除。";
    error.value = "";
    void nextTick(() => backupButton.value?.focus());
    return;
  }
  if (!entry.value) return emit("close");
  const id = entry.value.id;
  read++;
  loading.value = false;
  release();
  entry.value = selected.value = undefined;
  reset();
  void nextTick(() => list.value?.focus(id));
}
defineExpose({ back });

async function refresh(start = 0, filter = query.value) {
  if (disposed) return;
  const ticket = ++read;
  loading.value = true;
  reset();
  try {
    const page = await props.recovery.list(start, filter);
    if (ticket !== read) return;
    if (start && !page.entries.length) return await refresh(0, filter);
    inventory.value = page;
    offset.value = start;
    query.value = filter;
  } catch (cause) {
    if (ticket !== read) return;
    inventory.value = undefined;
    error.value = errorText(cause);
  } finally {
    if (ticket === read) loading.value = false;
  }
}
onMounted(() => refresh());

async function select(version: Version, confirmed: boolean) {
  const item = entry.value;
  if (!item || busy.value) return;
  const ticket = ++read;
  loading.value = true;
  selected.value = undefined;
  versionConfirmed.value = false;
  stale.value = false;
  reset();
  try {
    const copy = await props.recovery.inspect(item.id, version);
    if (ticket !== read) return;
    if (copy.version !== version) throw new Error("返回的版本不匹配，请重新核对。");
    selected.value = copy;
    versionConfirmed.value = confirmed;
  } catch (cause) {
    if (ticket === read) {
      stale.value = cause instanceof HostError && cause.code === "stale";
      error.value = errorText(cause);
    }
  } finally {
    if (ticket === read) loading.value = false;
  }
}
function inspect(item: LocalRecoveryEntry) {
  if (disposed || busy.value || loading.value) return;
  reset();
  entry.value = item;
  stale.value = false;
  void nextTick(() => backButton.value?.focus());
  if (item.source === "damaged") return;
  const first = item.versions[0];
  if (first) void select(first, false);
  else error.value = "未找到可读取的版本，请刷新列表。";
}

async function checkOperation(id: string) {
  if (loading.value || busy.value) return;
  busy.value = true;
  reset();
  try {
    const result = await props.recovery.checkOperation(id);
    await refresh();
    message.value = result;
    if (!disposed) emit("checked");
  } catch (cause) {
    // Publication may have advanced, including a new plan digest.
    await refresh();
    error.value = [error.value, errorText(cause)].filter(Boolean).join(" ");
  } finally {
    busy.value = false;
    await nextTick();
    status.value?.focus();
  }
}
async function pickArchive() {
  if (busy.value || loading.value) return;
  busy.value = true;
  reset();
  try {
    const item = await props.recovery.pickArchive();
    if (!item) {
      message.value = "已取消导入。";
      return;
    }
    preview.value = item.id;
    if (disposed) return release();
    busy.value = false;
    inspect(item);
  } catch (cause) {
    error.value = errorText(cause);
  } finally {
    busy.value = false;
  }
}
async function keepArchive() {
  if (!preview.value || busy.value || loading.value) return;
  busy.value = true;
  reset();
  try {
    const added = await props.recovery.keepArchive(preview.value);
    if (disposed) return;
    busy.value = false;
    back();
    await refresh(0, "");
    message.value = added ? "已加入本机恢复中心。" : "本机已有相同归档，没有重复保存。";
  } catch (cause) {
    error.value = "请保留外部备份。" + errorText(cause);
  } finally {
    busy.value = false;
  }
}
function removable() {
  return (
    !preview.value && (entry.value?.source === "archive" || entry.value?.source === "imported")
  );
}
async function exportCopy(id: string, version: Version | "raw") {
  if (loading.value || busy.value) return;
  if (
    version !== "raw" &&
    (!versionConfirmed.value || selected.value?.version !== version || entry.value?.id !== id)
  )
    return;
  busy.value = true;
  reset();
  try {
    const name = await props.recovery.exportCopy(id, version);
    message.value = name ? "已另存并核对「" + name + "」" : "已取消另存。";
  } catch (cause) {
    error.value =
      cause instanceof HostError && cause.code === "stale"
        ? cause.message
        : "未能确认副本，本次另存未清理记录。" + errorText(cause);
  } finally {
    busy.value = false;
    await nextTick();
    status.value?.focus();
  }
}
async function prepareRemoval() {
  if (!entry.value || !removable() || busy.value || loading.value) return;
  busy.value = true;
  reset();
  try {
    backup.value = await props.recovery.backupArchive(entry.value.id);
    if (!backup.value) message.value = "已取消备份。";
  } catch (cause) {
    error.value = "无法确认完整备份，未移除归档。" + errorText(cause);
  } finally {
    busy.value = false;
    await nextTick();
    if (backup.value) keepButton.value?.focus();
    else status.value?.focus();
  }
}
async function removeArchive() {
  if (!entry.value || !removable() || !backup.value || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await props.recovery.removeArchive(entry.value.id, backup.value);
  } catch (cause) {
    backup.value = null;
    error.value = "未能确认移除，请刷新核对并重新备份。" + errorText(cause);
    await nextTick();
    status.value?.focus();
    return;
  } finally {
    busy.value = false;
  }
  if (disposed) return;
  backup.value = null;
  back();
  inventory.value = undefined;
  await refresh();
  message.value = "已核对完整备份并移除这份本机归档。";
}
</script>

<template>
  <UiSheet label="本机恢复中心" @close="back">
    <div class="lore-mobile-sheet-header">
      <UiIconButton
        ref="backButton"
        v-if="entry"
        label="返回恢复列表"
        :disabled="busy"
        @click="back"
      >
        <UiIcon name="chevron-left" />
      </UiIconButton>
      <strong>{{
        preview ? "导入预览" : entry ? recoverySources[entry.source] : "本机恢复中心"
      }}</strong>
      <div class="recovery-actions">
        <UiIconButton v-if="!entry" label="刷新记录" :disabled="loading || busy" @click="refresh()">
          <UiIcon name="refresh-cw" />
        </UiIconButton>
        <UiIconButton label="关闭恢复中心" :disabled="busy" @click="emit('close')">
          <UiIcon name="x" />
        </UiIconButton>
      </div>
    </div>
    <div class="recovery-body">
      <div ref="status" tabindex="-1">
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-if="message" role="status">{{ message }}</p>
      </div>
      <LocalRecoveryList
        v-if="!entry"
        ref="list"
        :inventory="inventory"
        :query="query"
        :offset="offset"
        :loading="loading"
        :busy="busy"
        @inspect="inspect"
        @check="checkOperation"
        @pick="pickArchive"
        @page="refresh"
        @export-raw="exportCopy($event, 'raw')"
      />
      <template v-else>
        <p v-if="entry.source === 'imported'" role="note">
          {{
            entry.integrity === "checksum"
              ? "全部版本的内附 SHA-256 校验通过。"
              : "列表已核对记录结构。"
          }}来源和设备信息由文件声明，未经认证。不会回写原书库。
        </p>
        <strong><bdi>{{ entry.relPath }}</bdi></strong>
        <p>
          {{ recordSize(entry.byteCount)
          }}<template v-if="entry.savedAtMs !== null">
            · {{ formatRecoveryTime(entry.savedAtMs) }} ·
            <bdi>{{ entry.deviceName }}</bdi></template
          >
        </p>
        <details>
          <summary>来源书库</summary>
          <bdi>{{ entry.tree }}</bdi>
        </details>
        <template v-if="backup">
          <strong>移除这份本机归档？</strong>
          <p>
            已备份全部版本至「{{
              backup.name
            }}」。确认后会再次校验副本，再移除本机记录。移除后无法在恢复中心查看，请妥善保存备份。
          </p>
          <p>{{ backup.tree }}</p>
          <UiButton ref="keepButton" block :disabled="busy" @click="back">保留本机归档</UiButton>
          <UiButton block variant="danger" :disabled="busy" @click="removeArchive"
            >确认移除本机归档</UiButton
          >
        </template>
        <template v-else>
          <div v-if="entry.versions.length" class="lore-mobile-sheet-tabs" aria-label="记录版本">
            <button
              v-for="version in entry.versions"
              :key="version"
              type="button"
              class="lore-mobile-panel-tab"
              :class="{ active: selected?.version === version }"
              :aria-pressed="selected?.version === version"
              :disabled="busy"
              @click="select(version, true)"
            >
              {{
                entry.versions.length === 1 && version === "draft" ? "编辑草稿" : labels[version]
              }}
            </button>
          </div>
          <p v-if="loading" role="status">正在校验这个版本…</p>
          <p v-else-if="!selected && preview">请保留外部备份，返回列表后重新选择归档。</p>
          <p v-else-if="!selected && stale">请返回恢复列表，刷新后重新选择记录。</p>
          <template v-else-if="!selected">
            <p>
              格式不受支持或无法校验。原件可能含有私人书稿和路径。可原样导出为 .bin
              文件，请选择可信的 LoreSAF- 测试目录。
            </p>
            <UiButton block variant="primary" :disabled="busy" @click="exportCopy(entry.id, 'raw')"
              >导出原始字节</UiButton
            >
          </template>
          <template v-else>
            <p>
              本版校验通过 · {{ selected.encoding }}{{ selected.bom ? " · BOM" : "" }} ·
              {{ selected.newline }} · {{ selected.byteCount }} 字节
            </p>
            <p v-if="selected.lossy" role="alert">部分字符无法准确显示。另存时保留原始字节。</p>
            <pre v-if="selected.byteCount" :key="selected.version" tabindex="0">{{
              selected.content
            }}</pre>
            <p v-else>此版本为空文件。</p>
            <p v-if="selected.truncated">仅预览开头，另存时保留本版全部字节。</p>
            <p>选择 LoreSAF- 开头的测试目录。只新建副本，保留原文件和恢复记录。</p>
            <p v-if="!versionConfirmed">请点选上方的版本，再另存副本。</p>
            <UiButton
              block
              variant="primary"
              :disabled="busy || !versionConfirmed"
              @click="exportCopy(entry.id, selected.version)"
            >
              <UiIcon name="download" :size="17" />另存此版本
            </UiButton>
            <template v-if="preview">
              <p>加入后独立保留全部版本，不会替换现有草稿。关闭预览将放弃本次导入。</p>
              <UiButton block :disabled="busy" @click="keepArchive">加入本机恢复中心</UiButton>
            </template>
            <template v-else-if="removable()">
              <p>完整备份含全部版本及书库路径。请保存到可信目录，备份后可选择是否移除本机归档。</p>
              <UiButton ref="backupButton" block :disabled="busy" @click="prepareRemoval"
                >备份完整归档</UiButton
              >
            </template>
          </template>
        </template>
      </template>
    </div>
  </UiSheet>
</template>

<style scoped>
.recovery-actions {
  display: flex;
  margin-left: auto;
  gap: 4px;
}
.recovery-body {
  overflow-wrap: anywhere;
}
.recovery-body :deep(p),
details {
  margin: 4px 0 12px;
  color: var(--lore-muted);
  font-size: 13px;
  line-height: 1.6;
}
.recovery-body :deep([role="alert"]) {
  color: var(--lore-error);
}
.recovery-body :deep([role="status"]) {
  color: var(--lore-primary);
}
.recovery-body :deep(.ui-button--block + .ui-button--block) {
  margin-top: 10px;
}
pre {
  max-height: 26dvh;
  min-height: 11dvh;
  overflow: auto;
  overscroll-behavior: var(--lore-overscroll);
  background: var(--lore-surface-low);
  padding: 12px;
  border-radius: var(--lore-radius-md);
  font: 16px/1.75 var(--lore-font-ui);
  white-space: pre-wrap;
  user-select: text;
}
</style>
