import { computed, ref, shallowRef } from "vue";

import type {
  DirectorySummary,
  ImportReport,
  VaultTree,
  VaultStorage,
  PendingRename,
} from "@loreapp/host";

import { createVaultImages } from "./images";
import { bookChapterCount, manuscriptPath, mapPath, pathAffected, treeAncestors } from "../tree";

/** Each attachment has its own identity, even on a same-path reopen. */
export interface AttachedVault {
  readonly path: string;
  readonly id: string;
  readonly storage: VaultStorage;
}

export interface PathChange {
  readonly from: string;
  readonly to: string | null;
}

/** Shared shell state. Only the lifecycle attaches a vault or clears its UI. */
export function createVaultState() {
  const current = shallowRef<AttachedVault | null>(null);
  const images = createVaultImages(() => current.value);
  const tree = shallowRef<VaultTree | null>(null);
  const expanded = ref(new Map<string, boolean>());
  const errorMessage = ref<string | null>(null);
  const importReport = ref<ImportReport | null>(null);
  const pathChange = ref<PathChange | null>(null);
  const lastCreatedPath = ref<string | null>(null);

  const pendingRename = shallowRef<PendingRename | null>(null);
  const operationUncertain = ref(false);
  const needsReview = ref<string | null>(null);
  const reviewToken = ref<string | null>(null);

  function clear(): void {
    pendingRename.value = null;
    operationUncertain.value = false;
    needsReview.value = null;
    reviewToken.value = null;
    current.value = null;
    images.invalidate();
    tree.value = null;
    expanded.value.clear();
    errorMessage.value = null;
    importReport.value = null;
    pathChange.value = null;
    lastCreatedPath.value = null;
  }

  function applyTree(next: VaultTree): void {
    // Only directories can be expanded. Preserve choices across scans, pruning removed paths.
    const branches = new Map<string, boolean>();
    const add = (path: string, initial = false) => {
      branches.set(path, expanded.value.get(path) ?? initial);
    };
    function addFolders(folders: readonly DirectorySummary[]): void {
      for (const folder of folders) {
        add(folder.relPath);
        addFolders(folder.directories);
      }
    }
    addFolders(next.directories);
    for (const book of next.books) {
      const count = bookChapterCount(book);
      const small = count <= 100;
      // Start with an overview of multi-book libraries. Keep nearby files within reach.
      add(book.relPath, next.books.length === 1 && small);
      const hasFiles =
        book.directories.length ||
        book.documents.length ||
        next.directories.length ||
        next.documents.length;
      add(manuscriptPath(book), !hasFiles || count <= 12);
      for (const volume of book.volumes) add(volume.relPath, small);
      addFolders(book.directories);
    }
    expanded.value = branches;
    tree.value = next;
  }

  function isExpanded(path: string): boolean {
    return expanded.value.get(path) ?? false;
  }

  function revealAncestors(path: string): void {
    for (const parent of treeAncestors(tree.value, path)) {
      if (expanded.value.has(parent)) expanded.value.set(parent, true);
    }
  }

  function applyPathChange(change: PathChange): void {
    pathChange.value = change;
    const branches = new Map<string, boolean>();
    for (const [path, open] of expanded.value) {
      if (!pathAffected(path, change.from)) branches.set(path, open);
      else if (change.to !== null) branches.set(mapPath(path, change.from, change.to), open);
    }
    expanded.value = branches;
  }

  return {
    current,
    images,
    vaultPath: computed(() => current.value?.path ?? null),
    tree,
    loading: ref(false),
    busy: ref(false),
    operationUncertain,
    pendingRename,
    needsReview,
    reviewToken,
    recoveryKind: computed(() => current.value?.storage.recovery.kind),
    errorMessage,
    importReport,
    pathChange,
    lastCreatedPath,
    clear,
    applyTree,
    isExpanded,
    toggleBranch(path: string) {
      expanded.value.set(path, !isExpanded(path));
    },
    revealAncestors,
    applyPathChange,
    expandBook(path: string) {
      expanded.value.set(path, true);
    },
  };
}

export type VaultState = ReturnType<typeof createVaultState>;
