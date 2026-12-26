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

const props = defineProps<{ recovery: LocalRecovery }>();
const emit = defineEmits<{ close: []; checked: [] }>();
const sources = {
  draft: "编辑草稿",
  pending: "未完成写入",
  archive: "中断归档",
  damaged: "异常记录",
  imported: "导入归档",
};
const operations = {
  rename: "改名",
  document: "新建文档",
  directory: "新建目录",
  damaged: "计划损坏",
};
const versions = { draft: "待写正文", before: "写前原稿", prior: "较早草稿" };
const inventory = shallowRef<Awaited<ReturnType<LocalRecovery["list"]>>>();
const entry = shallowRef<LocalRecoveryEntry>();
const copies = shallowRef<LocalRecoveryCopy[]>([]);
const selected = shallowRef<LocalRecoveryCopy>();
const versionConfirmed = ref(false);
const loading = ref(false);
const exporting = ref(false);
const error = ref("");
const message = ref("");

const preview = ref("");
const pageSize = 30;
const visible = ref(pageSize);
const importButton = ref<InstanceType<typeof UiButton>>();
const backButton = ref<InstanceType<typeof UiIconButton>>();
function release() {
  if (preview.value)
    void props.recovery
      .releasePreview(preview.value)
      .catch((cause: unknown) => console.warn("释放归档预览失败", cause));
  preview.value = "";
}
let disposed = false;
onBeforeUnmount(() => {
  disposed = true;
  release();
});
const backup = shallowRef<Awaited<ReturnType<LocalRecovery["backupArchive"]>>>();
const keepButton = ref<InstanceType<typeof UiButton>>();
const backupButton = ref<InstanceType<typeof UiButton>>();

function size(bytes: number) {
  if (bytes < 1024) return bytes + " 字节";
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / 1024 ** 2).toFixed(1) + " MiB";
}

function back() {
  if (exporting.value) return;
  if (backup.value) {
    backup.value = null;
    message.value = "已取消移除。";
    error.value = "";
    void nextTick(() => backupButton.value?.focus());
    return;
  }
  if (!entry.value) return emit("close");
  if (preview.value) {
    release();
    void nextTick(() => importButton.value?.focus());
  }
  entry.value = undefined;
  copies.value = [];
  selected.value = undefined;
  message.value = error.value = "";
}
defineExpose({ back });

async function refresh() {
  loading.value = true;
  message.value = error.value = "";
  try {
    inventory.value = await props.recovery.list();
    visible.value = pageSize;
  } catch (cause) {
    error.value = errorText(cause);
  } finally {
    loading.value = false;
  }
}
onMounted(refresh);

function select(copy: LocalRecoveryCopy) {
  selected.value = copy;
  versionConfirmed.value = true;
  message.value = error.value = "";
}

async function inspect(item: LocalRecoveryEntry) {
  loading.value = true;
  try {
    message.value = error.value = "";
    if (item.source === "damaged") {
      entry.value = item;
      return;
    }
    const result = await props.recovery.inspect(item.id);
    if (!result[0]) throw new Error("未找到可读取的版本，请刷新列表。");
    entry.value = item;
    copies.value = result;
    select(result[0]);
    versionConfirmed.value = item.source !== "imported";
  } catch (cause) {
    error.value = errorText(cause);
  } finally {
    loading.value = false;
  }
}

async function checkOperation(id: string) {
  if (loading.value || exporting.value) return;
  exporting.value = true;
  message.value = error.value = "";
  try {
    const result = await props.recovery.checkOperation(id);
    await refresh();
    message.value = result;
    emit("checked");
  } catch (cause) {
    // Publication may have advanced, including a new plan digest.
    await refresh();
    error.value = [error.value, errorText(cause)].filter(Boolean).join(" ");
  } finally {
    exporting.value = false;
  }
}
async function pickArchive() {
  if (exporting.value || loading.value) return;
  exporting.value = true;
  message.value = error.value = "";
  try {
    const item = await props.recovery.pickArchive();
    if (!item) {
      message.value = "已取消导入。";
      return;
    }
    preview.value = item.id;
    if (disposed) {
      release();
      return;
    }
    await inspect(item);
    if (!entry.value) release();
  } catch (cause) {
    error.value = errorText(cause);
  } finally {
    exporting.value = false;
    await nextTick();
    backButton.value?.focus();
  }
}
async function keepArchive() {
  if (!preview.value || exporting.value) return;
  exporting.value = true;
  message.value = error.value = "";
  try {
    const added = await props.recovery.keepArchive(preview.value);
    exporting.value = false;
    back();
    await refresh();
    message.value = added ? "已加入本机恢复中心。" : "本机已有相同归档，没有重复保存。";
  } catch (cause) {
    error.value = "请保留外部备份。" + errorText(cause);
  } finally {
    exporting.value = false;
  }
}
function removable() {
  return (
    !preview.value && (entry.value?.source === "archive" || entry.value?.source === "imported")
  );
}
async function exportCopy() {
  if (entry.value?.source === "imported" && !versionConfirmed.value) return;
  const version = entry.value?.source === "damaged" ? "raw" : selected.value?.version;
  if (!entry.value || !version || exporting.value) return;
  exporting.value = true;
  message.value = error.value = "";
  try {
    const name = await props.recovery.exportCopy(entry.value.id, version);
    message.value = name ? "已另存并核对「" + name + "」" : "已取消另存。";
  } catch (cause) {
    error.value =
      cause instanceof HostError && cause.code === "stale"
        ? cause.message
        : "未能确认副本，本次另存未清理记录。" + errorText(cause);
  } finally {
    exporting.value = false;
  }
}

async function prepareRemoval() {
  if (!entry.value || !removable() || exporting.value) return;
  exporting.value = true;
  message.value = error.value = "";
  try {
    backup.value = await props.recovery.backupArchive(entry.value.id);
    if (!backup.value) message.value = "已取消备份。";
  } catch (cause) {
    error.value = "无法确认完整备份，未移除归档。" + errorText(cause);
  } finally {
    exporting.value = false;
    await nextTick();
    keepButton.value?.focus();
  }
}

async function removeArchive() {
  if (!entry.value || !removable() || !backup.value || exporting.value) return;
  exporting.value = true;
  error.value = "";
  try {
    await props.recovery.removeArchive(entry.value.id, backup.value);
  } catch (cause) {
    error.value = "未能确认移除，请刷新核对。" + errorText(cause);
    return;
  } finally {
    exporting.value = false;
  }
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
        :disabled="exporting"
        @click="back"
      >
        <UiIcon name="chevron-left" />
      </UiIconButton>
      <strong>{{ preview ? "导入预览" : entry ? sources[entry.source] : "本机恢复中心" }}</strong>
      <div class="recovery-actions">
        <UiIconButton
          v-if="!entry"
          label="刷新记录"
          :disabled="loading || exporting"
          @click="refresh"
        >
          <UiIcon name="refresh-cw" />
        </UiIconButton>
        <UiIconButton label="关闭恢复中心" :disabled="exporting" @click="emit('close')">
          <UiIcon name="x" />
        </UiIconButton>
      </div>
    </div>
    <div class="recovery-body">
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="message" role="status">{{ message }}</p>
      <template v-if="entry">
        <p v-if="entry.source === 'imported'" role="note">
          {{
            entry.integrity === "checksum"
              ? "内附 SHA-256 与记录字节一致。"
              : "旧版仅校验格式，无法确认内容是否被修改。"
          }}来源和设备信息由文件声明，未经认证。不会回写原书库。
        </p>
        <strong>{{ entry.relPath }}</strong>
        <p>
          {{ size(entry.byteCount)
          }}<template v-if="entry.savedAtMs !== null">
            · {{ formatRecoveryTime(entry.savedAtMs) }} · {{ entry.deviceName }}</template
          >
        </p>
        <details>
          <summary>来源书库</summary>
          {{ entry.tree }}
        </details>
        <template v-if="backup">
          <strong>移除这份本机归档？</strong>
          <p>
            已备份全部版本至「{{
              backup.name
            }}」。确认后会再次校验副本，再移除本机记录。移除后无法在恢复中心查看，请妥善保存备份。
          </p>
          <p>{{ backup.tree }}</p>
          <UiButton ref="keepButton" block :disabled="exporting" @click="back"
            >保留本机归档</UiButton
          >
          <UiButton block variant="danger" :disabled="exporting" @click="removeArchive"
            >确认移除本机归档</UiButton
          >
        </template>
        <template v-else-if="entry.source === 'damaged'">
          <p>
            无法验证记录内容或来源。只可原样导出为 .bin 文件，可能含有私人书稿和路径。请选择可信的
            LoreSAF- 测试目录。
          </p>
          <UiButton block variant="primary" :disabled="exporting" @click="exportCopy"
            >导出原始字节</UiButton
          >
        </template>
        <template v-else-if="selected">
          <div class="lore-mobile-sheet-tabs" aria-label="记录版本">
            <button
              v-for="copy in copies"
              :key="copy.version"
              type="button"
              class="lore-mobile-panel-tab"
              :class="{ active: selected === copy }"
              :aria-pressed="selected === copy"
              :disabled="exporting"
              @click="select(copy)"
            >
              {{ entry.source === "draft" ? "编辑草稿" : versions[copy.version] }}
            </button>
          </div>
          <p>
            {{ selected.encoding }}{{ selected.bom ? " · BOM" : "" }} · {{ selected.newline }} ·
            {{ selected.byteCount }} 字节
          </p>
          <p v-if="selected.lossy" role="alert">部分字符无法准确显示。另存时保留原始字节。</p>
          <pre v-if="selected.byteCount" :key="selected.version" tabindex="0">{{
            selected.content
          }}</pre>
          <p v-else>此版本为空文件。</p>
          <p>选择 LoreSAF- 开头的测试目录。只新建副本，保留原文件和恢复记录。</p>
          <p v-if="!versionConfirmed">请点选上方的版本，再另存副本。</p>
          <UiButton
            block
            variant="primary"
            :disabled="exporting || !versionConfirmed"
            @click="exportCopy"
          >
            <UiIcon name="download" :size="17" />
            另存此版本
          </UiButton>
          <template v-if="preview">
            <p>加入后独立保留全部版本，不会替换现有草稿。关闭预览将放弃本次导入。</p>
            <UiButton block :disabled="exporting" @click="keepArchive">加入本机恢复中心</UiButton>
          </template>
          <template v-else-if="removable()">
            <p>
              完整 JSON 备份含全部版本及书库路径。请保存到可信目录，备份后可选择是否移除本机归档。
            </p>
            <UiButton ref="backupButton" block :disabled="exporting" @click="prepareRemoval"
              >备份完整归档</UiButton
            >
          </template>
        </template>
      </template>
      <template v-else>
        <section v-for="op in inventory?.operations" :key="op.id" class="pending-operation">
          <strong>待核对 · {{ operations[op.kind] }}</strong>
          <p>{{ op.tree }}</p>
          <p v-if="op.kind === 'damaged'" role="alert">
            无法确认影响范围，已保留计划并暂停这座书库的编辑和结构操作。请先另存可恢复的版本。
          </p>
          <template v-else>
            <p v-if="op.from">原位置　{{ op.from }}</p>
            <p>目标位置　{{ op.to }}</p>
            <details v-if="op.protected.length">
              <summary>受保护的记录（{{ op.protected.length }}）</summary>
              <p v-for="record in op.protected" :key="record">{{ record }}</p>
            </details>
            <p>
              {{
                op.publishing ? "正在迁移本机记录。" : ""
              }}核对时重新读取目录和内容，仅在结果明确时完成本机处理。不会再次改名或新建。
            </p>
            <UiButton block :disabled="loading || exporting" @click="checkOperation(op.id)"
              >重新核对并继续</UiButton
            >
          </template>
        </section>
        <UiButton ref="importButton" block :disabled="loading || exporting" @click="pickArchive"
          >选择完整归档备份</UiButton
        >
        <p>
          仅预览 Lore 完整 JSON（最多 8
          MiB）。卸载、清除数据或设备损坏会丢失本机记录，请在其他设备保留备份。
        </p>
        <template v-if="inventory">
          <strong>{{ inventory.entries.length }} 份记录 · {{ size(inventory.totalBytes) }}</strong>
          <p>
            其中中断归档
            {{ size(inventory.archiveBytes) }}，导入 {{ size(inventory.importedBytes ?? 0) }}，异常
            {{
              size(inventory.damagedBytes ?? 0)
            }}。记录不按时间自动删除。只有完整备份并确认后才能移除归档。
          </p>
          <p
            v-if="inventory.archiveBytes + (inventory.importedBytes ?? 0) >= 32 * 1024 ** 2"
            role="status"
          >
            归档已占用较多空间，建议备份后逐份核对。
          </p>
        </template>
        <p v-if="inventory?.unreadable" role="alert">
          有 {{ inventory.unreadable }} 项无法读取，未计入大小。
        </p>
        <p v-if="loading" role="status">正在读取…</p>
        <p v-else-if="inventory && !inventory.entries.length">暂无可读取的记录。</p>
        <button
          v-for="item in inventory?.entries.slice(0, visible)"
          :key="item.id"
          type="button"
          class="recovery-row"
          :disabled="loading || exporting"
          @click="inspect(item)"
        >
          <span>{{ item.relPath }}</span>
          <small
            >{{ sources[item.source] }} · {{ size(item.byteCount)
            }}<template v-if="item.savedAtMs !== null">
              · {{ formatRecoveryTime(item.savedAtMs) }}</template
            ></small
          >
          <UiIcon name="chevron-right" :size="16" />
        </button>
        <UiButton
          v-if="inventory && inventory.entries.length > visible"
          block
          @click="visible += pageSize"
          >显示更多记录</UiButton
        >
      </template>
    </div>
  </UiSheet>
</template>

<style scoped>
.pending-operation {
  padding: 12px;
  margin-bottom: 14px;
  background: var(--lore-surface-low);
  border-radius: var(--lore-radius-md);
}
.recovery-actions {
  display: flex;
  margin-left: auto;
}
.recovery-body {
  overflow-wrap: anywhere;
}
.recovery-body p,
details,
small {
  margin: 4px 0 12px;
  color: var(--lore-muted);
  font-size: 13px;
  line-height: 1.6;
}
.recovery-body [role="alert"] {
  color: var(--lore-error);
}
.recovery-body [role="status"] {
  color: var(--lore-primary);
}
.recovery-body .ui-button + .ui-button {
  margin-top: 10px;
}
.recovery-row {
  display: grid;
  width: 100%;
  grid-template-columns: 1fr auto;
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
  margin: 0;
}
.recovery-row .ui-icon {
  grid-column: 2;
  grid-row: 1 / 3;
  color: var(--lore-muted);
}
pre {
  max-height: 26dvh;
  min-height: 11dvh;
  overflow: auto;
  background: var(--lore-surface-low);
  padding: 12px;
  border-radius: var(--lore-radius-md);
  font: 16px/1.75 var(--lore-font-ui);
  white-space: pre-wrap;
  user-select: text;
}
</style>
