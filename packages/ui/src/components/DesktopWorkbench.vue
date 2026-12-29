<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { useSlotSnapshot } from "@loreapp/ui-renderer-vue";
import type { ChapterSummary, DocumentSummary } from "@loreapp/host";

import { searchPanelId } from "../workbench/search/controller";
import QuickJump from "./search/QuickJump.vue";
import { useSearchShortcuts } from "../workbench/search/shortcuts";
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
import { PANE_METRICS } from "../workbench/layout";
import { useChapterTypography } from "../workbench/useChapterTypography";
import { useEntryActions } from "../workbench/useEntryActions";
import { usePaneLayout } from "../workbench/usePaneLayout";
import { useEditorPresentation } from "../workbench/useEditorPresentation";
import { useWorkbench } from "../workbench/useWorkbench";

const workbench = useWorkbench();
const { mode, toggleSourceMode, showMode } = useEditorPresentation(workbench);
const {
  errorMessage,
  vaultPath,
  loading,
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
  activeId,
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
} = workbench;

const recoveryOpen = ref(false);
const runtime = getWorkbenchRuntime();
const { modWarning } = runtime;
const { search } = workbench;
useSearchShortcuts(runtime);
onBeforeUnmount(
  search.nav.attach({
    mobile: false,
    overlay: () => showOverlay.value,
    context: () => activeId.value,
    mode: () => (activeId.value ? mode.value : null),
    show: (_, value) => showMode(value),
    leaveFile() {},
  }),
);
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

watch(
  search.results,
  (show) => {
    if (show && railActive.value !== searchPanelId) togglePanel(searchPanelId);
    if (!show && activePanel.value === searchPanelId) closePanel();
  },
  { immediate: true },
);
watch(railActive, (id, previous) => {
  if (id === searchPanelId && !search.results.value) search.open("search");
  else if (previous === searchPanelId && id !== searchPanelId && search.results.value)
    search.closeResults();
});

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
  cancelPrompt,
  submitPrompt,
  cancelConfirm,
  submitConfirm,
  newBook,
  newDocument,
  newDirectory,
  promptSaveAs,
  importBookAtRoot,
  importDocumentInto,
  performAction,
} = useEntryActions(workbench);

function onSidebarCreate(kind: "new-book" | "new-document" | "new-directory"): void {
  if (kind === "new-book") newBook();
  else if (kind === "new-document") newDocument(null);
  else newDirectory(null);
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
            :key="workbench.vaultAttachment.value ?? undefined"
            :style="{ width: `${resolved.leftWidth}px` }"
            :tree="tree"
            :vault-path="vaultPath"
            @create="onSidebarCreate"
            @import="onSidebarImport"
            @switch-vault="chooseVault"
            @collapse="collapseSidebarWithFocus"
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
          <DocumentContextBar
            v-if="activeTab"
            :mode="mode"
            @toggle-source="toggleSourceMode"
            :path="activeTab.id"
            :kind="activeTab.kind"
          />
          <div
            id="lore-editor-panel"
            class="lore-editor-area"
            role="tabpanel"
            :aria-label="activeTab?.title ?? '编辑区'"
          >
            <EditorMount v-if="activeTab" :mode="mode" :active-id="activeTab.id" />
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

    <QuickJump v-if="search.jump.value" />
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
