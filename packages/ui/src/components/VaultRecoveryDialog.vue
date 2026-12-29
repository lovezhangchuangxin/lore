<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type {
  DraftCatalog,
  DraftEntry,
  DraftPreview,
  DraftState,
  RenameAbandonCatalog,
} from "@loreapp/host";
import { getWorkbenchRuntime } from "../runtime";
import { errorText, formatRecoveryTime, sourceStem } from "../workbench/format";
import { useModalFocus } from "./modal-focus";
import UiButton from "./ui/UiButton.vue";
import UiIcon from "./ui/UiIcon.vue";
import UiIconButton from "./ui/UiIconButton.vue";

withDefaults(defineProps<{ sheet?: boolean }>(), { sheet: false });
const emit = defineEmits<{ close: []; exported: [] }>();
const store = getWorkbenchRuntime().workbench;
const { pendingRename, operationUncertain, needsReview, busy, loading, canExportDraft } = store;
const labels = {
  matching: "原稿版本一致",
  orphan: "找不到原稿",
  changed: "原稿已变化",
  unverified: "归属待核对",
  unknown: "无法识别",
} as const satisfies Record<DraftState, string>;
const root = ref<HTMLElement | null>(null);
const catalog = shallowRef<DraftCatalog>();
const abandonCatalog = shallowRef<RenameAbandonCatalog>();
const preview = shallowRef<DraftPreview>();
const selected = ref<string>();
const title = ref("");
const query = ref("");
const limit = ref(40);
const scanning = ref(false);
const message = ref("");
const error = ref("");
const composing = ref(false);
const confirmDiscard = ref(false);
const confirmAbandon = ref(false);
let task = 0;
let disposed = false;
const locked = computed(() => busy.value || loading.value);
const canDiscardDraft = computed(() => {
  const state = preview.value?.entry.state;
  return (
    !operationUncertain.value &&
    preview.value?.content !== null &&
    (state === "orphan" || state === "changed")
  );
});
const entries = computed(() => {
  const term = query.value.trim().toLowerCase().normalize();
  return (catalog.value?.entries ?? []).filter(
    (entry) =>
      !term ||
      [entry.relPath, entry.deviceName, labels[entry.state], entry.location].some((value) =>
        value?.toLowerCase().normalize().includes(term),
      ),
  );
});
watch(query, () => {
  limit.value = 40;
});
watch(
  () => pendingRename.value?.abandon?.token,
  () => {
    confirmAbandon.value = false;
  },
);
watch(loading, (value) => {
  if (value) emit("close");
});

function back() {
  if (locked.value) return;
  if (!selected.value) return emit("close");
  const id = selected.value;
  ++task;
  selected.value = undefined;
  preview.value = undefined;
  scanning.value = false;
  error.value = "";
  confirmDiscard.value = false;
  confirmAbandon.value = false;
  void nextTick(() => {
    const button = Array.from(
      root.value?.querySelectorAll<HTMLButtonElement>("[data-draft]") ?? [],
    ).find((item) => item.dataset.draft === id);
    (button ?? root.value)?.focus();
  });
}

defineExpose({ back });
useModalFocus(root, back, () => locked.value);
onBeforeUnmount(() => {
  disposed = true;
  ++task;
});
onMounted(() => void refresh());

async function refresh() {
  if (locked.value) return;
  const current = ++task;
  error.value = "";
  scanning.value = true;
  catalog.value = undefined;
  abandonCatalog.value = undefined;
  preview.value = undefined;
  selected.value = undefined;
  confirmDiscard.value = false;
  confirmAbandon.value = false;
  const [plan, drafts, abandons] = await Promise.allSettled([
    store.refreshPlan(),
    store.listDrafts(),
    store.listRenameAbandons(),
  ]);
  if (current !== task) return;
  scanning.value = false;
  if (drafts.status === "fulfilled") catalog.value = drafts.value;
  if (abandons.status === "fulfilled") abandonCatalog.value = abandons.value;
  for (const result of [plan, drafts, abandons]) {
    if (result.status === "rejected") error.value += errorText(result.reason) + " ";
  }
}

async function inspect(entry: DraftEntry) {
  if (locked.value) return;
  const current = ++task;
  selected.value = entry.id;
  scanning.value = true;
  error.value = message.value = "";
  confirmDiscard.value = false;
  preview.value = undefined;
  void nextTick(() => root.value?.querySelector<HTMLElement>("[data-back]")?.focus());
  try {
    const detail = await store.inspectDraft(entry.id);
    if (current !== task) return;
    preview.value = detail;
    title.value = sourceStem(detail.entry.relPath) + "（恢复）";
  } catch (cause) {
    if (current === task) error.value = errorText(cause);
  } finally {
    if (current === task) scanning.value = false;
  }
}

async function resolvePlan() {
  const plan = pendingRename.value;
  if (locked.value || scanning.value || !plan?.token) return;
  const ok = await store.reconcileRename(plan.token);
  if (disposed) return;
  if (ok) {
    message.value = store.errorMessage.value ?? "已核对改名结果。请检查目录和草稿位置。";
    await refresh();
  } else error.value = store.errorMessage.value ?? "核对未完成，原件已保留。";
}

async function abandonPlan() {
  const offer = pendingRename.value?.abandon;
  if (!offer || locked.value || scanning.value || !confirmAbandon.value) return;
  const result = await store.abandonRename(offer.token);
  if (disposed) return;
  confirmAbandon.value = false;
  if (result) {
    const summary = `已放弃未完成改名。原始计划已保存为证据 ${result.record.id}（${result.record.evidenceBytes} 字节，SHA-256 ${result.record.evidenceSha256}）。正文和草稿未改动。`;
    await refresh();
    if (disposed) return;
    message.value = summary;
    if (result.warning) {
      error.value = [error.value, result.warning].filter(Boolean).join(" ");
    }
    return;
  }
  const reason = store.errorMessage.value ?? "未能放弃改名，原件已保留。";
  await refresh();
  if (disposed) return;
  if (operationUncertain.value) {
    message.value = reason;
  } else {
    error.value = [reason, error.value].filter(Boolean).join(" ");
  }
}

async function acknowledge() {
  if (locked.value || scanning.value) return;
  const ok = await store.acknowledgeUncertain();
  if (disposed) return;
  if (ok) {
    message.value = "已重新扫描书库，未重复执行上次操作。";
    await refresh();
  } else error.value = store.errorMessage.value ?? "仍有待核对的操作。";
}

async function discardDraft() {
  const detail = preview.value;
  if (!detail || !canDiscardDraft.value || locked.value || scanning.value || !confirmDiscard.value)
    return;
  const ok = await store.discardDraft(detail.entry.id, detail.entry.relPath);
  if (disposed) return;
  confirmDiscard.value = false;
  if (ok) {
    selected.value = undefined;
    preview.value = undefined;
    message.value = "已删除这份草稿，原稿未改变。";
    error.value = "";
    await refresh();
  } else if (operationUncertain.value) {
    back();
    await refresh();
  } else {
    error.value = store.errorMessage.value ?? "未能删除草稿，请重新核对。";
  }
}

async function exportDraft() {
  const detail = preview.value;
  if (!detail || detail.content === null || !title.value.trim() || composing.value || locked.value)
    return;
  const ok = await store.saveDraftAs(detail.entry.id, title.value.trim());
  if (disposed) return;
  if (ok) {
    emit("exported");
    emit("close");
  } else if (operationUncertain.value) {
    back();
    await refresh();
  } else error.value = store.errorMessage.value ?? "未能另存，请重新核对草稿。";
}
</script>

<template>
  <div :class="sheet ? 'lore-mobile-sheet-backdrop' : 'lore-modal-backdrop'">
    <section
      ref="root"
      tabindex="-1"
      role="dialog"
      aria-modal="true"
      aria-label="书库恢复"
      class="lore-vault-recovery"
      :class="sheet ? 'lore-mobile-sheet' : 'lore-modal'"
    >
      <header>
        <UiButton
          v-if="selected"
          data-back
          variant="ghost"
          size="sm"
          :disabled="locked"
          @click="back"
          >返回列表</UiButton
        >
        <h2>{{ selected ? "草稿预览" : "书库恢复" }}</h2>
        <UiIconButton
          v-if="!selected"
          label="重新核对列表"
          :disabled="locked || scanning"
          @click="refresh"
          ><UiIcon name="rotate-ccw" :size="18"
        /></UiIconButton>
        <UiButton data-autofocus variant="ghost" size="sm" :disabled="locked" @click="emit('close')"
          >关闭</UiButton
        >
      </header>
      <p v-if="message" role="status">{{ message }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <template v-if="!selected">
        <section v-if="pendingRename" class="lore-recovery-task">
          <strong>有未完成的改名</strong>
          <p v-if="pendingRename.from && pendingRename.to">
            {{ pendingRename.from }} → {{ pendingRename.to }}
          </p>
          <p>{{ pendingRename.message }}</p>
          <UiButton v-if="pendingRename.token" :disabled="locked || scanning" @click="resolvePlan"
            >按计划核对并完成恢复</UiButton
          >
          <template v-if="pendingRename.abandon">
            <template v-if="confirmAbandon">
              <p role="alert">{{ pendingRename.abandon.message }}</p>
              <p>
                原始计划字节会先归档到本机证据目录，再解除写入隔离；不会移动或删除当前正文和草稿。
              </p>
              <UiButton variant="danger" :disabled="locked || scanning" @click="abandonPlan"
                >确认放弃并保存证据</UiButton
              >
              <UiButton
                variant="ghost"
                :disabled="locked || scanning"
                @click="confirmAbandon = false"
                >取消放弃</UiButton
              >
            </template>
            <UiButton
              v-else
              variant="danger-ghost"
              :disabled="locked || scanning"
              @click="confirmAbandon = true"
              >放弃未完成改名</UiButton
            >
          </template>
        </section>
        <section
          v-if="abandonCatalog && (abandonCatalog.entries.length || abandonCatalog.warnings.length)"
          class="lore-recovery-task"
        >
          <strong>已放弃的改名记录</strong>
          <p>原始计划字节保存在本机证据目录；当前正文和草稿未被移动或删除。</p>
          <p v-for="(warning, index) in abandonCatalog.warnings" :key="index" role="alert">
            {{ warning }}
          </p>
          <ul class="lore-draft-list">
            <li v-for="entry in abandonCatalog.entries" :key="entry.id">
              <strong>{{ entry.source }} · {{ entry.id }}</strong>
              <span v-if="entry.from && entry.to">{{ entry.from }} → {{ entry.to }}</span>
              <small
                >{{ formatRecoveryTime(entry.abandonedAtMs) }} · {{ entry.evidenceBytes }} 字节 ·
                SHA-256 {{ entry.evidenceSha256 }}</small
              >
              <small>{{ entry.message }}</small>
            </li>
          </ul>
        </section>
        <section v-if="operationUncertain" class="lore-recovery-task">
          <strong>操作结果待核对</strong>
          <p>
            {{ needsReview }} 核对前暂停新建、导入、改名和删除；{{
              canExportDraft ? "恢复草稿仍可另存到新的名称。" : "草稿另存也需先核对未决操作。"
            }}
          </p>
          <UiButton v-if="!pendingRename" :disabled="locked || scanning" @click="acknowledge"
            >我已核对实际文件</UiButton
          >
        </section>
        <p v-if="scanning" role="status">正在核对草稿与原稿…</p>
        <template v-else-if="catalog">
          <p v-for="(warning, index) in catalog.warnings" :key="index" role="alert">
            {{ warning }}
          </p>
          <p v-if="!catalog.entries.length">未找到可列出的草稿。</p>
          <template v-else>
            <p>按原路径和版本核对。可以预览或另存，原稿和草稿都会保留。</p>
            <label class="lore-field"
              ><input
                v-model="query"
                type="search"
                aria-label="搜索草稿"
                placeholder="搜索原路径、设备或状态"
            /></label>
            <p v-if="!entries.length">没有匹配的草稿。</p>
            <ul class="lore-draft-list">
              <li v-for="entry in entries.slice(0, limit)" :key="entry.id">
                <button
                  type="button"
                  :data-draft="entry.id"
                  :disabled="locked"
                  @click="inspect(entry)"
                >
                  <strong>{{ entry.relPath }}</strong>
                  <span :class="{ 'is-uncertain': entry.state !== 'matching' }">{{
                    labels[entry.state]
                  }}</span>
                  <small>{{
                    entry.savedAtMs === null
                      ? entry.location
                      : formatRecoveryTime(entry.savedAtMs) + " · " + entry.deviceName
                  }}</small>
                </button>
              </li>
            </ul>
            <UiButton v-if="entries.length > limit" block @click="limit += 40"
              >显示更多草稿</UiButton
            >
          </template>
        </template>
      </template>
      <p v-else-if="scanning" role="status">正在读取草稿…</p>
      <template v-else-if="preview">
        <strong>{{ preview.entry.relPath }}</strong>
        <p>
          {{ labels[preview.entry.state]
          }}<template v-if="preview.entry.savedAtMs !== null">
            · {{ formatRecoveryTime(preview.entry.savedAtMs) }} ·
            {{ preview.entry.deviceName }}</template
          >
        </p>
        <p class="lore-modal-note">记录位置为 {{ preview.entry.location }}</p>
        <p v-if="preview.content === null" role="alert">
          无法识别这份记录。原件已保留，请先备份后核对文件。
        </p>
        <template v-else>
          <pre tabindex="0">{{ preview.content || "（空白草稿）" }}</pre>
          <p v-if="preview.truncated">预览仅显示前 8192 个字符，另存会写出完整内容。</p>
          <div v-if="canDiscardDraft" class="lore-draft-danger">
            <template v-if="confirmDiscard">
              <p role="alert">删除后这份草稿无法恢复；原稿不会改变。</p>
              <UiButton variant="danger" :disabled="locked || scanning" @click="discardDraft"
                >确认删除草稿</UiButton
              >
              <UiButton
                variant="ghost"
                :disabled="locked || scanning"
                @click="confirmDiscard = false"
                >取消删除</UiButton
              >
            </template>
            <UiButton
              v-else
              variant="danger-ghost"
              :disabled="locked || scanning"
              @click="confirmDiscard = true"
              >删除这份草稿</UiButton
            >
          </div>
          <form v-if="canExportDraft" class="lore-form" @submit.prevent="exportDraft">
            <label class="lore-field"
              >新文档名
              <input
                v-model="title"
                type="text"
                :disabled="locked"
                @compositionstart="composing = true"
                @compositionend="composing = false"
              />
            </label>
            <p>保存到书库根目录，保留原稿和这份草稿。</p>
            <UiButton
              type="submit"
              variant="primary"
              :disabled="locked || !title.trim() || composing"
              >另存为新文档</UiButton
            >
          </form>
        </template>
      </template>
    </section>
  </div>
</template>

<style scoped>
.lore-vault-recovery {
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.55;
}
.lore-modal.lore-vault-recovery {
  width: min(580px, 100%);
}
.lore-vault-recovery header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-block-end: 12px;
}
.lore-vault-recovery h2 {
  flex: 1;
  margin: 0;
  font-size: var(--lore-font-size-title);
}
.lore-vault-recovery [role="alert"] {
  color: var(--lore-error);
}
.lore-vault-recovery pre {
  white-space: pre-wrap;
  user-select: text;
  margin: 12px 0;
  max-height: 28dvh;
  overflow-y: auto;
  overscroll-behavior: var(--lore-overscroll);
  font: inherit;
  padding: 12px;
  background: var(--lore-surface-low);
  border-radius: var(--lore-radius-md);
}
.lore-recovery-task {
  background: var(--lore-secondary-container);
  color: var(--lore-on-secondary-container);
  padding: 12px;
  margin: 12px 0;
  border-radius: var(--lore-radius-md);
}
.lore-recovery-task p {
  margin: 6px 0 10px;
}
.lore-draft-danger {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
}
.lore-draft-danger p {
  flex: 1 1 100%;
  margin: 0;
  color: var(--lore-error);
}
.lore-draft-list {
  list-style: none;
  margin: 12px 0;
  padding: 0;
}
.lore-draft-list button {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  text-align: left;
  gap: 4px 12px;
  width: 100%;
  padding: 12px 4px;
  color: inherit;
  font: inherit;
  border: 0;
  border-bottom: 1px solid var(--lore-border);
  background: none;
  cursor: pointer;
}
.lore-draft-list button:hover {
  background: var(--lore-surface-low);
}
.lore-draft-list button small {
  grid-column: 1 / -1;
  color: var(--lore-muted);
}
.lore-draft-list span {
  font-size: 13px;
  color: var(--lore-muted);
}
.lore-draft-list .is-uncertain {
  color: var(--lore-primary);
  font-weight: 600;
}
</style>
