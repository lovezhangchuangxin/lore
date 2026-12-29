import { computed, onScopeDispose, nextTick, ref, shallowRef, watch } from "vue";

import type { BookSummary, ChapterSummary, DocumentSummary, DirectorySummary } from "@loreapp/host";

import { getWorkbenchRuntime, type WorkbenchRuntime } from "../runtime";
import { useEditorPresentation } from "./useEditorPresentation";
import { bookChapters, findBookForPath, findDirectory, mapPath, pathAffected } from "./tree";
import type { PathChange } from "./useWorkbench";

export type MobileScreen =
  | { readonly name: "library" }
  | { readonly name: "book"; readonly bookRelPath: string }
  | { readonly name: "folder"; readonly folderRelPath: string }
  | { readonly name: "chapter" }
  | { readonly name: "document"; readonly docRelPath: string; readonly returnToReading?: boolean };

/**
 * Mobile stack navigation. Desktop keeps its three-pane workspace, while the
 * phone shell moves through library → book/folder/chapter/document pages.
 */
export function useMobileNavigation(workbench: WorkbenchRuntime["workbench"]) {
  const { busy, tree, pathChange, activeId, activeTab, tabs, lastCreatedPath } = workbench;
  const runtime = getWorkbenchRuntime();

  const routeStack = ref<MobileScreen[]>([{ name: "library" }]);
  const appliedPathChange = shallowRef<PathChange | null>(null);
  const bookRelPath = ref<string | null>(null);
  const bookSection = ref<"manuscript" | "materials">("manuscript");
  // Editing permission belongs to the current file. A new active tab (including
  // one exposed by closing its neighbour) must not inherit the keyboard.
  const editingId = ref<string | null>(null);
  const readMode = computed(() => !editingId.value || editingId.value !== activeId.value);
  const { mode, toggleSourceMode, showMode } = useEditorPresentation(workbench, readMode);
  const tocOpen = ref(false);
  const tocSection = ref<"toc" | "open">("toc");
  const openTabsOpen = ref(false);
  const typographyOpen = ref(false);

  const screen = computed<MobileScreen>(
    () => routeStack.value[routeStack.value.length - 1] ?? { name: "library" },
  );
  const selectedBook = computed<BookSummary | undefined>(() => {
    const path = screen.value.name === "book" ? screen.value.bookRelPath : bookRelPath.value;
    return tree.value?.books.find((book) => book.relPath === path);
  });
  const selectedFolder = computed<DirectorySummary | undefined>(() => {
    if (screen.value.name !== "folder") return undefined;
    return findDirectory(tree.value, screen.value.folderRelPath);
  });
  const flatChapters = computed<ChapterSummary[]>(() => {
    const book = selectedBook.value;
    return book ? bookChapters(book) : [];
  });

  function hideKeyboard(): void {
    runtime.editorCore.blurContent();
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      (active.isContentEditable || active.tagName === "INPUT" || active.tagName === "TEXTAREA")
    ) {
      active.blur();
    }
    if (document.documentElement.dataset.imeVisible === "true") {
      document.documentElement.dataset.imeVisible = "false";
    }
  }

  function navigate(route: MobileScreen): void {
    routeStack.value = [...routeStack.value, route];
  }

  function replaceScreen(route: MobileScreen): void {
    const stack = routeStack.value;
    routeStack.value = stack.length === 0 ? [route] : [...stack.slice(0, -1), route];
  }

  const fromDocument = computed(() => routeStack.value.at(-2)?.name === "document");

  function goBack(): void {
    const stack = routeStack.value.slice(0, -1);
    // A linked source may have been closed or removed since navigation.
    while (stack.length) {
      const previous = stack.at(-1);
      if (previous?.name !== "document") break;
      if (
        previous.docRelPath !== activeId.value &&
        tabs.value.some((tab) => tab.id === previous.docRelPath)
      ) {
        // Editing a link target does not change how the source was opened.
        hideKeyboard();
        editingId.value = previous.returnToReading === false ? previous.docRelPath : null;
        runtime.editorCore.setPresentation(editingId.value ? "formatted" : "reading");
        workbench.activateTab(previous.docRelPath);
        break;
      }
      stack.pop();
    }
    routeStack.value = stack.length ? stack : [{ name: "library" }];
  }

  function syncBookFromChapter(id: string): void {
    const book = findBookForPath(tree.value, id);
    if (book) bookRelPath.value = book.relPath;
  }

  function reconcilePathChange(change: PathChange): void {
    // If the post-commit scan failed, the new path may be absent from the visible
    // tree. Pop unresolved containers now so Back starts from the page on screen.
    const mapRoute = (route: MobileScreen): MobileScreen | null => {
      if (route.name === "book") {
        if (!pathAffected(route.bookRelPath, change.from)) return route;
        if (change.to === null) return null;
        const path = mapPath(route.bookRelPath, change.from, change.to);
        return workbench.findBook(path) ? { name: "book", bookRelPath: path } : null;
      }
      if (route.name === "folder") {
        if (!pathAffected(route.folderRelPath, change.from)) return route;
        if (change.to === null) return null;
        const folderRelPath = mapPath(route.folderRelPath, change.from, change.to);
        return findDirectory(tree.value, folderRelPath) ? { name: "folder", folderRelPath } : null;
      }
      if (route.name === "document") {
        if (!pathAffected(route.docRelPath, change.from)) return route;
        return change.to === null
          ? null
          : { ...route, docRelPath: mapPath(route.docRelPath, change.from, change.to) };
      }
      if (
        route.name === "chapter" &&
        change.to === null &&
        pathAffected(activeId.value ?? "", change.from)
      ) {
        return null;
      }
      return route;
    };
    const mapped = routeStack.value
      .map(mapRoute)
      .filter((route): route is MobileScreen => route !== null);
    routeStack.value = mapped.length > 0 ? mapped : [{ name: "library" }];
    if (bookRelPath.value !== null && pathAffected(bookRelPath.value, change.from)) {
      bookRelPath.value =
        change.to === null ? null : mapPath(bookRelPath.value, change.from, change.to);
    }
  }

  watch(workbench.vaultAttachment, () => {
    editingId.value = null;
    routeStack.value = [{ name: "library" }];
    bookRelPath.value = null;
    appliedPathChange.value = null;
    bookSection.value = "manuscript";
    tocOpen.value = openTabsOpen.value = typographyOpen.value = false;
  });

  // Keep the old route and tree together while the post-commit scan is in flight.
  // A failed scan still needs to retire the old paths when the operation settles.
  watch([tree, busy, pathChange], ([root, writing, change], [previous]) => {
    if (!change || change === appliedPathChange.value || (writing && root === previous)) return;
    reconcilePathChange(change);
    appliedPathChange.value = change;
  });

  watch(
    () => [activeTab.value?.id ?? null, activeTab.value?.kind ?? null, busy.value] as const,
    ([id, kind, isBusy]) => {
      if (isBusy) return;
      const current = screen.value;
      const wasEditing = editingId.value;
      if (id !== wasEditing) editingId.value = null;
      if (id === null) {
        if (current.name === "chapter" || current.name === "document") {
          routeStack.value = [{ name: "library" }];
        }
        return;
      }
      if (
        current.name === "document" &&
        current.docRelPath !== id &&
        workbench.isFollowingLink(current.docRelPath, id)
      ) {
        replaceScreen({ ...current, returnToReading: wasEditing !== current.docRelPath });
        if (kind === "chapter") {
          syncBookFromChapter(id);
          navigate({ name: "chapter" });
        } else navigate({ name: "document", docRelPath: id });
        return;
      }
      if (current.name === "document" && kind !== "document") {
        if (kind === "chapter") syncBookFromChapter(id);
        replaceScreen({ name: "chapter" });
      } else if (current.name === "chapter" && kind !== "chapter") {
        replaceScreen({ name: "document", docRelPath: id });
      } else if (current.name === "document" && kind === "document" && current.docRelPath !== id) {
        replaceScreen({ name: "document", docRelPath: id });
      } else if (current.name === "chapter" && kind === "chapter") {
        syncBookFromChapter(id);
      }
    },
  );

  function openBook(book: BookSummary, section: "manuscript" | "materials" = "manuscript"): void {
    bookRelPath.value = book.relPath;
    bookSection.value = section;
    navigate({ name: "book", bookRelPath: book.relPath });
  }

  function openFolder(folder: DirectorySummary): void {
    navigate({ name: "folder", folderRelPath: folder.relPath });
  }

  async function openChapter(chapter: ChapterSummary): Promise<void> {
    const book = findBookForPath(tree.value, chapter.relPath);
    if (book) bookRelPath.value = book.relPath;
    const ok = await workbench.selectChapter(chapter);
    if (ok && activeId.value === chapter.relPath) {
      tocOpen.value = false;
      openTabsOpen.value = false;
      typographyOpen.value = false;
      if (screen.value.name !== "chapter") {
        editingId.value = null;
        navigate({ name: "chapter" });
      }
    }
  }

  async function openDocument(document: DocumentSummary): Promise<void> {
    const ok = await workbench.openEntry(document.relPath, document.title);
    if (ok && activeId.value === document.relPath) {
      editingId.value = null;
      typographyOpen.value = false;
      navigate({ name: "document", docRelPath: document.relPath });
    }
  }

  async function continueBook(book: BookSummary): Promise<void> {
    const chapters = bookChapters(book);
    const active = activeTab.value;
    const target = chapters.find((chapter) => chapter.relPath === active?.id) ?? chapters[0];
    if (target) await openChapter(target);
  }

  function openCreatedDocument(intent: "edit" | "read" = "edit"): void {
    if (activeId.value !== null && activeId.value === lastCreatedPath.value) {
      editingId.value = intent === "edit" ? activeId.value : null;
      navigate({ name: "document", docRelPath: activeId.value });
    }
  }

  function openCreatedChapter(): void {
    if (activeId.value !== null && activeId.value === lastCreatedPath.value) {
      editingId.value = activeId.value;
      syncBookFromChapter(activeId.value);
      navigate({ name: "chapter" });
    }
  }

  function backToLibrary(): void {
    hideKeyboard();
    routeStack.value = [{ name: "library" }];
    tocOpen.value = false;
    openTabsOpen.value = false;
    typographyOpen.value = false;
  }

  function backToBook(): void {
    hideKeyboard();
    typographyOpen.value = false;
    if (fromDocument.value) {
      tocOpen.value = false;
      goBack();
      return;
    }
    bookSection.value = "manuscript";
    if (routeStack.value.length > 1) {
      const previous = routeStack.value[routeStack.value.length - 2];
      if (previous?.name === "book" && previous.bookRelPath === bookRelPath.value) {
        goBack();
        tocOpen.value = false;
        return;
      }
    }
    if (bookRelPath.value !== null) {
      routeStack.value = [{ name: "library" }, { name: "book", bookRelPath: bookRelPath.value }];
    } else {
      routeStack.value = [{ name: "library" }];
    }
    tocOpen.value = false;
  }

  function toggleReadMode(): void {
    typographyOpen.value = false;
    if (!readMode.value) hideKeyboard();
    editingId.value = readMode.value ? activeId.value : null;
  }

  function toggleToc(): void {
    if (!tocOpen.value) hideKeyboard();
    tocOpen.value = !tocOpen.value;
    openTabsOpen.value = false;
    typographyOpen.value = false;
    if (tocOpen.value && tabs.value.length === 0) tocSection.value = "toc";
  }

  function toggleOpenTabs(): void {
    if (!openTabsOpen.value) hideKeyboard();
    openTabsOpen.value = !openTabsOpen.value;
    tocOpen.value = false;
    typographyOpen.value = false;
  }

  function toggleTypography(): void {
    if (!typographyOpen.value) {
      // Opening the sheet must release the editor's input connection first,
      // just like the TOC and panel sheets, so an active preedit is discarded
      // before focus moves into the sheet.
      hideKeyboard();
      tocOpen.value = false;
      openTabsOpen.value = false;
    }
    typographyOpen.value = !typographyOpen.value;
  }

  function switchToTab(id: string): void {
    workbench.activateTab(id);
    tocOpen.value = false;
    openTabsOpen.value = false;
    typographyOpen.value = false;
    const tab = tabs.value.find((item) => item.id === id);
    if (!tab) return;
    if (tab.kind === "chapter") {
      syncBookFromChapter(id);
      if (screen.value.name !== "chapter") replaceScreen({ name: "chapter" });
    } else if (screen.value.name !== "document" || screen.value.docRelPath !== id) {
      replaceScreen({ name: "document", docRelPath: id });
    }
  }

  function closeOpenTab(id: string): void {
    workbench.closeTab(id);
    tocOpen.value = false;
    openTabsOpen.value = false;
    typographyOpen.value = false;
  }

  onScopeDispose(
    workbench.search.nav.attach({
      mobile: true,
      context() {
        const page = screen.value;
        if (page.name === "book") return page.bookRelPath;
        if (page.name === "folder") return page.folderRelPath;
        return page.name === "library" ? null : activeId.value;
      },
      mode: () =>
        screen.value.name === "chapter" || screen.value.name === "document" ? mode.value : null,
      show(file, presentation) {
        hideKeyboard();
        if (file.book) bookRelPath.value = file.book;
        editingId.value = presentation === "reading" ? null : file.path;
        const page: MobileScreen =
          file.kind === "document"
            ? { name: "document", docRelPath: file.path }
            : { name: "chapter" };
        if (screen.value.name === "chapter" || screen.value.name === "document")
          replaceScreen(page);
        else navigate(page);
        if (presentation === "source")
          void nextTick(() => {
            if (activeId.value === file.path) showMode(presentation);
          });
      },
      leaveFile() {
        if (screen.value.name === "chapter" || screen.value.name === "document") goBack();
      },
    }),
  );

  return {
    screen,
    fromDocument,
    appliedPathChange,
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
  };
}
