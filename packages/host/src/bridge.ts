import { onBackButtonPress, exit as exitApp } from "@tauri-apps/api/app";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";

import { digest } from "./protocol";
import { HostError, toHostError } from "./errors";
import { bindStorage, type VaultStorage } from "./storage";
import type { OpenChapterMeta } from "./generated/OpenChapterMeta";
import type { VaultChangedEvent } from "./generated/VaultChangedEvent";
import type { VaultRegistration } from "./generated/VaultRegistration";
import type { VaultTree as ScannedTree } from "./generated/VaultTree";

/** Only the independent Android build attaches per-path structural actions. */
export type SafActions = Readonly<Record<string, readonly string[]>>;
export type VaultTree = ScannedTree & { safActions?: SafActions; safPending?: boolean };

export interface OpenedDocument {
  meta: Omit<OpenChapterMeta, "requestId" | "bodyHash" | "bodyBytes"> & {
    kind: "chapter" | "document";
  };
  content: string;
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
  bindVault(vaultPath: string, vaultId: string): VaultStorage;
  /** Register the vault in the app config and return its stable ID and device identity. */
  registerVault(vaultPath: string): Promise<VaultRegistration>;
  /** Start (or replace) the desktop vault watcher. */
  startWatching(vaultPath: string): Promise<void>;
  stopWatching(): Promise<void>;
  /** Resolves once the event listener is ready, before starting the Rust watcher. */
  onVaultChanged(handler: (event: VaultChangedEvent) => void): Promise<() => void>;
  listMods(): Promise<HostModCatalog>;
  readModFile(
    modId: string,
    version: string,
    relativePath: string,
    official: boolean,
  ): Promise<string>;
  showMainWindow(): Promise<void>;
  /** macOS keeps a candidate session outside the WebView's DOM. */
  discardMarkedText?(): void;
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
  if (
    !Array.isArray(data) ||
    !data.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
  )
    throw new HostError("protocol", "invalid document bytes");
  const bytes = new Uint8Array(data);
  return bytes.buffer;
}

/** Decode the binary frame returned by the `open_file` command. */
export function decodeOpenChapterFrame(
  data: ArrayBuffer | Uint8Array | number[],
  requestId: string,
): OpenedDocument {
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
  const {
    requestId: original,
    bodyHash,
    bodyBytes,
    ...meta
  } = header as unknown as OpenChapterMeta & { kind: "chapter" | "document" };
  const contentBytes = new Uint8Array(buffer, 4 + headerLength);
  if (
    !requestId ||
    original !== requestId ||
    bodyBytes !== contentBytes.length ||
    bodyHash !== digest(contentBytes)
  ) {
    throw new HostError("protocol", "正文响应与本次请求不符或内容不完整，已停止打开。");
  }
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
    discardMarkedText:
      isTauri() && /Macintosh/.test(navigator.userAgent) && !/Mobile/.test(navigator.userAgent)
        ? () => {
            void call<void>("discard_marked_text").catch((error: unknown) => {
              console.warn("[lore:host] could not clear native composition", error);
            });
          }
        : undefined,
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

    bindVault(vaultPath, vaultId) {
      return bindStorage(call, decodeOpenChapterFrame, vaultPath, vaultId);
    },

    async registerVault(vaultPath) {
      const registration = await call<VaultRegistration>("register_vault", { vaultPath });
      if (typeof registration?.vaultId !== "string" || !registration.vaultId)
        throw new HostError("protocol", "未收到书库注册身份。");
      return registration;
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
