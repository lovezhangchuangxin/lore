import type { MockArgs } from "./types";
import type {
  MutationReceipt,
  RenameAbandonCatalog,
  RenameAbandonReceipt,
  RenameAbandonRecord,
  RenameResolution,
  VaultMutation,
} from "../../../packages/host/src/index";
import { FIRST_VERSION } from "./books";
import type { MockDisk } from "./disk";
import {
  activeRecord,
  belongs,
  collectObjects,
  isChapterPath,
  persistRecovery,
  recoveryKey,
  sameVersion,
  walkDirs,
} from "./disk";
import type { MockRecovery } from "./recovery";
import { createSources } from "./sources";

const allDirs = (root: any): any[] => [
  ...walkDirs(root.directories ?? []),
  ...(root.books ?? []).flatMap((book: any) => walkDirs(book.directories ?? [])),
];
const safeStem = (value: string): string =>
  value
    .trim()
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\.+$/g, "") || "未命名";

const receipt = (
  relPath: string,
  effect: MutationReceipt["effect"] = { kind: "created" },
): MutationReceipt => ({ relPath, effect, warning: null });

export function createMutationCommands(disk: MockDisk, { selectDraft }: MockRecovery) {
  const {
    state,
    files,
    tree,
    metas,
    providerIdentity,
    vaultIdFor,
    overlayFor,
    metaFor,
    tokenFor,
    contentAt,
    updateNode,
    publish,
    replaceVersion,
  } = disk;
  const { sourceToken, checkSource } = createSources(disk);
  const findDir = (rel: string | null): any | undefined => {
    if (rel === null) return tree;
    const book = tree.books.find((item: any) => item.relPath === rel);
    if (book) return book;
    return allDirs(tree).find((dir) => dir.relPath === rel);
  };
  const addDocument = (parentRel: string | null, document: any): void => {
    const parent = findDir(parentRel);
    if (!parent) throw { code: "not-found", message: "parent not found" };
    parent.documents.push(document);
  };
  const replacePrefix = (vault: string, oldPath: string, newPath: string): void => {
    if (oldPath === newPath) return;
    const affected = (path: string) => path === oldPath || path.startsWith(oldPath + "/");
    const map = (path: string) => newPath + path.slice(oldPath.length);
    const logs = Object.entries(state.recovery).filter(
      ([key, log]) => activeRecord(key, vault, log.relPath) && affected(log.relPath),
    );
    const saf = vault.startsWith("content://");
    if (
      saf &&
      logs.some(
        ([, log]) =>
          log.version !== 1 ||
          log.kind !== "document" ||
          !files[log.relPath] ||
          log.providerIdentity !== providerIdentity(vault, log.relPath) ||
          !sameVersion(log.baseline, metaFor(vault, log.relPath)),
      )
    )
      throw {
        code: "conflict",
        message: "原位置有无法确认归属的恢复记录，已保留原件。请到本机恢复中心核对。",
      };
    for (const [key, log] of logs) {
      const relPath = map(log.relPath);
      // Keep SAF's draft and pending slots separate. Archives stay where they were made.
      const slot = key.slice(recoveryKey(vault, log.relPath).length);
      state.recovery[recoveryKey(vault, relPath) + slot] = {
        ...log,
        relPath,
        providerIdentity: providerIdentity(vault, relPath),
      };
      delete state.recovery[key];
    }
    persistRecovery(state.recovery);
    collectObjects(tree, (item) => {
      if (affected(item.relPath)) item.relPath = map(item.relPath);
    });
    const move = <T>(entries: Record<string, T>) => {
      for (const [path, value] of Object.entries(entries)) {
        if (!affected(path)) continue;
        entries[map(path)] = value;
        delete entries[path];
      }
    };
    move(files);
    if (saf && tree.safActions) move(tree.safActions);
    move(overlayFor(vault));
    move(metas[vault] ?? {});
  };
  const removeFromTree = (rel: string): boolean => {
    const volumes = tree.books.flatMap((book: any) => book.volumes);
    for (const parent of [tree, ...tree.books, ...volumes, ...allDirs(tree)]) {
      for (const key of ["books", "chapters", "volumes", "directories", "documents"]) {
        const list = parent[key] as any[] | undefined;
        if (!Array.isArray(list)) continue;
        const index = list.findIndex((item) => item.relPath === rel);
        if (index !== -1) {
          list.splice(index, 1);
          return true;
        }
      }
    }
    return false;
  };
  const chapterNode = (parentRel: string, title: string): any => {
    const fileName = `${safeStem(title)}.md`;
    const relPath = `${parentRel}/${fileName}`;
    files[relPath] = { content: `# ${title}\n`, encoding: "UTF-8", newline: "lf", bom: false };
    return { entryKey: FIRST_VERSION.fileKey, title, relPath, fileName };
  };
  const mutate = (vault: string, change: VaultMutation, openPaths: string[]): MutationReceipt => {
    if (
      (change.kind === "rename" || change.kind === "delete") &&
      change.expected !== sourceToken(vault, change.relPath)
    ) {
      throw { code: "conflict", message: "原位置已变化，请重新核对" };
    }
    if (state.pendingRename && (!state.pendingRename.from || !state.pendingRename.to)) {
      throw {
        code: "conflict",
        message: "无法核实改名计划，已暂停书库写入。请先核对或放弃未完成的改名。",
      };
    }
    const reserved = (relPath: string) => {
      const matches = (path: string) => path === relPath || path.startsWith(relPath + "/");
      return (
        openPaths.some(matches) ||
        Object.entries(state.recovery).some(
          ([key, log]) => activeRecord(key, vault, log.relPath) && matches(log.relPath),
        )
      );
    };
    const vacancy = (relPath: string) => {
      if (reserved(relPath)) throw { code: "already-exists", message: "目标已有恢复日志或已打开" };
      if (files[relPath] || findDir(relPath))
        throw { code: "already-exists", message: "already exists" };
    };
    switch (change.kind) {
      case "createBook":
      case "importBook": {
        const { name } = change;
        vacancy(name);
        const book: any = {
          entryKey: FIRST_VERSION.fileKey,
          name,
          relPath: name,
          chapters: [],
          volumes: [],
          directories: [],
          documents: [],
        };
        tree.books.push(book);
        if (change.kind === "createBook") return receipt(name);
        const textDir = name + "/正文";
        book.chapters.push(
          chapterNode(textDir, "第1章 导入一"),
          chapterNode(textDir, "第2章 导入二"),
        );
        const relPath = textDir + "/第一卷 导入卷";
        book.volumes.push({
          entryKey: FIRST_VERSION.fileKey,
          name: "第一卷 导入卷",
          relPath,
          chapters: [chapterNode(relPath, "第3章 导入三")],
        });
        return receipt(name, {
          kind: "imported",
          report: {
            sourceEncoding: "GB18030",
            sourceNewline: "crlf",
            sourceBom: false,
            lossy: false,
            chapters: 3,
            volumes: 1,
            isBook: true,
            usedFallback: false,
            warnings: [],
          },
        });
      }
      case "createVolume":
      case "createChapter": {
        const book = tree.books.find((item: any) => item.relPath === change.bookRelPath);
        if (!book) throw { code: "not-found", message: "book not found" };
        const textDir = book.relPath + "/正文";
        if (change.kind === "createVolume") {
          const { name } = change;
          const relPath = textDir + "/" + name;
          vacancy(relPath);
          if (book.volumes.some((item: any) => item.name === name))
            throw { code: "already-exists", message: "already exists" };
          book.volumes.push({ entryKey: FIRST_VERSION.fileKey, name, relPath, chapters: [] });
          return receipt(relPath);
        }
        const { volume, title } = change;
        const parent = volume ? book.volumes.find((item: any) => item.name === volume) : book;
        if (!parent) throw { code: "not-found", message: "volume not found" };
        const parentPath = volume ? parent.relPath : textDir;
        vacancy(parentPath + "/" + safeStem(title) + ".md");
        const node = chapterNode(parentPath, title);
        parent.chapters.push(node);
        return receipt(node.relPath);
      }
      case "createDirectory": {
        const { name, parentRelPath } = change;
        const parent = findDir(parentRelPath);
        if (!parent) throw { code: "not-found", message: "parent not found" };
        const relPath = parentRelPath === null ? name : parentRelPath + "/" + name;
        vacancy(relPath);
        parent.directories.push({
          entryKey: FIRST_VERSION.fileKey,
          name,
          relPath,
          directories: [],
          documents: [],
        });
        return receipt(relPath);
      }
      case "saveDocumentAs": {
        const stem = safeStem(change.title.replace(/\.md$/i, ""));
        const relPath = stem + ".md";
        vacancy(relPath);
        files[relPath] = {
          content: change.content,
          encoding: "UTF-8",
          newline: "lf",
          bom: false,
        };
        addDocument(null, {
          entryKey: FIRST_VERSION.fileKey,
          title: change.title,
          relPath,
          fileName: relPath,
        });
        return receipt(relPath, { kind: "exported" });
      }
      case "createDocument":
      case "saveDraftAs":
      case "importDocument": {
        const parent = change.kind === "saveDraftAs" ? null : change.parentRelPath;
        if (!findDir(parent)) throw { code: "not-found", message: "parent not found" };
        const source =
          change.kind === "importDocument" ? change.sourcePath.split(/[\\/]/).pop() : null;
        const title =
          change.kind === "importDocument"
            ? (change.name ?? (source?.replace(/\.[^.]+$/, "") || "导入文档"))
            : change.title;
        const stem = safeStem(title.replace(/\.md$/i, ""));
        const prefix = parent === null ? "" : parent + "/";
        let fileName = stem + ".md";
        if (change.kind === "importDocument" && change.name === null) {
          let suffix = 2;
          while (files[prefix + fileName] || reserved(prefix + fileName)) {
            fileName = stem + " (" + suffix++ + ").md";
          }
        }
        const relPath = prefix + fileName;
        vacancy(relPath);
        const content =
          change.kind === "saveDraftAs"
            ? selectDraft(vault, change.id).content
            : change.kind === "importDocument"
              ? "**导入正文**\n"
              : "";
        if (content === null) throw { code: "conflict", message: "无法识别草稿，原件已保留。" };
        files[relPath] = { content, encoding: "UTF-8", newline: "lf", bom: false };
        addDocument(parent, { entryKey: FIRST_VERSION.fileKey, title, relPath, fileName });
        if (change.kind === "saveDraftAs") return receipt(relPath, { kind: "exported" });
        if (change.kind === "createDocument") return receipt(relPath);
        return receipt(relPath, {
          kind: "imported",
          report: {
            sourceEncoding: "UTF-8",
            sourceNewline: "lf",
            sourceBom: false,
            lossy: false,
            chapters: 1,
            volumes: 0,
            isBook: false,
            usedFallback: false,
            warnings: [],
          },
        });
      }
      case "rename": {
        const oldPath = change.relPath;
        const newName = change.newName.replace(/\.md$/i, "");
        const fileName = safeStem(newName) + (files[oldPath] ? ".md" : "");
        const newPath = oldPath.slice(0, oldPath.lastIndexOf("/") + 1) + fileName;
        if (newPath !== oldPath) vacancy(newPath);
        let target: any;
        collectObjects(tree, (item) => {
          if (item.relPath === oldPath) target = item;
        });
        if (!target) throw { code: "not-found", message: "entry not found" };
        const oldStem = oldPath.split("/").pop()!.replace(/\.md$/i, "");
        replacePrefix(vault, oldPath, newPath);
        if (target.name !== undefined) target.name = fileName;
        if (target.fileName !== undefined) target.fileName = fileName;
        if (!isChapterPath(oldPath) && target.title === oldStem)
          target.title = fileName.replace(/\.md$/i, "");
        return receipt(newPath, { kind: "renamed" });
      }
      case "retitle": {
        const { relPath, title, expected, sourceToken: expectedSource } = change;
        const file = files[relPath];
        if (!file) throw { code: "not-found", message: "chapter not found" };
        if (expectedSource !== sourceToken(vault, relPath))
          throw { code: "conflict", message: "所选条目的身份、标题或文稿范围已变化，请核对" };
        if (!sameVersion(expected, metaFor(vault, relPath)))
          throw { code: "conflict", message: "章节已修改" };
        const current = contentAt(vault, relPath, file.content);
        overlayFor(vault)[relPath] = current.startsWith("# ")
          ? current.replace(/^# [^\n]*/, "# " + title)
          : "# " + title + "\n" + current;
        const version = replaceVersion(vault, relPath);
        updateNode(relPath, {
          title,
          entryKey: vault.startsWith("content://") ? undefined : version.fileKey,
        });
        return receipt(relPath, { kind: "retitled", version });
      }
      case "delete": {
        const { relPath } = change;
        if (!removeFromTree(relPath)) throw { code: "not-found", message: "entry not found" };
        for (const entries of [files, overlayFor(vault), metas[vault] ?? {}]) {
          for (const path of Object.keys(entries)) {
            if (path === relPath || path.startsWith(relPath + "/")) delete entries[path];
          }
        }
        return receipt(relPath, { kind: "deleted" });
      }
      case "discardDraft": {
        const { entry, content } = selectDraft(vault, change.id);
        if (entry.relPath !== change.draftRelPath)
          throw { code: "conflict", message: "恢复记录与原路径不符，请重新核对。" };
        if (content === null || (entry.state !== "orphan" && entry.state !== "changed"))
          throw {
            code: "conflict",
            message: "只有原稿已变化或找不到原稿的草稿可以在这里删除。",
          };
        const recordKey = Object.keys(state.recovery).find(
          (candidate) =>
            belongs(candidate, vault, state.recovery[candidate]!.relPath) &&
            tokenFor(candidate, state.recovery[candidate]) === change.id,
        );
        if (!recordKey) throw { code: "conflict", message: "恢复记录已变化，请重新核对。" };
        delete state.recovery[recordKey];
        persistRecovery(state.recovery);
        return receipt(entry.relPath, { kind: "discarded" });
      }
    }
  };
  return {
    source_token: checkSource,
    mutate_vault(args: MockArgs) {
      const change = args.change as VaultMutation;
      state.mutations.push(change);
      const vaultPath = String(args.vaultPath);
      if (args.vaultId !== vaultIdFor(vaultPath) || !Array.isArray(args.openPaths))
        throw new Error("missing mutation context");
      const openPaths = args.openPaths;
      return publish<MutationReceipt>(() => mutate(vaultPath, change, openPaths));
    },
    pending_rename() {
      return state.pendingRename && { ...state.pendingRename };
    },
    reconcile_rename(args: MockArgs) {
      return publish<RenameResolution>(() => {
        const plan = state.pendingRename;
        if (!plan?.from || !plan.to || !plan.token || plan.token !== args.token)
          throw { code: "conflict", message: "核对凭据已过期，请重新检查改名状态。" };
        if (args.vaultId !== vaultIdFor(String(args.vaultPath)) || !Array.isArray(args.openPaths))
          throw new Error("missing recovery context");
        // The fixture models an intact source before publication.
        if (!files[plan.from] || files[plan.to])
          throw { code: "conflict", message: "原位置已变化" };
        state.pendingRename = null;
        return { relPath: plan.from, warning: null };
      });
    },
    abandon_rename(args: MockArgs) {
      const vaultPath = String(args.vaultPath);
      if (args.vaultId !== vaultIdFor(vaultPath))
        throw { code: "conflict", message: "书库不匹配，已取消放弃。" };
      const offer = state.pendingRename?.abandon;
      if (!offer || offer.token !== args.token)
        throw { code: "conflict", message: "放弃凭据已过期，请重新核对。" };
      return publish<RenameAbandonReceipt>(() => {
        const plan = state.pendingRename!;
        const record: RenameAbandonRecord = {
          id: crypto.randomUUID().replaceAll("-", ""),
          source: plan.from && plan.to ? "plan.json" : "preparing.json",
          from: plan.from,
          to: plan.to,
          abandonedAtMs: Date.now(),
          evidenceSha256: "b".repeat(64),
          evidenceBytes: plan.from && plan.to ? 128 : 0,
          message: "已保留原始计划字节并解除未决状态；正文和草稿未被移动或删除。",
        };
        state.renameAbandons = [...state.renameAbandons, record];
        state.pendingRename = null;
        return { record, warning: null };
      });
    },
    list_rename_abandons(args: MockArgs) {
      if (args.vaultId !== vaultIdFor(String(args.vaultPath)))
        throw { code: "conflict", message: "书库不匹配，请重新核对。" };
      return {
        entries: state.renameAbandons,
        warnings: [],
      } satisfies RenameAbandonCatalog;
    },
  };
}
