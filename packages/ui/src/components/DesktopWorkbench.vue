<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";

import { useSlotSnapshot } from "@loreapp/ui-renderer-vue";
import type { ChapterSummary, DocumentSummary } from "@loreapp/host";

import EditorMount from "./EditorMount.vue";
import WelcomeView from "./WelcomeView.vue";
import VaultReviewNotice from "./VaultReviewNotice.vue";
import VaultRecoveryDialog from "./VaultRecoveryDialog.vue";
import WorkbenchDialogs from "./WorkbenchDialogs.vue";
import DesktopTopbar from "./desktop/DesktopTopbar.vue";
import DocumentContextBar from "./desktop/DocumentContextBar.vue";
import DocumentTabs from "./desktop/DocumentTabs.vue";
import LibrarySidebar from "./desktop/LibrarySidebar.vue";
import RightDock from "./desktop/RightDock.vue";
import WorkbenchStatusBar from "./desktop/WorkbenchStatusBar.vue";
import UiIcon from "./ui/UiIcon.vue";
import PaneSeparator from "./ui/PaneSeparator.vue";
import { isImeComposing } from "../ime";
import { getWorkbenchRuntime } from "../runtime";
import {
  deleteConfirmOptions,
  performEntryAction,
  renamePromptOptions,
} from "../workbench/actions";
import { sourceStem } from "../workbench/format";
import { PANE_METRICS } from "../workbench/layout";
import { useChapterTypography } from "../workbench/useChapterTypography";
import { useEntryDialogs } from "../workbench/useEntryDialogs";
import { usePaneLayout } from "../workbench/usePaneLayout";
import { useWorkbench } from "../workbench/useWorkbench";
import type { EntryTarget } from "../workbench/actions";

const {
  errorMessage,
  vaultPath,
  loading,
  operationUncertain,
  recoveryKind,
  busy,
  tree,
  importReport,
  clearImportReport,
  chooseVault,
  onCloseRequested,
  onQuitRequested,
  closeWindow,
  exitApp,
  isBookExpanded,
  toggleBook,
  isVolumeExpanded,
  toggleVolume,
  bookChapterCount,
  activeId,
  chapterSubtitle,
  selectChapter,
  openEntry,
  tabs,
  activateTab,
  closeTab,
  activeTab,
  retryTab,
  overwriteTab,
  reloadTab,
  discardPrompt,
  cancelDiscardClose,
  confirmDiscardClose,
  normalizePrompt,
  cancelNormalize,
  confirmNormalize,
  discardNormalizeClose,
  recoveryPrompt,
  restoreRecovery,
  discardRecovery,
  dismissRecovery,
  createBook,
  createVolume,
  createChapter,
  createDirectory,
  createDocument,
  prepareEntry,
  pickImportFile,
  importBook,
  importDocument,
  saveAsTab,
} = useWorkbench();

const recoveryOpen = ref(false);
const runtime = getWorkbenchRuntime();
const { modWarning } = runtime;
// Load and apply the device's chapter typography before the editor mounts.
useChapterTypography();
const panelEntries = useSlotSnapshot(runtime.kernel.slots.getRegistry(), "app.panels");
const hasPanels = computed(() => panelEntries.value.length > 0);

const {
  bodyEl,
  activePanel,
  resolved,
  showOverlay,
  railActive,
  overlayWidth,
  togglePanel,
  closePanel,
  startDrag,
  moveDrag,
  endDrag,
  cancelDrag,
  stepPane,
  resetPane,
  collapseSidebar,
  expandSidebar,
} = usePaneLayout(panelEntries);

// CSS consumes the same structural widths the layout math uses, so the rail,
// separators and overlay cannot drift away from the 480px editor guarantee.
const paneMetricsStyle = {
  "--lore-rail-width": `${PANE_METRICS.railWidth}px`,
  "--lore-left-separator-width": `${PANE_METRICS.leftSeparatorWidth}px`,
  "--lore-right-separator-width": `${PANE_METRICS.rightSeparatorWidth}px`,
};
const leftMax = computed(() =>
  Math.min(
    PANE_METRICS.leftMax,
    Math.max(
      PANE_METRICS.leftMin,
      resolved.value.sideSpace - (resolved.value.rightDocked ? resolved.value.rightWidth : 0),
    ),
  ),
);
const rightMax = computed(() =>
  Math.min(
    PANE_METRICS.rightMax,
    Math.max(
      PANE_METRICS.rightMin,
      resolved.value.sideSpace - (resolved.value.leftVisible ? resolved.value.leftWidth : 0),
    ),
  ),
);

let disposeCloseRequest: (() => void) | null = null;
let disposeQuitRequest: (() => void) | null = null;

function focusSoon(selector: string): void {
  void nextTick(() => {
    document.querySelector<HTMLElement>(selector)?.focus();
  });
}

function focusRailTab(id: string | null): void {
  void nextTick(() => {
    if (id === null) return;
    const railTabs = document.querySelectorAll<HTMLElement>(".lore-right-tab");
    for (const tab of railTabs) {
      if (tab.dataset.panelId === id) {
        tab.focus();
        return;
      }
    }
  });
}

function closePanelAndRestoreFocus(): void {
  const id = activePanel.value;
  closePanel();
  focusRailTab(id);
}

function collapseSidebarWithFocus(): void {
  collapseSidebar();
  focusSoon('.lore-topbar [aria-label="展开侧栏"]');
}

function expandSidebarWithFocus(): void {
  expandSidebar();
  focusSoon('.lore-sidebar-header [aria-label="收起侧栏"]');
}

function onOverlayKeydown(event: KeyboardEvent): void {
  if (!showOverlay.value || event.key !== "Escape") return;
  if (event.defaultPrevented || isImeComposing(event)) return;
  event.preventDefault();
  closePanelAndRestoreFocus();
}

/* ---------- Workbench actions ---------- */

const {
  prompt,
  confirm,
  dialogBusy,
  askPrompt,
  cancelPrompt,
  submitPrompt,
  askConfirm,
  cancelConfirm,
  submitConfirm,
} = useEntryDialogs(operationUncertain);

function newBook(): void {
  askPrompt({ title: "新建书", label: "书名", initial: "", confirmLabel: "新建" }, (name) =>
    createBook(name),
  );
}

function newRootDirectory(): void {
  askPrompt({ title: "新建目录", label: "目录名", initial: "", confirmLabel: "新建" }, (name) =>
    createDirectory(null, name),
  );
}

function newRootDocument(): void {
  askPrompt({ title: "新建文档", label: "文档名", initial: "", confirmLabel: "新建" }, (name) =>
    createDocument(null, name),
  );
}

function promptSaveAs(id: string): void {
  const tab = tabs.value.find((entry) => entry.id === id);
  if (!tab) return;
  askPrompt(
    { title: "另存为新文档", label: "文档名", initial: tab.title, confirmLabel: "另存为" },
    (title) => saveAsTab(id, title),
  );
}

function newChapterInBook(bookRelPath: string, volume: string | null): void {
  askPrompt(
    {
      title: volume ? `在“${volume}”新建章节` : "新建章节",
      label: "章节标题",
      initial: "",
      confirmLabel: "新建",
    },
    (title) => createChapter(bookRelPath, title, volume),
  );
}

async function renameTarget(target: EntryTarget, filename = false): Promise<void> {
  const kind = target.kind === "chapter" && !filename ? "retitle" : "rename";
  const operation = await prepareEntry(target.relPath, kind);
  if (operation) askPrompt(renamePromptOptions(target, filename), operation.apply);
}

async function deleteTarget(target: EntryTarget): Promise<void> {
  const operation = await prepareEntry(target.relPath, "delete");
  if (operation) askConfirm(deleteConfirmOptions(target), operation.apply);
}

async function importBookAtRoot(): Promise<void> {
  const source = await pickImportFile("book");
  if (source === null) return;
  askPrompt(
    { title: "导入 TXT 为书", label: "书名", initial: sourceStem(source), confirmLabel: "导入" },
    (name) => importBook(source, name),
  );
}

async function importDocumentInto(parentRelPath: string | null): Promise<void> {
  const source = await pickImportFile("document");
  if (source === null) return;
  await importDocument(source, parentRelPath, null);
}

function performAction(target: EntryTarget, id: string): void {
  performEntryAction(target, id, {
    prompt: askPrompt,
    createVolume,
    createChapter,
    createDirectory,
    createDocument,
    importDocumentInto,
    newChapterInBook,
    renameTarget,
    deleteTarget,
  });
}

function onSidebarCreate(kind: "new-book" | "new-document" | "new-directory"): void {
  if (kind === "new-book") newBook();
  else if (kind === "new-document") newRootDocument();
  else newRootDirectory();
}

function onSidebarImport(kind: "import-book" | "import-document"): void {
  if (kind === "import-book") void importBookAtRoot();
  else void importDocumentInto(null);
}

function openBookDocument(document: DocumentSummary): void {
  void openEntry(document.relPath, document.title);
}

function openBookChapter(chapter: ChapterSummary): void {
  void selectChapter(chapter);
}

const tabItems = computed(() =>
  tabs.value.map((tab) => ({
    id: tab.id,
    title: tab.title,
    kind: tab.kind,
    hasUnsaved: tab.hasUnsaved,
  })),
);

onMounted(() => {
  disposeCloseRequest = onCloseRequested(() => {
    void closeWindow();
  });
  disposeQuitRequest = onQuitRequested(() => {
    void exitApp();
  });
  window.addEventListener("keydown", onOverlayKeydown);
});

onBeforeUnmount(() => {
  disposeCloseRequest?.();
  disposeCloseRequest = null;
  disposeQuitRequest?.();
  disposeQuitRequest = null;
  window.removeEventListener("keydown", onOverlayKeydown);
});
</script>

<template>
  <div class="lore-app">
    <div v-if="errorMessage || modWarning" class="lore-error-banner" role="alert">
      <span>{{ errorMessage || modWarning }}</span>
      <button
        type="button"
        class="lore-link-button"
        @click="errorMessage ? (errorMessage = null) : (modWarning = null)"
      >
        关闭
      </button>
    </div>

    <VaultReviewNotice @open="recoveryOpen = true" />
    <WelcomeView v-if="vaultPath === null" :loading="loading || busy" @choose="chooseVault" />

    <template v-else>
      <DesktopTopbar
        :left-collapsed="!resolved.leftVisible"
        :recovery-disabled="busy || loading"
        @expand-sidebar="expandSidebarWithFocus"
        @recovery="recoveryOpen = true"
      />

      <div ref="bodyEl" class="lore-body" :style="paneMetricsStyle">
        <template v-if="resolved.leftVisible">
          <LibrarySidebar
            :style="{ width: `${resolved.leftWidth}px` }"
            :tree="tree"
            :vault-path="vaultPath"
            :active-id="activeId"
            :busy="busy"
            :is-book-expanded="isBookExpanded"
            :is-volume-expanded="isVolumeExpanded"
            :book-chapter-count="bookChapterCount"
            :chapter-subtitle="chapterSubtitle"
            @create="onSidebarCreate"
            @import="onSidebarImport"
            @switch-vault="chooseVault"
            @collapse="collapseSidebarWithFocus"
            @toggle-book="toggleBook"
            @toggle-volume="toggleVolume"
            @select-chapter="openBookChapter"
            @open-document="openBookDocument"
            @action="performAction"
          />
          <PaneSeparator
            class="lore-pane-separator--left"
            label="调整书库侧栏宽度"
            :value="resolved.leftWidth"
            :min="PANE_METRICS.leftMin"
            :max="leftMax"
            @start="startDrag('left')"
            @move="moveDrag"
            @end="endDrag"
            @cancel="cancelDrag"
            @reset="resetPane('left')"
            @step="stepPane('left', $event)"
          />
        </template>

        <main class="lore-main">
          <DocumentTabs
            :tabs="tabItems"
            :active-id="activeId"
            @activate="activateTab"
            @close="closeTab"
          />
          <DocumentContextBar v-if="activeTab" :path="activeTab.id" :kind="activeTab.kind" />
          <div
            id="lore-editor-panel"
            class="lore-editor-area"
            role="tabpanel"
            :aria-label="activeTab?.title ?? '编辑区'"
          >
            <EditorMount v-if="activeTab" :active-id="activeTab.id" />
            <div v-else class="lore-placeholder">
              <span class="lore-placeholder-tile" aria-hidden="true">
                <UiIcon name="book-open" :size="28" />
              </span>
              <h3>开始写作</h3>
              <p>从左侧选择章节或文档，或者新建 / 导入内容开始写作。</p>
            </div>
          </div>
          <WorkbenchStatusBar
            :active-tab="activeTab"
            :can-save-as="recoveryKind === 'records'"
            @retry="retryTab"
            @overwrite="overwriteTab"
            @reload="reloadTab"
            @save-as="promptSaveAs"
          />
        </main>

        <template v-if="resolved.rightDocked">
          <PaneSeparator
            class="lore-pane-separator--right"
            label="调整辅助面板宽度"
            :value="resolved.rightWidth"
            :min="PANE_METRICS.rightMin"
            :max="rightMax"
            @start="startDrag('right')"
            @move="moveDrag"
            @end="endDrag"
            @cancel="cancelDrag"
            @reset="resetPane('right')"
            @step="stepPane('right', $event)"
          />
          <RightDock
            mode="docked"
            :entries="panelEntries"
            :active-panel="activePanel"
            :panel-width="resolved.rightWidth"
            :tab-id="activeTab?.id ?? null"
            @select="togglePanel"
            @close="closePanelAndRestoreFocus"
          />
        </template>

        <RightDock
          v-else-if="hasPanels"
          mode="rail"
          :entries="panelEntries"
          :active-panel="railActive"
          :tab-id="activeTab?.id ?? null"
          @select="togglePanel"
        />

        <template v-if="showOverlay && hasPanels">
          <div
            class="lore-right-overlay-backdrop"
            aria-hidden="true"
            @click="closePanelAndRestoreFocus"
          />
          <RightDock
            mode="overlay"
            :entries="panelEntries"
            :active-panel="activePanel"
            :panel-width="overlayWidth"
            :tab-id="activeTab?.id ?? null"
            @close="closePanelAndRestoreFocus"
          />
        </template>
      </div>
    </template>

    <VaultRecoveryDialog v-if="recoveryOpen && vaultPath" @close="recoveryOpen = false" />
    <WorkbenchDialogs
      v-else
      :prompt="prompt"
      :confirm="confirm"
      :dialog-busy="dialogBusy"
      :import-report="importReport"
      :discard-prompt="discardPrompt"
      :normalize-prompt="normalizePrompt"
      :recovery-prompt="recoveryPrompt"
      @confirm-prompt="submitPrompt"
      @cancel-prompt="cancelPrompt"
      @confirm-confirm="submitConfirm"
      @cancel-confirm="cancelConfirm"
      @close-import-report="clearImportReport"
      @cancel-discard="cancelDiscardClose"
      @confirm-discard="confirmDiscardClose"
      @cancel-normalize="cancelNormalize"
      @confirm-normalize="confirmNormalize"
      @discard-normalize="discardNormalizeClose"
      @restore-recovery="recoveryPrompt && restoreRecovery(recoveryPrompt.id)"
      @discard-recovery="recoveryPrompt && discardRecovery(recoveryPrompt.id)"
      @dismiss-recovery="recoveryPrompt && dismissRecovery(recoveryPrompt.id)"
    />
  </div>
</template>
