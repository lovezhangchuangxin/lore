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

export function bookChapterCount(book: BookSummary): number {
  return book.volumes.reduce(
    (total, volume) => total + volume.chapters.length,
    book.chapters.length,
  );
}

export function manuscriptPath(book: BookSummary): string {
  return `${book.relPath}/正文`;
}

/** A deep Markdown file can live under 正文 on disk but be listed directly in the book. */
export function treeAncestors(tree: VaultTree | null, path: string): string[] {
  const book = findBookForPath(tree, path);
  if (book?.documents.some((document) => document.relPath === path)) return [book.relPath];
  const parents: string[] = [];
  for (let end = path.indexOf("/"); end !== -1; end = path.indexOf("/", end + 1)) {
    parents.push(path.slice(0, end));
  }
  return parents;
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

export function pathsOverlap(a: string, b: string): boolean {
  const x = a.normalize().toLowerCase();
  const y = b.normalize().toLowerCase();
  return pathAffected(x, y) || pathAffected(y, x);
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

export function pathBasename(relPath: string): string {
  const index = relPath.lastIndexOf("/");
  return index === -1 ? relPath : relPath.slice(index + 1);
}

/** Book that owns `relPath`, including chapters/documents below it. */
export function findBookForPath(tree: VaultTree | null, relPath: string): BookSummary | undefined {
  return tree?.books.find(
    (book) => relPath === book.relPath || relPath.startsWith(`${book.relPath}/`),
  );
}
