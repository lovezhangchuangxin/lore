<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { useSlotSnapshot } from "@loreapp/ui-renderer-vue";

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
  deleteConfirmOptions,
  performEntryAction,
  renamePromptOptions,
  type ConfirmOptions,
  type EntryAction,
  type EntryTarget,
  type PromptOptions,
} from "../workbench/actions";
import { sourceStem } from "../workbench/format";
import { useEntryDialogs } from "../workbench/useEntryDialogs";
import { useMobileNavigation } from "../workbench/useMobileNavigation";
import { useWorkbench } from "../workbench/useWorkbench";

const {
  errorMessage,
  vaultPath,
  loading,
  busy,
  operationUncertain,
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

const {
  screen,
  selectedBook,
  selectedFolder,
  flatChapters,
  readBlocks,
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
  toggleToc,
  toggleOpenTabs,
  toggleTypography,
  switchToTab,
  closeOpenTab,
} = useMobileNavigation();

const runtime = getWorkbenchRuntime();
const { modWarning } = runtime;
const panelEntries = useSlotSnapshot(runtime.kernel.slots.getRegistry(), "app.panels");
const activePanel = ref<string | null>(null);
const panelSheetOpen = ref(false);
const rootMenuOpen = ref(false);
const recoveryOpen = ref(false);
const recoverySheet = ref<{ back(): void } | null>(null);
const actionTarget = ref<EntryTarget | null>(null);
const chapterViewRef = ref<InstanceType<typeof MobileChapterView> | null>(null);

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
  if (explicitOverwrite.value) {
    if (readMode.value) toggleReadMode();
    void switchToTab(tab.id);
  }
}

const allowed = computed(() => (localRecovery ? (tree.value?.safActions ?? {}) : undefined));
const actionItems = computed<readonly EntryAction[]>(() =>
  actionTarget.value ? actionsFor(actionTarget.value, allowed.value) : [],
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

function openPrompt(options: PromptOptions, apply: (value: string) => Promise<boolean>): void {
  rootMenuOpen.value = false;
  hideKeyboard();
  askPrompt(options, apply);
}

function openConfirm(options: ConfirmOptions, apply: () => Promise<boolean>): void {
  hideKeyboard();
  askConfirm(options, apply);
}

async function createDocumentAndOpen(
  parentRelPath: string | null,
  title: string,
): Promise<boolean> {
  const ok = await createDocument(parentRelPath, title);
  if (ok) openCreatedDocument();
  return ok;
}

async function createChapterAndOpen(
  bookRelPath: string,
  title: string,
  volume: string | null,
): Promise<boolean> {
  const ok = await createChapter(bookRelPath, title, volume);
  if (ok) openCreatedChapter();
  return ok;
}

function newBook(): void {
  openPrompt({ title: "新建书", label: "书名", initial: "", confirmLabel: "新建" }, (name) =>
    createBook(name),
  );
}

function newRootDirectory(): void {
  openPrompt({ title: "新建目录", label: "目录名", initial: "", confirmLabel: "新建" }, (name) =>
    createDirectory(null, name),
  );
}

function newRootDocument(): void {
  openPrompt({ title: "新建文档", label: "文档名", initial: "", confirmLabel: "新建" }, (name) =>
    createDocumentAndOpen(null, name),
  );
}

function promptSaveAs(id: string, title = ""): void {
  const tab = tabs.value.find((entry) => entry.id === id);
  if (!tab) return;
  openPrompt(
    {
      title: "另存为新文档",
      label: "文档名",
      initial: title || tab.title,
      confirmLabel: "另存为",
    },
    (next) => saveAsTab(id, next),
  );
}

async function importBookAtRoot(): Promise<void> {
  rootMenuOpen.value = false;
  const source = await pickImportFile("book");
  if (source === null) return;
  openPrompt(
    { title: "导入 TXT 为书", label: "书名", initial: sourceStem(source), confirmLabel: "导入" },
    (name) => importBook(source, name),
  );
}

async function importDocumentInto(parentRelPath: string | null): Promise<void> {
  rootMenuOpen.value = false;
  const source = await pickImportFile("document");
  if (source === null) return;
  await importDocument(source, parentRelPath, null);
}

// Mount the document page in the same render as the report, before the sheet takes focus.
watch(importReport, (report) => {
  if (report && !report.isBook) openCreatedDocument();
});

function continueSelectedBook(): void {
  if (selectedBook.value) void continueBook(selectedBook.value);
}

function handleToggleRead(): void {
  toggleReadMode();
  if (!readMode.value) {
    void nextTick(() => chapterViewRef.value?.focusEditor());
  }
}

function openTarget(target: EntryTarget): void {
  if (busy.value || !actionsFor(target, allowed.value).length) return;
  hideKeyboard();
  actionTarget.value = target;
}

async function renameTarget(target: EntryTarget, filename = false): Promise<void> {
  const kind = target.kind === "chapter" && !filename ? "retitle" : "rename";
  const operation = await prepareEntry(target.relPath, kind);
  if (operation) openPrompt(renamePromptOptions(target, filename), operation.apply);
}

async function deleteTarget(target: EntryTarget): Promise<void> {
  const operation = await prepareEntry(target.relPath, "delete");
  if (operation) openConfirm(deleteConfirmOptions(target), operation.apply);
}

function newChapterInBook(bookRelPath: string, volume: string | null): void {
  openPrompt(
    {
      title: volume ? `在“${volume}”新建章节` : "新建章节",
      label: "章节标题",
      initial: "",
      confirmLabel: "新建",
    },
    (title) => createChapterAndOpen(bookRelPath, title, volume),
  );
}

function chooseAction(id: string): void {
  const target = actionTarget.value;
  if (!actionItems.value.some((item) => item.id === id)) return;
  actionTarget.value = null;
  if (!target) return;
  performEntryAction(target, id, {
    prompt: openPrompt,
    createVolume,
    createChapter: createChapterAndOpen,
    createDirectory,
    createDocument: createDocumentAndOpen,
    importDocumentInto,
    newChapterInBook,
    renameTarget,
    deleteTarget,
  });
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
  if (rootMenuOpen.value) {
    rootMenuOpen.value = false;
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
  <div class="lore-mobile">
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
      :allowed="allowed"
      v-else-if="showLibrary"
      :tree="tree"
      :vault-path="vaultPath"
      :busy="busy"
      :loading="loading"
      :has-panels="panelEntries.length > 0"
      :has-local-recovery="!!localRecovery"
      @open-local-recovery="recoveryOpen = true"
      @open-root-menu="rootMenuOpen = true"
      @choose-vault="chooseVault"
      @toggle-panel="togglePanelSheet"
      @new-book="newBook"
      @import-book="importBookAtRoot"
      @new-document="newRootDocument"
      @import-document="importDocumentInto(null)"
      @open-book="openBook"
      @open-folder="openFolder"
      @open-document="openDocument"
      @action="openTarget"
    />

    <MobileBookView
      :allowed="allowed"
      v-else-if="screen.name === 'book' && selectedBook"
      :book="selectedBook"
      @back="backToLibrary"
      @continue="continueSelectedBook"
      @open-chapter="openChapter"
      @open-folder="openFolder"
      @open-document="openDocument"
      @action="openTarget"
    />

    <MobileFolderView
      :allowed="allowed"
      v-else-if="screen.name === 'folder' && selectedFolder"
      :folder="selectedFolder"
      @back="goBack"
      @open-folder="openFolder"
      @open-document="openDocument"
      @action="openTarget"
    />

    <MobileChapterView
      v-else-if="screen.name === 'chapter' && activeTab && activeTab.kind === 'chapter'"
      ref="chapterViewRef"
      :tab="activeTab"
      :chapters="flatChapters"
      :tabs="tabs"
      :blocks="readBlocks"
      :read-mode="readMode"
      :has-panels="panelEntries.length > 0"
      :toc-open="tocOpen"
      :toc-section="tocSection"
      :typography-open="typographyOpen"
      :can-save-as="recoveryKind === 'records'"
      @back="backToBook"
      @toggle-panel="togglePanelSheet"
      @toggle-read="handleToggleRead"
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
      :open-tabs-open="openTabsOpen"
      :can-save-as="recoveryKind === 'records'"
      @back="goBack"
      @toggle-open-tabs="toggleOpenTabs"
      @switch-tab="switchToTab"
      @close-tab="closeOpenTab"
      @action="openTarget"
      @retry="retryTab"
      @overwrite="overwriteTab"
      @reload="reloadTab"
      @save-as="promptSaveAs($event)"
    />

    <MobileRootMenuSheet
      :allowed="allowed"
      v-if="rootMenuOpen"
      @new-book="newBook"
      @new-document="newRootDocument"
      @new-directory="newRootDirectory"
      @import-book="importBookAtRoot"
      @import-document="importDocumentInto(null)"
      @close="rootMenuOpen = false"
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
      :title="`操作：${actionTarget.title}`"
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
      @exported="openCreatedDocument"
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
