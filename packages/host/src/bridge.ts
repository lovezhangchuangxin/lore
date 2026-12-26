import { onBackButtonPress, exit as exitApp } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";

import { HostError, toHostError } from "./errors";
import type { CreateResult } from "./generated/CreateResult";
import type { ImportBookResult } from "./generated/ImportBookResult";
import type { ImportDocumentResult } from "./generated/ImportDocumentResult";
import type { OpenChapterMeta } from "./generated/OpenChapterMeta";
import type { RecoveryInfo } from "./generated/RecoveryInfo";
import type { RenameResult } from "./generated/RenameResult";
import type { SaveMode } from "./generated/SaveMode";
import type { RecoverySet } from "./generated/RecoverySet";
import type { SaveResult } from "./generated/SaveResult";
import type { VaultChangedEvent } from "./generated/VaultChangedEvent";
import type { VaultRegistration } from "./generated/VaultRegistration";
import type { VaultTree as ScannedTree } from "./generated/VaultTree";

/** Only the independent Android build attaches per-path structural actions. */
export type SafActions = Readonly<Record<string, readonly string[]>>;
export type VaultTree = ScannedTree & { safActions?: SafActions; safPending?: boolean };

export interface OpenedDocument {
  meta: OpenChapterMeta & { kind: "chapter" | "document" };
  content: string;
}

export interface SaveFileInput {
  vaultPath: string;
  relPath: string;
  content: string;
  /** The SAF object the editor accepted on open or reload, even for explicit overwrites. */
  providerIdentity?: string;
  /** Both baseline fields must be null for an explicit overwrite. */
  expectedMtimeMs: number | null;
  /** Hash of the raw bytes last opened or saved. */
  expectedHash: string | null;
}

export type ImportSourceKind = "book" | "document";

export interface LocalRecoveryEntry {
  id: string;
  tree: string;
  relPath: string;
  savedAtMs: number | null;
  deviceName: string | null;
  byteCount: number;
  source: "draft" | "pending" | "archive" | "damaged" | "imported";
  integrity: "structure" | "checksum" | null;
  versions: LocalRecoveryCopy["version"][];
}

export interface LocalRecoveryCopy {
  version: "draft" | "before" | "prior";
  content: string;
  byteCount: number;
  encoding: string;
  bom: boolean;
  newline: string;
  lossy: boolean;
  truncated: boolean;
}

interface ArchiveBackup {
  identity: string;
  tree: string;
  name: string;
}

/** Available without an attached vault. Exports the selected bytes, never the displayed text. */
export interface LocalRecovery {
  checkOperation(id: string): Promise<string>;
  list(
    offset: number,
    query: string,
  ): Promise<{
    operations: {
      id: string;
      tree: string;
      kind: "rename" | "document" | "directory" | "damaged";
      from: string;
      to: string;
      protected: string[];
      publishing: boolean;
      rawIds: string[];
    }[];
    entries: LocalRecoveryEntry[];
    totalEntries: number;
    unreadable: number;
    totalBytes: number;
    archiveBytes: number;
    importedBytes: number;
    damagedBytes: number;
  }>;
  pickArchive(): Promise<LocalRecoveryEntry | null>;
  keepArchive(id: string): Promise<boolean>;
  releasePreview(id: string): Promise<void>;
  inspect(id: string, version: LocalRecoveryCopy["version"]): Promise<LocalRecoveryCopy>;
  exportCopy(id: string, version: LocalRecoveryCopy["version"] | "raw"): Promise<string | null>;
  backupArchive(id: string): Promise<ArchiveBackup | null>;
  removeArchive(id: string, backup: ArchiveBackup): Promise<void>;
}

/** One bundled or installed Mod. Pin its source when reading the declared entry. */
export interface HostModEntry {
  id: string;
  version: string;
  official: boolean;
  packageJson: unknown;
}

export interface HostModCatalog {
  /** Candidates per ID in descending semver order. Select the first valid manifest. */
  entries: HostModEntry[];
  warnings: string[];
}

export interface HostBridge {
  readonly localRecovery?: LocalRecovery;
  /** Open the native folder picker. Returns `null` when cancelled. */
  pickVaultFolder(): Promise<string | null>;
  scanVault(vaultPath: string): Promise<VaultTree>;
  pickImportFile(kind: ImportSourceKind): Promise<string | null>;
  openFile(vaultPath: string, relPath: string): Promise<OpenedDocument>;
  saveFile(input: SaveFileInput): Promise<SaveResult>;
  /** Register the vault in the app config and return its stable ID and device identity. */
  registerVault(vaultPath: string): Promise<VaultRegistration>;
  readRecovery(vaultPath: string, vaultId: string, relPath: string): Promise<RecoverySet>;
  writeRecovery(
    vaultPath: string,
    vaultId: string,
    relPath: string,
    content: string,
    preservePrevious?: boolean,
  ): Promise<string>;
  clearRecovery(
    vaultPath: string,
    vaultId: string,
    relPath: string,
    token: string | null,
  ): Promise<boolean>;
  /** Start (or replace) the desktop vault watcher. */
  startWatching(vaultPath: string): Promise<void>;
  stopWatching(): Promise<void>;
  /** Resolves once the event listener is ready, before starting the Rust watcher. */
  onVaultChanged(handler: (event: VaultChangedEvent) => void): Promise<() => void>;
  createBook(vaultPath: string, name: string): Promise<CreateResult>;
  createVolume(vaultPath: string, bookRelPath: string, name: string): Promise<CreateResult>;
  createChapter(
    vaultPath: string,
    bookRelPath: string,
    title: string,
    volume: string | null,
  ): Promise<CreateResult>;
  createDirectory(
    vaultPath: string,
    parentRelPath: string | null,
    name: string,
  ): Promise<CreateResult>;
  createDocument(
    vaultPath: string,
    parentRelPath: string | null,
    title: string,
  ): Promise<CreateResult>;
  renameEntry(
    vaultPath: string,
    vaultId: string,
    relPath: string,
    newName: string,
  ): Promise<RenameResult & { tree?: VaultTree }>;
  renameChapterTitle(
    vaultPath: string,
    relPath: string,
    title: string,
    expected: SaveResult,
  ): Promise<SaveResult>;
  deleteEntry(vaultPath: string, relPath: string): Promise<void>;
  importBookFromTxt(vaultPath: string, sourcePath: string, name: string): Promise<ImportBookResult>;
  importDocument(
    vaultPath: string,
    sourcePath: string,
    parentRelPath: string | null,
    name: string | null,
  ): Promise<ImportDocumentResult>;
  listMods(): Promise<HostModCatalog>;
  readModFile(
    modId: string,
    version: string,
    relativePath: string,
    official: boolean,
  ): Promise<string>;
  showMainWindow(): Promise<void>;
  /**
   * Listen for native window close requests. The request is kept pending until
   * the shell flushes edits and explicitly calls `destroyWindow()`.
   */
  onCloseRequested(handler: () => void): () => void;
  /** Close the current window after its close request was accepted. */
  destroyWindow(): Promise<void>;
  /** Listen for the desktop app menu / macOS Quit shortcut. */
  onQuitRequested(handler: () => void): () => void;
  /** Listen for the Android back button; returns a disposer that restores default handling. */
  onBackButtonPress(handler: () => void): () => void;
  /** Exit the app (finishes the Android activity when the root page is left). */
  exitApp(): Promise<void>;
}

function frameBytes(data: ArrayBuffer | Uint8Array | number[]): ArrayBuffer {
  if (data instanceof ArrayBuffer) {
    return data;
  }
  if (ArrayBuffer.isView(data)) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  }
  const bytes = new Uint8Array(data);
  return bytes.buffer;
}

/** Decode the binary frame returned by the `open_file` command. */
export function decodeOpenChapterFrame(data: ArrayBuffer | Uint8Array | number[]): OpenedDocument {
  const buffer = frameBytes(data);
  if (buffer.byteLength < 4) {
    throw new HostError("protocol", "chapter response is truncated");
  }
  const view = new DataView(buffer);
  const headerLength = view.getUint32(0, true);
  if (4 + headerLength > buffer.byteLength) {
    throw new HostError("protocol", "chapter header length is out of range");
  }
  // Rust already removed the file BOM. A second leading U+FEFF belongs to the text.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const headerBytes = new Uint8Array(buffer, 4, headerLength);
  let rawHeader: unknown;
  try {
    rawHeader = JSON.parse(decoder.decode(headerBytes));
  } catch (error) {
    throw new HostError("protocol", `invalid chapter header: ${String(error)}`);
  }
  if (rawHeader === null || typeof rawHeader !== "object") {
    throw new HostError("protocol", "invalid chapter header: expected an object");
  }
  const header = rawHeader as Record<string, unknown>;
  if (
    typeof header.relPath !== "string" ||
    (header.kind !== "chapter" && header.kind !== "document") ||
    typeof header.encoding !== "string" ||
    (header.newline !== "lf" && header.newline !== "crlf" && header.newline !== "cr") ||
    typeof header.bom !== "boolean" ||
    typeof header.lossy !== "boolean" ||
    !Number.isSafeInteger(header.mtimeMs) ||
    typeof header.hash !== "string" ||
    !header.hash ||
    (header.providerIdentity !== undefined &&
      (typeof header.providerIdentity !== "string" || !header.providerIdentity))
  ) {
    throw new HostError("protocol", "invalid chapter header: missing or invalid fields");
  }
  const meta = header as unknown as OpenChapterMeta & { kind: "chapter" | "document" };
  const contentBytes = new Uint8Array(buffer, 4 + headerLength);
  try {
    return { meta, content: decoder.decode(contentBytes) };
  } catch {
    throw new HostError("protocol", "invalid UTF-8 chapter body");
  }
}

function runDisposer(dispose: () => unknown): void {
  try {
    // Tauri's unlisten functions are actually async even though the public
    // type is `() => void`; a rejected cleanup must not go unhandled.
    void Promise.resolve(dispose()).catch((error: unknown) => {
      console.warn("[lore:host] listener cleanup failed", error);
    });
  } catch (error) {
    console.warn("[lore:host] listener cleanup failed", error);
  }
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw toHostError(error);
  }
}

function isVaultChange(value: unknown): value is VaultChangedEvent["changes"][number] {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const change = value as { relPath?: unknown; kind?: unknown };
  return (
    typeof change.relPath === "string" &&
    change.relPath.length > 0 &&
    (change.kind === "modified" || change.kind === "deleted")
  );
}

function parseVaultChangedEvent(payload: unknown): VaultChangedEvent | null {
  if (payload === null || typeof payload !== "object") {
    return null;
  }
  const event = payload as { vaultPath?: unknown; changes?: unknown };
  if (
    typeof event.vaultPath !== "string" ||
    !Array.isArray(event.changes) ||
    !event.changes.every(isVaultChange)
  ) {
    return null;
  }
  return payload as VaultChangedEvent;
}

export function createHostBridge(): HostBridge {
  const hasRecovery = (globalThis as { __LORE_SAF_RECOVERY__?: boolean }).__LORE_SAF_RECOVERY__;
  return {
    localRecovery: hasRecovery
      ? {
          list: (offset, query) => call("list_local_recovery", { offset, query }),
          checkOperation: (id) => call("check_local_operation", { id }),
          inspect: (id, version) => call("inspect_local_recovery", { id, version }),
          pickArchive: () => call("pick_local_archive"),
          keepArchive: (id) => call("keep_local_archive", { id }),
          releasePreview: (id) => call("release_local_preview", { id }),
          backupArchive: (id) => call("backup_local_archive", { id }),
          removeArchive: (id, backup) => call("remove_local_archive", { id, backup }),
          exportCopy: (id, version) => call("export_local_recovery", { id, version }),
        }
      : undefined,
    async pickVaultFolder() {
      if (typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent)) {
        return call<string | null>("pick_mobile_vault");
      }
      try {
        const selected = await open({
          directory: true,
          multiple: false,
          title: "选择 Lore 书库文件夹",
        });
        return typeof selected === "string" ? selected : null;
      } catch (error) {
        const hostError = toHostError(error);
        // Other mobile WebViews may also lack a directory picker.
        if (hostError.message.includes("Folder picker is not implemented on mobile")) {
          return await call<string | null>("pick_mobile_vault");
        }
        throw hostError;
      }
    },

    scanVault(vaultPath) {
      return call<VaultTree>("scan_vault", { vaultPath });
    },

    async pickImportFile(kind) {
      try {
        const selected = await open({
          directory: false,
          multiple: false,
          title:
            kind === "book" ? "选择要导入为书的 TXT 文件" : "选择要导入的 TXT 或 Markdown 文件",
          filters:
            kind === "book"
              ? [{ name: "TXT 文本", extensions: ["txt"] }]
              : [{ name: "TXT / Markdown", extensions: ["txt", "md"] }],
        });
        return typeof selected === "string" ? selected : null;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // tauri-plugin-dialog rejects with this text when the picker is cancelled.
        if (/cancel/i.test(message)) {
          return null;
        }
        throw toHostError(error);
      }
    },

    async openFile(vaultPath, relPath) {
      const data = await call<ArrayBuffer | Uint8Array | number[]>("open_file", {
        vaultPath,
        relPath,
      });
      const document = decodeOpenChapterFrame(data);
      if (document.meta.relPath !== relPath) {
        throw new HostError("protocol", "返回的文档路径与请求不匹配，已停止打开。");
      }
      if (vaultPath.startsWith("content://") && !document.meta.providerIdentity) {
        throw new HostError("protocol", "文件缺少提供方身份，已停止打开。");
      }
      return document;
    },

    async saveFile(input) {
      const saf = input.vaultPath.startsWith("content://");
      if (saf && !input.providerIdentity) {
        throw new HostError("conflict", "无法确认原文件身份，已停止写入。");
      }
      const { expectedMtimeMs, expectedHash } = input;
      let mode: SaveMode;
      if (expectedMtimeMs === null && expectedHash === null) mode = "overwrite";
      else if (expectedMtimeMs !== null && Number.isSafeInteger(expectedMtimeMs) && expectedHash)
        mode = { checked: { mtimeMs: expectedMtimeMs, hash: expectedHash } };
      else throw new HostError("protocol", "保存基线不完整，已停止写入。");
      const saved = await call<SaveResult>("save_file", {
        vaultPath: input.vaultPath,
        relPath: input.relPath,
        content: input.content,
        ...(saf
          ? {
              expectedIdentity: input.providerIdentity,
              overwrite: mode === "overwrite",
              expectedHash,
            }
          : { mode }),
      });
      if (!Number.isSafeInteger(saved?.mtimeMs) || typeof saved.hash !== "string" || !saved.hash) {
        throw new HostError("write-uncertain", "保存回执不完整，请先核对磁盘内容。");
      }
      return saved;
    },

    registerVault(vaultPath) {
      return call<VaultRegistration>("register_vault", { vaultPath });
    },

    async readRecovery(vaultPath, vaultId, relPath) {
      const args = { vaultPath, vaultId, relPath };
      let result: RecoverySet;
      if (vaultPath.startsWith("content://")) {
        const info = await call<RecoveryInfo | null>("read_recovery", args);
        result = { records: info === null ? [] : [{ token: "saf", info }], warnings: [] };
      } else result = await call<RecoverySet>("read_recovery", args);
      if (
        !Array.isArray(result?.records) ||
        !Array.isArray(result.warnings) ||
        result.warnings.some((warning) => typeof warning !== "string") ||
        result.records.some(
          (entry) =>
            typeof entry?.token !== "string" ||
            !entry.token ||
            entry.info?.log?.relPath !== relPath ||
            typeof entry.info.log.content !== "string",
        )
      ) {
        throw new HostError("protocol", "恢复记录不完整或与文档路径不匹配。");
      }
      return result;
    },

    async writeRecovery(vaultPath, vaultId, relPath, content, preservePrevious = false) {
      const args = { vaultPath, vaultId, relPath, content };
      if (vaultPath.startsWith("content://")) {
        await call("write_recovery", { ...args, preservePrevious });
        return "saf";
      }
      const token = await call<string>("write_recovery", args);
      if (typeof token !== "string" || !token)
        throw new HostError("protocol", "未收到恢复记录标识。");
      return token;
    },

    async clearRecovery(vaultPath, vaultId, relPath, token) {
      const args = { vaultPath, vaultId, relPath };
      if (vaultPath.startsWith("content://")) return call<boolean>("clear_recovery", args);
      if (typeof token !== "string" || !token)
        throw new HostError("protocol", "缺少清理所需的恢复记录标识。");
      return call<boolean>("clear_recovery", { ...args, token });
    },

    startWatching(vaultPath) {
      return call<void>("start_watching", { vaultPath });
    },

    stopWatching() {
      return call<void>("stop_watching");
    },

    async onVaultChanged(handler) {
      let disposed = false;
      const unlisten = await listen<VaultChangedEvent>("lore://vault-changed", (event) => {
        if (disposed) return;
        const payload = parseVaultChangedEvent(event.payload);
        if (payload !== null) handler(payload);
      });
      return () => {
        if (disposed) return;
        disposed = true;
        runDisposer(unlisten);
      };
    },

    createBook(vaultPath, name) {
      return call<CreateResult>("create_book", { vaultPath, name });
    },

    createVolume(vaultPath, bookRelPath, name) {
      return call<CreateResult>("create_volume", { vaultPath, bookRelPath, name });
    },

    createChapter(vaultPath, bookRelPath, title, volume) {
      return call<CreateResult>("create_chapter", { vaultPath, bookRelPath, title, volume });
    },

    createDirectory(vaultPath, parentRelPath, name) {
      return call<CreateResult>("create_directory", { vaultPath, parentRelPath, name });
    },

    createDocument(vaultPath, parentRelPath, title) {
      return call<CreateResult>("create_document", { vaultPath, parentRelPath, title });
    },

    renameEntry(vaultPath, vaultId, relPath, newName) {
      return call<RenameResult>("rename_entry", { vaultPath, vaultId, relPath, newName });
    },

    renameChapterTitle(vaultPath, relPath, title, expected) {
      return call<SaveResult>("rename_chapter_title", { vaultPath, relPath, title, expected });
    },

    deleteEntry(vaultPath, relPath) {
      return call<void>("delete_entry", { vaultPath, relPath });
    },

    importBookFromTxt(vaultPath, sourcePath, name) {
      return call<ImportBookResult>("import_book_from_txt", {
        vaultPath,
        sourcePath,
        name,
      });
    },

    importDocument(vaultPath, sourcePath, parentRelPath, name) {
      return call<ImportDocumentResult>("import_document", {
        vaultPath,
        sourcePath,
        parentRelPath,
        name,
      });
    },

    listMods() {
      return call<HostModCatalog>("list_mods");
    },

    readModFile(modId, version, relativePath, official) {
      return call<string>("read_mod_file", { modId, version, relativePath, official });
    },

    async showMainWindow() {
      const window = getCurrentWindow();
      await window.show();
      await window.setFocus();
    },

    onCloseRequested(handler) {
      let disposed = false;
      let unlisten: (() => void) | null = null;
      void (async () => {
        try {
          const dispose = await getCurrentWindow().onCloseRequested((event) => {
            if (disposed) {
              return;
            }
            // Keep the window alive until the shell has flushed every edit and
            // called destroyWindow(); destroying here would skip the flush.
            event.preventDefault();
            handler();
          });
          if (disposed) {
            runDisposer(dispose);
            return;
          }
          unlisten = dispose;
        } catch (error) {
          // Also catches getCurrentWindow() throwing outside Tauri (browser dev).
          console.warn("[lore:host] close-requested listener unavailable", error);
        }
      })();
      return () => {
        disposed = true;
        const dispose = unlisten;
        unlisten = null;
        if (dispose !== null) {
          runDisposer(dispose);
        }
      };
    },

    async destroyWindow() {
      await getCurrentWindow().destroy();
    },

    onQuitRequested(handler) {
      let disposed = false;
      let unlisten: (() => void) | null = null;
      void (async () => {
        try {
          const dispose = await listen("lore://quit-requested", () => {
            if (!disposed) {
              handler();
            }
          });
          if (disposed) {
            runDisposer(dispose);
            return;
          }
          unlisten = dispose;
        } catch (error) {
          console.warn("[lore:host] quit-requested listener unavailable", error);
        }
      })();
      return () => {
        disposed = true;
        const dispose = unlisten;
        unlisten = null;
        if (dispose !== null) {
          runDisposer(dispose);
        }
      };
    },

    onBackButtonPress(handler) {
      let disposed = false;
      let unlisten: (() => void) | null = null;
      void (async () => {
        try {
          const listener = await onBackButtonPress(() => {
            if (!disposed) {
              handler();
            }
          });
          if (disposed) {
            runDisposer(() => listener.unregister());
            return;
          }
          unlisten = () => runDisposer(() => listener.unregister());
        } catch (error) {
          console.warn("[lore:host] back button listener unavailable", error);
        }
      })();
      return () => {
        disposed = true;
        const dispose = unlisten;
        unlisten = null;
        if (dispose !== null) {
          dispose();
        }
      };
    },

    async exitApp() {
      await exitApp(0);
    },
  };
}
