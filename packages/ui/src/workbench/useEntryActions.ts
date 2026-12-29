import { watch } from "vue";

import type { WorkbenchRuntime } from "../runtime";
import {
  deleteConfirmOptions,
  renamePromptOptions,
  type EntryTarget,
  type PromptOptions,
} from "./actions";
import { sourceStem } from "./format";
import { useEntryDialogs } from "./useEntryDialogs";

interface EntryNavigation {
  needsImportName?(source: string): boolean;
  closeMenu?(): void;
  hideKeyboard?(): void;
  openCreatedDocument?(): void;
  openCreatedChapter?(): void;
}

/** Both shells bind a prompt to the same prepared operation until it is dismissed. */
export function useEntryActions(
  store: WorkbenchRuntime["workbench"],
  navigation: EntryNavigation = {},
) {
  const { askPrompt, askConfirm, ...dialogs } = useEntryDialogs(store.operationUncertain);
  const { vaultAttachment, entryActionsDisabled } = store;

  watch(
    vaultAttachment,
    () => {
      dialogs.cancelPrompt();
      dialogs.cancelConfirm();
      navigation.closeMenu?.();
    },
    { flush: "sync" },
  );

  function prompt(options: PromptOptions, apply: (value: string) => Promise<boolean>) {
    const origin = vaultAttachment.value;
    if (!origin || entryActionsDisabled.value) return;
    navigation.closeMenu?.();
    navigation.hideKeyboard?.();
    askPrompt(
      options,
      async (value) =>
        vaultAttachment.value === origin && !entryActionsDisabled.value && apply(value),
    );
  }

  function newBook() {
    prompt({ title: "新建书", label: "书名", initial: "", confirmLabel: "新建" }, store.createBook);
  }

  function newDirectory(parent: string | null) {
    prompt({ title: "新建目录", label: "目录名", initial: "", confirmLabel: "新建" }, (name) =>
      store.createDirectory(parent, name),
    );
  }

  function newDocument(parent: string | null) {
    prompt(
      { title: "新建文档", label: "文档名", initial: "", confirmLabel: "新建" },
      async (name) => {
        const ok = await store.createDocument(parent, name);
        if (ok) navigation.openCreatedDocument?.();
        return ok;
      },
    );
  }

  function newChapter(book: string, volume: string | null) {
    prompt(
      {
        title: volume ? `在“${volume}”新建章节` : "新建章节",
        label: "章节标题",
        initial: "",
        confirmLabel: "新建",
      },
      async (title) => {
        const ok = await store.createChapter(book, title, volume);
        if (ok) navigation.openCreatedChapter?.();
        return ok;
      },
    );
  }

  function promptSaveAs(id: string) {
    const tab = store.tabs.value.find((entry) => entry.id === id);
    if (!tab) return;
    prompt(
      {
        title: "另存为新文档",
        label: "文档名",
        initial: tab.title,
        confirmLabel: "另存为",
      },
      (next) => store.saveAsTab(id, next),
    );
  }

  async function importBookAtRoot() {
    if (entryActionsDisabled.value) return;
    navigation.closeMenu?.();
    const source = await store.pickImportFile("book");
    if (source === null) return;
    prompt(
      {
        title: "导入 TXT 为书",
        label: "书名",
        initial: navigation.needsImportName?.(source) ? "" : sourceStem(source),
        confirmLabel: "导入",
      },
      (name) => store.importBook(source, name),
    );
  }

  async function importDocumentInto(parent: string | null) {
    if (entryActionsDisabled.value) return;
    navigation.closeMenu?.();
    const source = await store.pickImportFile("document");
    if (source === null) return;
    if (navigation.needsImportName?.(source)) {
      prompt({ title: "导入文档", label: "文档名", initial: "", confirmLabel: "导入" }, (name) =>
        store.importDocument(source, parent, name),
      );
      return;
    }
    await store.importDocument(source, parent, null);
  }

  async function performAction(target: EntryTarget, id: string) {
    if (entryActionsDisabled.value) return;
    const { relPath } = target;
    switch (id) {
      case "search":
        navigation.closeMenu?.();
        store.search.open("search", undefined, "file", relPath);
        return;
      case "new-chapter":
        if (target.bookRelPath) newChapter(target.bookRelPath, target.newChapterInVolume ?? null);
        return;
      case "new-volume":
        if (target.kind === "book") {
          prompt({ title: "新建卷", label: "卷名", initial: "", confirmLabel: "新建" }, (name) =>
            store.createVolume(relPath, name),
          );
        }
        return;
      case "new-document":
        return newDocument(relPath);
      case "new-directory":
        return newDirectory(relPath);
      case "import-document":
        return importDocumentInto(relPath);
      case "rename":
      case "rename-file": {
        const filename = id === "rename-file";
        if (filename && target.kind !== "chapter") return;
        const kind = target.kind === "chapter" && !filename ? "retitle" : "rename";
        const operation = await store.prepareEntry(relPath, kind);
        if (operation) prompt(renamePromptOptions(target, filename), operation.apply);
        return;
      }
      case "delete": {
        const operation = await store.prepareEntry(relPath, "delete");
        if (!operation) return;
        navigation.hideKeyboard?.();
        askConfirm(deleteConfirmOptions(target), operation.apply);
      }
    }
  }

  return {
    ...dialogs,
    newBook,
    newDirectory,
    newDocument,
    promptSaveAs,
    importBookAtRoot,
    importDocumentInto,
    performAction,
  };
}
