import type { MockArgs } from "./types";
import type { SourceVersion } from "../../../packages/host/src/index";
import type { MockDisk } from "./disk";
import { belongs, collectObjects, sameVersion, walkDirs } from "./disk";

export function createSources(disk: MockDisk) {
  const { state, files, tree, providerIdentity, vaultIdFor, metaFor, tokenFor } = disk;
  const selectionFiles = (kind: string, node: any): Array<[string, string]> => {
    const pairs = new Map<string, string>();
    const addDocs = (docs: any[] = []) => {
      for (const doc of docs) pairs.set(doc.relPath, doc.entryKey);
    };
    const addDirs = (dirs: any[] = []) => {
      for (const dir of dirs) {
        for (const doc of dir.documents ?? []) pairs.set(doc.relPath, doc.entryKey);
        addDirs(dir.directories ?? []);
      }
    };
    if (kind === "book") {
      for (const chapter of node.chapters ?? []) pairs.set(chapter.relPath, chapter.entryKey);
      for (const volume of node.volumes ?? []) {
        for (const chapter of volume.chapters ?? []) pairs.set(chapter.relPath, chapter.entryKey);
      }
      addDocs(node.documents);
      addDirs(node.directories);
    } else if (kind === "volume") {
      for (const chapter of node.chapters ?? []) pairs.set(chapter.relPath, chapter.entryKey);
      const prefix = node.relPath + "/";
      for (const book of tree.books) {
        for (const doc of book.documents ?? []) {
          if (doc.relPath.startsWith(prefix)) pairs.set(doc.relPath, doc.entryKey);
        }
      }
    } else if (kind === "directory") {
      addDocs(node.documents);
      addDirs(node.directories);
    }
    return [...pairs].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  };
  const findSourceNode = (kind: string, relPath: string): any => {
    for (const book of tree.books) {
      if (kind === "book" && book.relPath === relPath) return book;
      for (const volume of book.volumes ?? []) {
        if (kind === "volume" && volume.relPath === relPath) return volume;
        if (kind === "chapter") {
          const chapter = (volume.chapters ?? []).find((item: any) => item.relPath === relPath);
          if (chapter) return chapter;
        }
      }
      if (kind === "chapter") {
        const chapter = (book.chapters ?? []).find((item: any) => item.relPath === relPath);
        if (chapter) return chapter;
      }
      if (kind === "directory") {
        const dir = walkDirs(book.directories ?? []).find((item) => item.relPath === relPath);
        if (dir) return dir;
      }
      if (kind === "document") {
        const direct = (book.documents ?? []).find((item: any) => item.relPath === relPath);
        if (direct) return direct;
        for (const dir of walkDirs(book.directories ?? [])) {
          const doc = (dir.documents ?? []).find((item: any) => item.relPath === relPath);
          if (doc) return doc;
        }
      }
    }
    if (kind === "directory")
      return walkDirs(tree.directories ?? []).find((item) => item.relPath === relPath);
    if (kind === "document") {
      const direct = (tree.documents ?? []).find((item: any) => item.relPath === relPath);
      if (direct) return direct;
      for (const dir of walkDirs(tree.directories ?? [])) {
        const doc = (dir.documents ?? []).find((item: any) => item.relPath === relPath);
        if (doc) return doc;
      }
    }
    return undefined;
  };
  // Stable opaque values for snapshots of the visible source and its contents.
  // The real subtree proof, including object identity, is tested in packages/ui/tests.
  const sourceToken = (vault: string, relPath: string): string => {
    let source: unknown;
    collectObjects(tree, (item) => {
      if (item.relPath === relPath) source = item;
    });
    if (!source || state.deleted.includes(relPath)) {
      throw { code: "not-found", message: "原位置已变化" };
    }
    const contents = Object.keys(files)
      .filter((path) => path === relPath || path.startsWith(relPath + "/"))
      .map((path) => [
        path,
        metaFor(vault, path),
        providerIdentity(vault, path),
        state.deleted.includes(path),
      ]);
    const drafts = Object.entries(state.recovery).filter(
      ([key, log]) =>
        belongs(key, vault, log.relPath) &&
        (log.relPath === relPath || log.relPath.startsWith(relPath + "/")),
    );
    return tokenFor(vault, source, contents, vault.startsWith("content://") ? [] : drafts);
  };
  function checkSource(args: MockArgs) {
    const vault = String(args.vaultPath);
    if (args.vaultId !== vaultIdFor(vault)) throw new Error("wrong vault id");
    const selection = args.selection as {
      kind?: string;
      relPath?: string;
      entryKey?: string;
      title?: string;
      files?: Array<[string, string]>;
    };
    const source = String(selection?.relPath ?? "");
    if (!selection || typeof selection.relPath !== "string")
      throw { code: "conflict", message: "所选条目与来源不一致，请刷新书库后重试" };
    const node = findSourceNode(selection.kind ?? "", source);
    if (!node || node.entryKey !== selection.entryKey)
      throw { code: "conflict", message: "所选条目的身份已变化，请刷新书库后重试" };
    const expectedTitle =
      selection.kind === "book" || selection.kind === "volume" || selection.kind === "directory"
        ? node.name
        : node.title;
    if (selection.title !== expectedTitle)
      throw { code: "conflict", message: "所选条目的标题已变化，请刷新书库后重试" };
    const expectedFiles = selectionFiles(selection.kind ?? "", node);
    const actualFiles = Array.isArray(selection.files)
      ? selection.files.map(([rel, key]) => [rel, key] as [string, string])
      : null;
    if (
      !actualFiles ||
      JSON.stringify([...actualFiles].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) !==
        JSON.stringify(expectedFiles)
    )
      throw { code: "conflict", message: "所选条目的文稿范围已变化，请刷新书库后重试" };
    const accepted = args.accepted as SourceVersion[];
    if (!Array.isArray(accepted)) throw new Error("missing source versions");
    for (const { relPath, version, providerIdentity: identity } of accepted) {
      if (relPath !== source && !relPath.startsWith(source + "/"))
        throw new Error("unexpected version outside source");
      if (
        !files[relPath] ||
        state.deleted.includes(relPath) ||
        !sameVersion(version, metaFor(vault, relPath)) ||
        identity !== providerIdentity(vault, relPath)
      )
        throw { code: "conflict", message: "原位置已变化，请重新核对" };
    }
    return sourceToken(vault, source);
  }
  return { sourceToken, checkSource };
}
