<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { useSlotSnapshot } from "@loreapp/ui-renderer-vue";

import { searchPanelId } from "../workbench/search/controller";
import QuickJump from "./search/QuickJump.vue";
import { useSearchShortcuts } from "../workbench/search/shortcuts";
import WelcomeView from "./WelcomeView.vue";
import VaultReviewNotice from "./VaultReviewNotice.vue";
import VaultRecoveryDialog from "./VaultRecoveryDialog.vue";
import WorkbenchDialogs from "./WorkbenchDialogs.vue";
import MobileActionSheet from "./mobile/MobileActionSheet.vue";
import MobileBookView from "./mobile/MobileBookView.vue";
import MobileChapterView from "./mobile/MobileChapterView.vue";
import MobileDocumentView from "./mobile/MobileDocumentView.vue";
import MobileFolderView from "./mobile/MobileFolderView.vue";
import MobileLibraryView from "./mobile/MobileLibraryView.vue";
import LocalRecoverySheet from "./mobile/LocalRecoverySheet.vue";
import UiButton from "./ui/UiButton.vue";
import MobilePanelSheet from "./mobile/MobilePanelSheet.vue";
import MobileRootMenuSheet from "./mobile/MobileRootMenuSheet.vue";
import { getWorkbenchRuntime } from "../runtime";
import {
  actionsFor,
  type EntryAction,
  type EntryTarget,
  type EntryActionGroup,
} from "../workbench/actions";
import { useEntryActions } from "../workbench/useEntryActions";
import { useMobileLibraryLists } from "../workbench/useMobileLibraryLists";
import { useMobileNavigation } from "../workbench/useMobileNavigation";
import { useWorkbench } from "../workbench/useWorkbench";

const workbench = useWorkbench();
const {
  errorMessage,
  vaultPath,
  loading,
  busy,
  entryActionsDisabled,
  recoveryKind,
  tree,
  importReport,
  clearImportReport,
  chooseVault,
  exitApp,
  onBackButtonPress,
  activeTab,
  tabs,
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
  localRecovery,
  rescanVault,
  restoreRecovery,
  discardRecovery,
  dismissRecovery,
} = workbench;

const navigation = useMobileNavigation(workbench);
const { shell, librarySection } = useMobileLibraryLists(workbench, navigation);
const {
  screen,
  fromDocument,
  bookSection,
  selectedBook,
  selectedFolder,
  flatChapters,
  mode,
  readMode,
  tocOpen,
  tocSection,
  openTabsOpen,
  typographyOpen,
  hideKeyboard,
  goBack,
  openBook,
  openFolder,
  openChapter,
  openDocument,
  continueBook,
  openCreatedDocument,
  openCreatedChapter,
  backToLibrary,
  backToBook,
  toggleReadMode,
  toggleSourceMode,
  toggleToc,
  toggleOpenTabs,
  toggleTypography,
  switchToTab,
  closeOpenTab,
} = navigation;

const runtime = getWorkbenchRuntime();
const { modWarning } = runtime;
const { search } = workbench;
useSearchShortcuts(runtime);
const panels = useSlotSnapshot(runtime.kernel.slots.getRegistry(), "app.panels");
const { SlotKeyed } = runtime.slots;
// The built-in search panel has its own full-screen route and Back behavior.
const panelEntries = computed(() => panels.value.filter((p) => p.id !== searchPanelId));
const activePanel = ref<string | null>(null);
const panelSheetOpen = ref(false);
const rootMenu = ref<"create" | "more" | null>(null);
const recoveryOpen = ref(false);
const recoverySheet = ref<{ back(): void } | null>(null);
const actionTarget = ref<EntryTarget | null>(null);
const actionGroup = ref<EntryActionGroup>("all");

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
} = useEntryActions(workbench, {
  closeMenu: () => {
    rootMenu.value = null;
    actionTarget.value = null;
  },
  hideKeyboard,
  openCreatedDocument,
  openCreatedChapter,
  // Android picker IDs and native import cache names are not user-facing filenames.
  needsImportName: (source) => source.startsWith("content://"),
});

watch(panelEntries, (entries) => {
  if (entries.length === 0) {
    activePanel.value = null;
    panelSheetOpen.value = false;
    return;
  }
  if (!activePanel.value || !entries.some((entry) => entry.id === activePanel.value)) {
    activePanel.value = entries[0]?.id ?? null;
  }
});

const showLibrary = computed(() => {
  const current = screen.value;
  return (
    current.name === "library" ||
    (current.name === "book" && !selectedBook.value) ||
    (current.name === "folder" && !selectedFolder.value) ||
    (current.name === "chapter" && activeTab.value?.kind !== "chapter") ||
    (current.name === "document" && activeTab.value?.kind !== "document")
  );
});

const explicitOverwrite = computed(() => recoveryKind.value === "checkpoint");

function restoreActiveDraft(): void {
  const tab = recoveryPrompt.value;
  if (!tab) return;
  restoreRecovery(tab.id);
  if (explicitOverwrite.value) switchToTab(tab.id);
}

const allowed = computed(() => (localRecovery ? (tree.value?.safActions ?? {}) : undefined));

const actionItems = computed<readonly EntryAction[]>(() =>
  actionTarget.value ? actionsFor(actionTarget.value, allowed.value, actionGroup.value) : [],
);

function selectPanel(id: string): void {
  activePanel.value = id;
}

function togglePanelSheet(): void {
  if (panelEntries.value.length === 0) return;
  if (!panelSheetOpen.value) hideKeyboard();
  if (activePanel.value === null) activePanel.value = panelEntries.value[0]?.id ?? null;
  panelSheetOpen.value = !panelSheetOpen.value;
  tocOpen.value = false;
  openTabsOpen.value = false;
  typographyOpen.value = false;
}

// Mount the document page in the same render as the report, before the sheet takes focus.
watch(importReport, (report) => {
  if (report && !report.isBook) openCreatedDocument("read");
});

function continueSelectedBook(): void {
  if (selectedBook.value) void continueBook(selectedBook.value);
}

function openTarget(target: EntryTarget, group: EntryActionGroup = "all"): void {
  if (entryActionsDisabled.value || !actionsFor(target, allowed.value, group).length) return;
  actionGroup.value = group;
  hideKeyboard();
  actionTarget.value = target;
}

function chooseAction(id: string): void {
  if (entryActionsDisabled.value) return;
  const target = actionTarget.value;
  if (!actionItems.value.some((item) => item.id === id)) return;
  actionTarget.value = null;
  if (!target) return;
  void performAction(target, id);
}

let disposeBackButton: (() => void) | null = null;

function handleBack(): void {
  if (recoveryOpen.value) {
    recoverySheet.value?.back();
    return;
  }
  if (busy.value) return;
  if (recoveryPrompt.value) {
    dismissRecovery(recoveryPrompt.value.id);
    return;
  }
  if (normalizePrompt.value) {
    cancelNormalize();
    return;
  }
  if (discardPrompt.value) {
    cancelDiscardClose();
    return;
  }
  if (prompt.value) {
    cancelPrompt();
    return;
  }
  if (confirm.value) {
    cancelConfirm();
    return;
  }
  if (actionTarget.value) {
    actionTarget.value = null;
    return;
  }
  if (importReport.value) {
    clearImportReport();
    return;
  }
  if (rootMenu.value) {
    rootMenu.value = null;
    return;
  }
  if (panelSheetOpen.value) {
    panelSheetOpen.value = false;
    return;
  }
  if (openTabsOpen.value) {
    openTabsOpen.value = false;
    return;
  }
  if (tocOpen.value) {
    tocOpen.value = false;
    return;
  }
  if (typographyOpen.value) {
    typographyOpen.value = false;
    return;
  }
  if (search.handleBack()) return;
  if (screen.value.name === "chapter" && activeTab.value !== null) {
    if (!readMode.value && document.documentElement.dataset.imeVisible === "true") {
      hideKeyboard();
      return;
    }
    backToBook();
    return;
  }
  if (screen.value.name === "document") {
    if (document.documentElement.dataset.imeVisible === "true") {
      hideKeyboard();
      return;
    }
    hideKeyboard();
    goBack();
    return;
  }
  if (screen.value.name === "folder") {
    hideKeyboard();
    goBack();
    return;
  }
  if (screen.value.name === "book" && selectedBook.value !== undefined) {
    backToLibrary();
    return;
  }
  void exitApp();
}

onMounted(() => {
  if (/Android/i.test(navigator.userAgent)) {
    disposeBackButton = onBackButtonPress(handleBack);
  }
});

onBeforeUnmount(() => {
  disposeBackButton?.();
  disposeBackButton = null;
});
</script>

<template>
  <div ref="shell" class="lore-mobile">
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
    <WelcomeView v-if="vaultPath === null" :loading="loading || busy" @choose="chooseVault">
      <UiButton v-if="localRecovery" variant="ghost" @click="recoveryOpen = true">
        本机恢复中心
      </UiButton>
    </WelcomeView>

    <MobileLibraryView
      v-else-if="showLibrary"
      v-model:section="librarySection"
      :allowed="allowed"
      :tree="tree"
      :vault-path="vaultPath"
      :busy="entryActionsDisabled"
      :has-local-recovery="!!localRecovery"
      @open-local-recovery="recoveryOpen = true"
      @open-root-menu="rootMenu = $event"
      @new-book="newBook"
      @import-book="importBookAtRoot"
      @new-document="newDocument(null)"
      @new-directory="newDirectory(null)"
      @import-document="importDocumentInto(null)"
      @open-book="openBook($event, librarySection === 'files' ? 'materials' : 'manuscript')"
      @open-folder="openFolder"
      @open-document="openDocument"
      @action="openTarget"
    />

    <MobileBookView
      :allowed="allowed"
      v-else-if="screen.name === 'book' && selectedBook"
      v-model:section="bookSection"
      :book="selectedBook"
      :busy="entryActionsDisabled"
      @create="performAction"
      @back="backToLibrary"
      @continue="continueSelectedBook"
      @open-chapter="openChapter"
      @open-folder="openFolder"
      @open-document="openDocument"
      @action="openTarget"
    />

    <MobileFolderView
      v-else-if="screen.name === 'folder' && selectedFolder"
      :allowed="allowed"
      :busy="entryActionsDisabled"
      :folder="selectedFolder"
      @back="goBack"
      @open-folder="openFolder"
      @open-document="openDocument"
      @action="openTarget"
      @create="performAction"
    />

    <MobileChapterView
      v-else-if="screen.name === 'chapter' && activeTab && activeTab.kind === 'chapter'"
      :tab="activeTab"
      :chapters="flatChapters"
      :from-document="fromDocument"
      :tabs="tabs"
      :mode="mode"
      :has-panels="panelEntries.length > 0"
      :toc-open="tocOpen"
      :toc-section="tocSection"
      :typography-open="typographyOpen"
      :can-save-as="recoveryKind === 'records'"
      @back="search.handleBack() || backToBook()"
      @toggle-panel="togglePanelSheet"
      @toggle-read="toggleReadMode"
      @toggle-source="toggleSourceMode"
      @toggle-toc="toggleToc"
      @toggle-typography="toggleTypography"
      @close-typography="typographyOpen = false"
      @select-toc-section="tocSection = $event"
      @open-chapter="openChapter"
      @switch-tab="switchToTab"
      @close-tab="closeOpenTab"
      @retry="retryTab"
      @overwrite="overwriteTab"
      @reload="reloadTab"
      @save-as="promptSaveAs($event)"
    />

    <MobileDocumentView
      :allowed="allowed"
      v-else-if="screen.name === 'document' && activeTab && activeTab.kind === 'document'"
      :tab="activeTab"
      :tabs="tabs"
      :mode="mode"
      @toggle-read="toggleReadMode"
      @toggle-source="toggleSourceMode"
      :open-tabs-open="openTabsOpen"
      :can-save-as="recoveryKind === 'records'"
      @back="search.handleBack() || goBack()"
      @toggle-open-tabs="toggleOpenTabs"
      @switch-tab="switchToTab"
      @close-tab="closeOpenTab"
      @action="openTarget"
      @retry="retryTab"
      @overwrite="overwriteTab"
      @reload="reloadTab"
      @save-as="promptSaveAs($event)"
    />

    <SlotKeyed
      v-if="search.results.value"
      name="app.panels"
      :entry-key="searchPanelId"
      :slot-props="{ shell: 'mobile', tabId: activeTab?.id ?? null }"
    />
    <QuickJump v-if="search.jump.value" />
    <MobileRootMenuSheet
      v-if="rootMenu"
      :menu="rootMenu"
      :allowed="allowed"
      :busy="entryActionsDisabled"
      :has-panels="panelEntries.length > 0"
      :has-local-recovery="!!localRecovery"
      @choose-vault="chooseVault"
      @open-local-recovery="recoveryOpen = true"
      @toggle-panel="togglePanelSheet"
      @new-book="newBook"
      @new-document="newDocument(null)"
      @new-directory="newDirectory(null)"
      @import-book="importBookAtRoot"
      @import-document="importDocumentInto(null)"
      @close="rootMenu = null"
    />

    <MobilePanelSheet
      v-if="panelSheetOpen"
      :entries="panelEntries"
      :active-panel="activePanel"
      :active-tab-id="activeTab?.id ?? null"
      @select="selectPanel"
      @close="togglePanelSheet"
    />

    <MobileActionSheet
      v-if="actionTarget"
      :title="
        actionGroup === 'files' ? (allowed ? '新建' : '新建或导入') : `操作：${actionTarget.title}`
      "
      :actions="actionItems"
      @select="chooseAction"
      @cancel="actionTarget = null"
    />
    <LocalRecoverySheet
      v-if="localRecovery && recoveryOpen"
      ref="recoverySheet"
      :recovery="localRecovery"
      @checked="rescanVault"
      @close="recoveryOpen = false"
    />
    <VaultRecoveryDialog
      v-else-if="recoveryOpen && vaultPath"
      ref="recoverySheet"
      sheet
      @close="recoveryOpen = false"
      @exported="openCreatedDocument('read')"
    />
    <WorkbenchDialogs
      v-else
      sheet
      :prompt="prompt"
      :confirm="confirm"
      :dialog-busy="dialogBusy"
      :import-report="importReport"
      :discard-prompt="discardPrompt"
      :normalize-prompt="normalizePrompt"
      :recovery-prompt="recoveryPrompt"
      :explicit-overwrite="explicitOverwrite"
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
      @restore-recovery="restoreActiveDraft"
      @discard-recovery="recoveryPrompt && discardRecovery(recoveryPrompt.id)"
      @dismiss-recovery="recoveryPrompt && dismissRecovery(recoveryPrompt.id)"
    />
  </div>
</template>
