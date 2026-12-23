import type {
  BookSummary,
  ChapterSummary,
  DirectorySummary,
  DocumentSummary,
  VaultTree,
} from "@loreapp/host";

export function bookChapters(book: BookSummary): ChapterSummary[] {
  return [...book.chapters, ...book.volumes.flatMap((volume) => volume.chapters)];
}

export function allChapters(tree: VaultTree | null): ChapterSummary[] {
  return (tree?.books ?? []).flatMap(bookChapters);
}

export function allDocuments(tree: VaultTree | null): DocumentSummary[] {
  if (!tree) {
    return [];
  }
  const out: DocumentSummary[] = [...tree.documents];
  for (const book of tree.books) {
    out.push(...book.documents);
  }
  const walk = (dirs: readonly DirectorySummary[]): void => {
    for (const dir of dirs) {
      out.push(...dir.documents);
      walk(dir.directories);
    }
  };
  walk(tree.directories);
  for (const book of tree.books) {
    walk(book.directories);
  }
  return out;
}

export function titleLookup(tree: VaultTree | null): Map<string, string> {
  const titles = new Map<string, string>();
  for (const chapter of allChapters(tree)) {
    titles.set(chapter.relPath, chapter.title);
  }
  for (const document of allDocuments(tree)) {
    titles.set(document.relPath, document.title);
  }
  return titles;
}

export function pathAffected(id: string, target: string): boolean {
  return id === target || id.startsWith(`${target}/`);
}

export function mapPath(id: string, from: string, to: string): string {
  if (id === from) {
    return to;
  }
  if (id.startsWith(`${from}/`)) {
    return `${to}${id.slice(from.length)}`;
  }
  return id;
}

export function findBook(tree: VaultTree | null, relPath: string | null): BookSummary | undefined {
  if (!tree || relPath === null) {
    return undefined;
  }
  return tree.books.find((book) => book.relPath === relPath);
}

export function findDirectory(
  tree: VaultTree | null,
  relPath: string | null,
): DirectorySummary | undefined {
  if (!tree || relPath === null) {
    return undefined;
  }
  const search = (dirs: readonly DirectorySummary[]): DirectorySummary | undefined => {
    for (const dir of dirs) {
      if (dir.relPath === relPath) {
        return dir;
      }
      const nested = search(dir.directories);
      if (nested) {
        return nested;
      }
    }
    return undefined;
  };
  const root = search(tree.directories);
  if (root) {
    return root;
  }
  for (const book of tree.books) {
    const found = search(book.directories);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** Locate the ordinary directory that directly owns `relPath`. */
export function directoryParent(tree: VaultTree | null, relPath: string): string | null {
  if (!tree) {
    return null;
  }
  const contains = (
    dirs: readonly DirectorySummary[],
    owner: string | null,
  ): string | null | undefined => {
    for (const dir of dirs) {
      if (dir.relPath === relPath) {
        return owner;
      }
      if (
        dir.documents.some((doc) => doc.relPath === relPath) ||
        [...dir.directories].some((child) => child.relPath === relPath)
      ) {
        return dir.relPath;
      }
      const nested = contains(dir.directories, dir.relPath);
      if (nested !== undefined) {
        return nested;
      }
    }
    return undefined;
  };
  const rootResult = contains(tree.directories, null);
  if (rootResult !== undefined) {
    return rootResult;
  }
  for (const book of tree.books) {
    const result = contains(book.directories, book.relPath);
    if (result !== undefined) {
      return result;
    }
  }
  return null;
}

export interface TreeRow {
  readonly kind: "book" | "volume" | "chapter" | "directory" | "document";
  readonly relPath: string;
  readonly title: string;
  readonly bookRelPath?: string;
  readonly volumeName?: string;
  readonly fileName?: string;
}

export function pathBasename(relPath: string): string {
  const index = relPath.lastIndexOf("/");
  return index === -1 ? relPath : relPath.slice(index + 1);
}
