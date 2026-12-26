import { computed, ref, shallowRef } from "vue";

import type { BookSummary, ImportReport, VaultTree, VolumeSummary } from "@loreapp/host";

import { bookChapterCount } from "./tree";

/** Each attachment has its own identity, even on a same-path reopen. */
export interface AttachedVault {
  readonly path: string;
  readonly id: string;
}

export interface PathChange {
  readonly from: string;
  readonly to: string | null;
}

/** Shared shell state. Only the lifecycle attaches a vault or clears its UI. */
export function createVaultState() {
  const current = shallowRef<AttachedVault | null>(null);
  const tree = shallowRef<VaultTree | null>(null);
  const expandedBooks = ref<Record<string, boolean>>({});
  const expandedVolumes = ref<Record<string, boolean>>({});
  const errorMessage = ref<string | null>(null);
  const importReport = ref<ImportReport | null>(null);
  const pathChange = ref<PathChange | null>(null);
  const lastCreatedPath = ref<string | null>(null);

  function clear(): void {
    current.value = null;
    tree.value = null;
    expandedBooks.value = {};
    expandedVolumes.value = {};
    errorMessage.value = null;
    importReport.value = null;
    pathChange.value = null;
    lastCreatedPath.value = null;
  }

  function applyTree(next: VaultTree): void {
    const books = { ...expandedBooks.value };
    // A renamed or removed volume loses its old expansion preference.
    const volumes: Record<string, boolean> = {};
    for (const book of next.books) {
      const small = bookChapterCount(book) <= 100;
      books[book.relPath] ??= small;
      for (const volume of book.volumes) {
        volumes[volume.relPath] = expandedVolumes.value[volume.relPath] ?? small;
      }
    }
    expandedBooks.value = books;
    expandedVolumes.value = volumes;
    tree.value = next;
  }

  function isBookExpanded(book: BookSummary): boolean {
    return expandedBooks.value[book.relPath] ?? true;
  }

  function isVolumeExpanded(book: BookSummary, volume: VolumeSummary): boolean {
    return expandedVolumes.value[volume.relPath] ?? bookChapterCount(book) <= 100;
  }

  return {
    current,
    vaultPath: computed(() => current.value?.path ?? null),
    tree,
    loading: ref(false),
    busy: ref(false),
    operationUncertain: ref(false),
    errorMessage,
    importReport,
    pathChange,
    lastCreatedPath,
    clear,
    applyTree,
    isBookExpanded,
    isVolumeExpanded,
    toggleBook(book: BookSummary) {
      expandedBooks.value[book.relPath] = !isBookExpanded(book);
    },
    toggleVolume(book: BookSummary, volume: VolumeSummary) {
      expandedVolumes.value[volume.relPath] = !isVolumeExpanded(book, volume);
    },
    expandBook(path: string) {
      expandedBooks.value[path] = true;
    },
    expandVolume(path: string) {
      expandedVolumes.value[path] = true;
    },
  };
}

export type VaultState = ReturnType<typeof createVaultState>;
