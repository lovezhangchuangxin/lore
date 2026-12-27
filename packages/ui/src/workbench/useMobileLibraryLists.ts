import { computed, nextTick, ref, watch } from "vue";

import type { VaultTree } from "@loreapp/host";

import type { WorkbenchRuntime } from "../runtime";
import { findBookForPath, findDirectory, manuscriptPath, mapPath, pathAffected } from "./tree";
import type { useMobileNavigation } from "./useMobileNavigation";

/** The shelf and the file browser are two views of one vault. Their list state
 * belongs to this shell, never to the persisted editor session. */
export function useMobileLibraryLists(
  workbench: WorkbenchRuntime["workbench"],
  navigation: ReturnType<typeof useMobileNavigation>,
) {
  const { tree, busy, vaultPath, localRecovery, lastCreatedPath } = workbench;
  const { screen, bookSection, openBook, openFolder, selectedFolder, appliedPathChange } =
    navigation;
  const librarySection = ref<"books" | "files">("books");

  const shell = ref<HTMLElement | null>(null);
  let listOffsets = new Map<string, number>();
  const listKey = computed(() => {
    const route = screen.value;
    // Leading slashes distinguish the two root views from real relative paths.
    if (route.name === "library") return "/" + librarySection.value;
    if (route.name === "folder") return route.folderRelPath;
    if (route.name === "book" && bookSection.value === "materials") return route.bookRelPath;
    return null;
  });
  function listPage() {
    return shell.value?.querySelector<HTMLElement>(".lore-library-page");
  }
  watch(
    [vaultPath, listKey, appliedPathChange],
    ([vault, key, change], [previous, oldKey, lastChange]) => {
      if (vault !== previous) {
        listOffsets.clear();
        return;
      }
      if (oldKey && oldKey !== key) listOffsets.set(oldKey, listPage()?.scrollTop ?? 0);
      if (change && change !== lastChange) {
        const next = new Map<string, number>();
        for (const [path, top] of listOffsets) {
          if (!pathAffected(path, change.from)) next.set(path, top);
          else if (change.to !== null) next.set(mapPath(path, change.from, change.to), top);
        }
        listOffsets = next;
      }
    },
  );
  watch(
    [vaultPath, listKey],
    ([, key]) => {
      listPage()?.scrollTo(0, key ? (listOffsets.get(key) ?? 0) : 0);
    },
    { flush: "post" },
  );

  // A library section is a filter on the root page, never a new back-stack entry.
  watch(
    vaultPath,
    () => {
      const root = tree.value;
      librarySection.value =
        root &&
        !root.books.length &&
        (root.documents.length || root.directories.length || localRecovery)
          ? "files"
          : "books";
    },
    { immediate: true },
  );

  // The receipt precedes the scan. Resolve its actual parent once, even for an action
  // launched from the row of a closed book or folder on the files page.
  let pendingCreated: string | null = null;
  watch(lastCreatedPath, (path) => {
    pendingCreated = path;
  });
  watch([tree, busy], ([root, writing], [previous]) => {
    if (writing && root === previous) return;
    const path = pendingCreated;
    pendingCreated = null;
    if (!root || root === previous || !path) return;
    revealCreatedParent(root, path);
    void nextTick(() => {
      listPage()
        ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
  });

  function revealCreatedParent(root: VaultTree, path: string): void {
    if (root.books.some((book) => book.relPath === path)) {
      librarySection.value = "books";
      return;
    }
    const book = findBookForPath(root, path);
    const manuscript = book && pathAffected(path, manuscriptPath(book));
    const slash = path.lastIndexOf("/");
    const folder =
      !manuscript && slash >= 0 ? findDirectory(root, path.slice(0, slash)) : undefined;
    const entries = folder ?? book ?? root;
    if (
      !manuscript &&
      !entries.directories.some((dir) => dir.relPath === path) &&
      !entries.documents.some((doc) => doc.relPath === path)
    )
      return;
    if (book) {
      const section = manuscript ? "manuscript" : "materials";
      if (screen.value.name === "library") openBook(book, section);
      else if (screen.value.name === "book") bookSection.value = section;
    } else if (!folder) librarySection.value = "files";
    if (folder && folder.relPath !== selectedFolder.value?.relPath) openFolder(folder);
  }

  return { shell, librarySection };
}
