import type {
  SafActions,
  BookSummary,
  ChapterSummary,
  DirectorySummary,
  DocumentSummary,
} from "@loreapp/host";

import { pathBasename } from "./tree";

export type EntryKind = "book" | "volume" | "chapter" | "directory" | "document";

export interface EntryTarget {
  readonly kind: EntryKind;
  readonly relPath: string;
  readonly title: string;
  /** Owning book for targets that offer "new chapter" actions. */
  readonly bookRelPath?: string;
  readonly newChapterInVolume?: string;
  readonly initialName?: string;
}

export interface EntryAction {
  readonly id: string;
  readonly label: string;
  readonly danger?: boolean;
}

export interface PromptOptions {
  readonly title: string;
  readonly label: string;
  readonly initial: string;
  readonly confirmLabel: string;
}

export interface ConfirmOptions {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly confirmLabel: string;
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

export function chapterTarget(chapter: ChapterSummary): EntryTarget {
  return {
    kind: "chapter",
    relPath: chapter.relPath,
    title: chapter.title,
    initialName: chapter.title,
  };
}

export function directoryTarget(directory: DirectorySummary): EntryTarget {
  return {
    kind: "directory",
    relPath: directory.relPath,
    title: directory.name,
    initialName: directory.name,
  };
}

export function documentTarget(document: DocumentSummary): EntryTarget {
  return {
    kind: "document",
    relPath: document.relPath,
    title: document.title,
    initialName: document.fileName.replace(/\.md$/i, ""),
  };
}

/** Prompt copy for renaming an entry from its action sheet. */
export function renamePromptOptions(target: EntryTarget): PromptOptions {
  if (target.kind === "chapter") {
    return {
      title: "修改章节标题",
      label: "章节标题",
      initial: target.title,
      confirmLabel: "保存",
    };
  }
  return {
    title: target.kind === "book" ? "重命名书" : "重命名",
    label: target.kind === "document" ? "文件名" : "名称",
    initial: target.initialName ?? target.title,
    confirmLabel: "保存",
  };
}

/** Confirmation copy for deleting an entry from its action sheet. */
export function deleteConfirmOptions(target: EntryTarget): ConfirmOptions {
  const what =
    target.kind === "book"
      ? "书"
      : target.kind === "volume"
        ? "卷"
        : target.kind === "chapter"
          ? "章节"
          : target.kind === "directory"
            ? "目录"
            : "文档";
  const recursive =
    target.kind === "book" || target.kind === "volume" || target.kind === "directory";
  return {
    title: `删除${what}`,
    message: `确定删除“${target.title}”吗？此操作不可撤销。`,
    detail: recursive ? "其中的章节、子目录和文档也会一并删除。" : "文件将从书库中删除。",
    confirmLabel: "删除",
  };
}

export interface EntryActionHandlers {
  prompt(options: PromptOptions, apply: (value: string) => Promise<boolean>): void;
  deleteEntry(relPath: string): Promise<boolean>;
  renameEntry(relPath: string, name: string): Promise<boolean>;
  renameChapterTitle(relPath: string, title: string): Promise<boolean>;
  createVolume(bookRelPath: string, name: string): Promise<boolean>;
  createChapter(bookRelPath: string, title: string, volume: string | null): Promise<boolean>;
  createDirectory(parentRelPath: string | null, name: string): Promise<boolean>;
  createDocument(parentRelPath: string | null, title: string): Promise<boolean>;
  importDocumentInto(parentRelPath: string): Promise<void> | void;
  newChapterInBook(bookRelPath: string, volume: string | null): void;
  renameTarget(target: EntryTarget): void;
  deleteTarget(target: EntryTarget): void;
}

/** Run an entry action selected from a context menu or action sheet. */
export function performEntryAction(
  target: EntryTarget,
  id: string,
  handlers: EntryActionHandlers,
): void {
  const parent = target.relPath;
  switch (id) {
    case "new-chapter":
      if (target.bookRelPath) {
        handlers.newChapterInBook(target.bookRelPath, target.newChapterInVolume ?? null);
      }
      return;
    case "new-volume":
      if (target.kind === "book") {
        handlers.prompt(
          { title: "新建卷", label: "卷名", initial: "", confirmLabel: "新建" },
          (name) => handlers.createVolume(target.relPath, name),
        );
      }
      return;
    case "new-document":
      handlers.prompt(
        { title: "新建文档", label: "文档名", initial: "", confirmLabel: "新建" },
        (name) => handlers.createDocument(parent, name),
      );
      return;
    case "new-directory":
      handlers.prompt(
        { title: "新建目录", label: "目录名", initial: "", confirmLabel: "新建" },
        (name) => handlers.createDirectory(parent, name),
      );
      return;
    case "import-document":
      void handlers.importDocumentInto(parent);
      return;
    case "rename":
      handlers.renameTarget(target);
      return;
    case "rename-file":
      if (target.kind === "chapter") {
        const initial = pathBasename(target.relPath).replace(/\.md$/i, "");
        handlers.prompt(
          { title: "重命名章节文件", label: "文件名", initial, confirmLabel: "保存" },
          (name) => handlers.renameEntry(target.relPath, name),
        );
      }
      return;
    case "delete":
      handlers.deleteTarget(target);
      return;
  }
}

export function actionsFor(target: EntryTarget, allowed?: SafActions): EntryAction[] {
  const actions = entryActions(target);
  if (!allowed) return actions;
  const ids = Object.hasOwn(allowed, target.relPath) ? allowed[target.relPath] : undefined;
  return actions.filter((action) => ids?.includes(action.id));
}

export function hasActions(allowed: SafActions | undefined, path: string): boolean {
  return !allowed || (Object.hasOwn(allowed, path) && !!allowed[path]?.length);
}

function entryActions(target: EntryTarget): EntryAction[] {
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
        { id: "rename-file", label: "重命名章节文件" },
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
