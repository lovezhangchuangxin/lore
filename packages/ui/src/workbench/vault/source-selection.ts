import type {
  BookSummary,
  DirectorySummary,
  DocumentSummary,
  SourceKind,
  SourceSelection,
  VaultTree,
  VolumeSummary,
} from "@loreapp/host";

const key = /^[a-f0-9]{64}$/;

function checkedKey(value: string): string {
  if (!key.test(value)) throw new Error("无法核实条目的文件身份，请刷新书库后重试。");
  return value;
}

function documentFiles(
  documents: readonly DocumentSummary[],
  directories: readonly DirectorySummary[],
): Array<[string, string]> {
  const files: Array<[string, string]> = [];
  for (const document of documents) files.push([document.relPath, checkedKey(document.entryKey)]);
  for (const directory of directories) {
    files.push(...documentFiles(directory.documents, directory.directories));
  }
  return files;
}

function bookFiles(book: BookSummary): Array<[string, string]> {
  return [
    ...book.chapters.map(
      (chapter) => [chapter.relPath, checkedKey(chapter.entryKey)] as [string, string],
    ),
    ...book.volumes.flatMap((volume) =>
      volume.chapters.map(
        (chapter) => [chapter.relPath, checkedKey(chapter.entryKey)] as [string, string],
      ),
    ),
    ...documentFiles(book.documents, book.directories),
  ];
}

function volumeFiles(book: BookSummary, volume: VolumeSummary): Array<[string, string]> {
  const prefix = volume.relPath + "/";
  return [
    ...volume.chapters.map(
      (chapter) => [chapter.relPath, checkedKey(chapter.entryKey)] as [string, string],
    ),
    ...book.documents
      .filter((document) => document.relPath.startsWith(prefix))
      .map((document) => [document.relPath, checkedKey(document.entryKey)] as [string, string]),
  ];
}

function directoryFiles(directory: DirectorySummary): Array<[string, string]> {
  return documentFiles(directory.documents, directory.directories);
}

function unique(files: Array<[string, string]>): Array<[string, string]> {
  const seen = new Set<string>();
  return files
    .filter(([relPath]) => {
      if (seen.has(relPath)) return false;
      seen.add(relPath);
      return true;
    })
    .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

function findDirectory(
  directories: readonly DirectorySummary[],
  relPath: string,
): DirectorySummary | undefined {
  for (const directory of directories) {
    if (directory.relPath === relPath) return directory;
    const nested = findDirectory(directory.directories, relPath);
    if (nested) return nested;
  }
  return undefined;
}

function findDocument(
  documents: readonly DocumentSummary[],
  directories: readonly DirectorySummary[],
  relPath: string,
): DocumentSummary | undefined {
  for (const document of documents) if (document.relPath === relPath) return document;
  for (const directory of directories) {
    const nested = findDocument(directory.documents, directory.directories, relPath);
    if (nested) return nested;
  }
  return undefined;
}

/**
 * Describe exactly one row of the tree the user is looking at. Never call this
 * against a fresh scan: a replacement that happened after the row was drawn
 * must fail the host's comparison, not silently become a new selection.
 */
export function sourceSelection(tree: VaultTree, relPath: string): SourceSelection {
  const selection = (
    kind: SourceKind,
    entryKey: string,
    title: string,
    files: Array<[string, string]> = [],
  ): SourceSelection => ({
    kind,
    relPath,
    entryKey: checkedKey(entryKey),
    title,
    files: unique(files),
  });
  for (const book of tree.books) {
    if (book.relPath === relPath)
      return selection("book", book.entryKey, book.name, bookFiles(book));
    for (const volume of book.volumes) {
      if (volume.relPath === relPath)
        return selection("volume", volume.entryKey, volume.name, volumeFiles(book, volume));
      const chapter = volume.chapters.find((item) => item.relPath === relPath);
      if (chapter) return selection("chapter", chapter.entryKey, chapter.title);
    }
    const chapter = book.chapters.find((item) => item.relPath === relPath);
    if (chapter) return selection("chapter", chapter.entryKey, chapter.title);
    const directory = findDirectory(book.directories, relPath);
    if (directory)
      return selection("directory", directory.entryKey, directory.name, directoryFiles(directory));
    const document = findDocument(book.documents, book.directories, relPath);
    if (document) return selection("document", document.entryKey, document.title);
  }
  const directory = findDirectory(tree.directories, relPath);
  if (directory)
    return selection("directory", directory.entryKey, directory.name, directoryFiles(directory));
  const document = findDocument(tree.documents, tree.directories, relPath);
  if (document) return selection("document", document.entryKey, document.title);
  throw new Error("未在书库列表中找到所选条目，请刷新后重试。");
}

/** Match Rust `title_from_content`: one leading "# " heading, otherwise the stem. */
export function sourceTitle(relPath: string, content: string): string {
  const name = relPath.slice(relPath.lastIndexOf("/") + 1);
  const stem = name.toLowerCase().endsWith(".md") ? name.slice(0, -3) : name;
  const first = (content.split("\n", 1)[0] ?? "").replace(/\r$/, "");
  if (first.startsWith("# ")) {
    const title = first.slice(2).trim();
    if (title) return title;
  }
  return stem;
}

/** A save changes a local file's inode. Replace only the identity of versions
 * the kernel just accepted, so an unrelated external replacement still fails. */
export function withAcceptedVersions(
  selection: SourceSelection,
  accepted: readonly { relPath: string; version: { fileKey?: string } }[],
): SourceSelection {
  const updated = new Map<string, string>();
  for (const item of accepted) {
    if (item.version.fileKey && key.test(item.version.fileKey))
      updated.set(item.relPath, item.version.fileKey);
  }
  if (!updated.size) return selection;
  return {
    ...selection,
    entryKey: updated.get(selection.relPath) ?? selection.entryKey,
    files: selection.files.map(([relPath, entryKey]) => [
      relPath,
      updated.get(relPath) ?? entryKey,
    ]),
  };
}
