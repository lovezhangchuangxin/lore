import type { SaveResult, WriteOutcome } from "../../../packages/host/src/index";
import type { MockChapter, MockRecoveryLog, MockState, InstallTauriMockOptions } from "./types";
import {
  FIRST_VAULT,
  FIRST_VERSION,
  SECOND_VAULT,
  DEFAULT_VAULT_TREE,
  DEFAULT_CHAPTERS,
} from "./books";

const recoveryStorageKey = "__loreMockRecovery";
const loadRecovery = (): Record<string, MockRecoveryLog> => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(recoveryStorageKey) ?? "{}");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, MockRecoveryLog>)
      : {};
  } catch {
    return {};
  }
};
export const persistRecovery = (logs: Record<string, MockRecoveryLog>): void => {
  try {
    localStorage.setItem(recoveryStorageKey, JSON.stringify(logs));
  } catch {
    // Best effort like the real recovery log write.
  }
};
export const recoveryKey = (vaultPath: string, relPath: string): string =>
  `${vaultPath}\u0000${relPath}`;
const validEntryKey = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
export const draftKey = (vault: string, path: string) =>
  recoveryKey(vault, path) +
  (vault.startsWith("content://") ? "" : "\u0000" + crypto.randomUUID().replaceAll("-", ""));
export const belongs = (key: string, vault: string, path: string) =>
  key === recoveryKey(vault, path) || key.startsWith(recoveryKey(vault, path) + "\u0000");
export const activeRecord = (key: string, vault: string, path: string) => {
  if (!vault.startsWith("content://")) return belongs(key, vault, path);
  const base = recoveryKey(vault, path);
  return key === base || key === base + "\u0000pending";
};
export const isChapterPath = (relPath: string): boolean =>
  /^[^/]+\/正文\/(?:[^/]+\/)?[^/]+\.md$/i.test(relPath);
export const sameVersion = (a: SaveResult, b: SaveResult): boolean =>
  a.mtimeMs === b.mtimeMs && a.hash === b.hash && a.fileKey === b.fileKey;
export const walkDirs = (dirs: any[]): any[] =>
  dirs.flatMap((dir) => [dir, ...walkDirs(dir.directories ?? [])]);
export const collectObjects = (value: any, visit: (item: any) => void): void => {
  if (Array.isArray(value)) {
    for (const item of value) collectObjects(item, visit);
  } else if (value && typeof value === "object") {
    if (typeof value.relPath === "string") visit(value);
    for (const key of Object.keys(value)) {
      if (key !== "relPath") collectObjects(value[key], visit);
    }
  }
};
export const titleFromContent = (relPath: string, content: string): string => {
  const first = (content.split("\n", 1)[0] ?? "").replace(/\r$/u, "");
  if (first.startsWith("# ")) {
    const title = first.slice(2).trim();
    if (title) return title;
  }
  const name = relPath.slice(relPath.lastIndexOf("/") + 1);
  return name.toLowerCase().endsWith(".md") ? name.slice(0, -3) : name;
};

const vaultIdFor = (vaultPath: string): string => {
  if (vaultPath === FIRST_VAULT) return "vault-mock-1";
  if (vaultPath === SECOND_VAULT) return "vault-mock-2";
  let hash = 0;
  for (const ch of vaultPath) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `vault-mock-${hash}`;
};

const ensureKeys = (node: any): void => {
  if (validEntryKey(node.entryKey)) return;
  node.entryKey = FIRST_VERSION.fileKey;
};
const ensureDirectoryKeys = (dirs: any[]): void => {
  for (const dir of dirs) {
    ensureKeys(dir);
    for (const doc of dir.documents ?? []) ensureKeys(doc);
    ensureDirectoryKeys(dir.directories ?? []);
  }
};

export function createDisk({
  chapters = DEFAULT_CHAPTERS,
  vaultTree = DEFAULT_VAULT_TREE,
  pendingRename,
}: InstallTauriMockOptions) {
  const state: MockState = {
    saved: [],
    mutations: [],
    pendingRename: pendingRename ?? null,
    renameAbandons: [],
    conflictNext: false,
    nextVaultPath: null,
    deleted: [],
    windowDestroyed: 0,
    appExited: 0,
    dialogPaths: [],
    calls: [],
    opened: 0,
    failNext: {},
    recovery: loadRecovery(),
    fonts: {},
    watchedVaultPath: null,
    deviceId: "mock-device",
    deviceName: "测试电脑",
  };
  window.__loreMock = state;
  // Simulated writes outlive the WebView. A reload after saving must not
  // silently reset the file version and make a retained draft match again.
  const diskKey = "__loreMockDisk";
  const disk = JSON.parse(localStorage.getItem(diskKey) ?? "{}");
  if ("pendingRename" in disk) state.pendingRename = disk.pendingRename;
  if (Array.isArray(disk.renameAbandons)) state.renameAbandons = disk.renameAbandons;
  if (disk.fonts && typeof disk.fonts === "object") state.fonts = disk.fonts;
  const providerIds = new Map<string, string>(disk.providerIds);
  const providerIdentity = (vaultPath: string, relPath: string) => {
    if (!vaultPath.startsWith("content://")) return undefined;
    const key = recoveryKey(vaultPath, relPath);
    let id = providerIds.get(key);
    if (!id) {
      id = crypto.randomUUID().replaceAll("-", "").repeat(2);
      providerIds.set(key, id);
      persistDisk();
    }
    return id;
  };
  const tree: any = disk.tree ?? JSON.parse(JSON.stringify(vaultTree));
  tree.directories ??= [];
  tree.documents ??= [];
  tree.notices ??= [];
  for (const book of tree.books) {
    ensureKeys(book);
    book.directories ??= [];
    book.documents ??= [];
    book.volumes ??= [];
    for (const chapter of book.chapters ?? []) ensureKeys(chapter);
    for (const doc of book.documents) ensureKeys(doc);
    ensureDirectoryKeys(book.directories);
    for (const volume of book.volumes) {
      ensureKeys(volume);
      volume.chapters ??= [];
      for (const chapter of volume.chapters) ensureKeys(chapter);
    }
  }
  for (const doc of tree.documents) ensureKeys(doc);
  ensureDirectoryKeys(tree.directories);
  const files: Record<string, MockChapter> = disk.files ?? chapters;
  const overlays: Record<string, Record<string, string>> = disk.overlays ?? {};
  const metas: Record<string, Record<string, SaveResult>> = disk.metas ?? {};
  state.deleted = disk.deleted ?? [];
  let externalSeq: number = disk.externalSeq ?? 1;
  const persistDisk = () =>
    localStorage.setItem(
      diskKey,
      JSON.stringify({
        tree,
        files,
        overlays,
        metas,
        deleted: state.deleted,
        externalSeq,
        providerIds: [...providerIds],
        pendingRename: state.pendingRename,
        renameAbandons: state.renameAbandons,
        fonts: state.fonts,
      }),
    );
  const treeCopy = (): any => JSON.parse(JSON.stringify(tree));
  const overlayFor = (vaultPath: string): Record<string, string> => (overlays[vaultPath] ??= {});
  const metaFor = (vaultPath: string, relPath: string): SaveResult => {
    const vaultMetas = (metas[vaultPath] ??= {});
    const saf = vaultPath.startsWith("content://");
    return (vaultMetas[relPath] ??= {
      ...FIRST_VERSION,
      mtimeMs: saf ? 0 : FIRST_VERSION.mtimeMs,
      fileKey: saf ? undefined : FIRST_VERSION.fileKey,
    });
  };
  // The production host hashes the source and its bytes. Distinct snapshots
  // get distinct opaque tokens here, including edits at the very same path.
  const tokens = new Map<string, string>();
  const tokenFor = (...parts: unknown[]): string => {
    const snapshot = JSON.stringify(parts);
    let token = tokens.get(snapshot);
    if (!token) {
      token = (tokens.size + 1).toString(16).padStart(64, "0");
      tokens.set(snapshot, token);
    }
    return token;
  };
  const contentAt = (vaultPath: string, relPath: string, fallback: string): string => {
    const overlay = overlays[vaultPath];
    if (overlay && relPath in overlay) return overlay[relPath] as string;
    return fallback;
  };
  const updateNode = (relPath: string, patch: { title?: string; entryKey?: string }): void => {
    collectObjects(tree, (item) => {
      if (item.relPath !== relPath) return;
      if (patch.entryKey && validEntryKey(patch.entryKey)) item.entryKey = patch.entryKey;
      if (patch.title !== undefined && item.title !== undefined) item.title = patch.title;
    });
  };
  const publish = <T>(operation: () => T): WriteOutcome<T> => {
    try {
      const value = operation();
      persistDisk();
      return { status: "committed", value };
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        typeof error.code === "string" &&
        "message" in error &&
        typeof error.message === "string"
      ) {
        return { status: "rejected", code: error.code, message: error.message };
      }
      throw error;
    }
  };
  const replaceVersion = (vault: string, relPath: string, contentHash?: string): SaveResult => {
    const old = metaFor(vault, relPath);
    const saf = vault.startsWith("content://");
    const mtimeMs = saf ? 0 : Math.max(old.mtimeMs + 1, 1000 + state.saved.length);
    const hash = contentHash ?? (saf ? externalSeq++ : mtimeMs).toString(16).padStart(64, "a");
    return (metas[vault]![relPath] = {
      mtimeMs,
      hash,
      fileKey: old.fileKey && mtimeMs.toString(16).padStart(64, "b"),
    });
  };

  return {
    state,
    tree,
    files,
    overlays,
    metas,
    providerIds,
    providerIdentity,
    vaultIdFor,
    treeCopy,
    overlayFor,
    metaFor,
    tokenFor,
    contentAt,
    updateNode,
    publish,
    replaceVersion,
    persistDisk,
    nextSequence: () => externalSeq++,
  };
}
export type MockDisk = ReturnType<typeof createDisk>;
