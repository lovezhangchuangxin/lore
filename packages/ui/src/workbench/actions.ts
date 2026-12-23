import type { BookSummary, ChapterSummary, DirectorySummary, DocumentSummary } from "@loreapp/host";

export type EntryKind = "book" | "volume" | "chapter" | "directory" | "document";

export interface EntryTarget {
  readonly kind: EntryKind;
  readonly relPath: string;
  readonly title: string;
  readonly bookRelPath?: string;
  readonly parentRelPath?: string | null;
  readonly newChapterInVolume?: string;
  readonly initialName?: string;
}

export interface EntryAction {
  readonly id: string;
  readonly label: string;
  readonly danger?: boolean;
}

export interface ActionContext {
  readonly book?: BookSummary;
  readonly volume?: string;
  readonly chapter?: ChapterSummary;
  readonly directory?: DirectorySummary;
  readonly document?: DocumentSummary;
}

export function bookTarget(book: BookSummary): EntryTarget {
  return {
    kind: "book",
    relPath: book.relPath,
    title: book.name,
    bookRelPath: book.relPath,
    initialName: book.name,
  };
}

export function volumeTarget(
  book: BookSummary,
  volumeName: string,
  volumeRelPath: string,
): EntryTarget {
  return {
    kind: "volume",
    relPath: volumeRelPath,
    title: volumeName,
    bookRelPath: book.relPath,
    newChapterInVolume: volumeName,
    initialName: volumeName,
  };
}

export function chapterTarget(book: BookSummary, chapter: ChapterSummary): EntryTarget {
  return {
    kind: "chapter",
    relPath: chapter.relPath,
    title: chapter.title,
    bookRelPath: book.relPath,
    initialName: chapter.title,
  };
}

export function directoryTarget(
  directory: DirectorySummary,
  owner: { bookRelPath?: string; parentRelPath: string | null },
): EntryTarget {
  return {
    kind: "directory",
    relPath: directory.relPath,
    title: directory.name,
    bookRelPath: owner.bookRelPath,
    parentRelPath: owner.parentRelPath,
    initialName: directory.name,
  };
}

export function documentTarget(
  document: DocumentSummary,
  owner: { bookRelPath?: string; parentRelPath: string | null },
): EntryTarget {
  return {
    kind: "document",
    relPath: document.relPath,
    title: document.title,
    bookRelPath: owner.bookRelPath,
    parentRelPath: owner.parentRelPath,
    initialName: document.fileName.replace(/\.md$/i, ""),
  };
}

export function actionsFor(target: EntryTarget): EntryAction[] {
  switch (target.kind) {
    case "book":
      return [
        { id: "new-chapter", label: "新建章节" },
        { id: "new-volume", label: "新建卷" },
        { id: "new-document", label: "新建文档" },
        { id: "new-directory", label: "新建目录" },
        { id: "import-document", label: "导入文档到此书" },
        { id: "rename", label: "重命名书" },
        { id: "delete", label: "删除书", danger: true },
      ];
    case "volume":
      return [
        { id: "new-chapter", label: "在此卷新建章节" },
        { id: "rename", label: "重命名卷" },
        { id: "delete", label: "删除卷", danger: true },
      ];
    case "chapter":
      return [
        { id: "rename", label: "修改章节标题" },
        { id: "delete", label: "删除章节", danger: true },
      ];
    case "directory":
      return [
        { id: "new-document", label: "新建文档" },
        { id: "new-directory", label: "新建子目录" },
        { id: "import-document", label: "导入文档到此目录" },
        { id: "rename", label: "重命名目录" },
        { id: "delete", label: "删除目录", danger: true },
      ];
    case "document":
      return [
        { id: "rename", label: "重命名文档" },
        { id: "delete", label: "删除文档", danger: true },
      ];
  }
}
