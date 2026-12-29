import type {
  PendingRename,
  RecoveryLog,
  RenameAbandonRecord,
  SaveMode,
  SaveResult,
  VaultMutation,
} from "../../../packages/host/src/index";

export interface MockChapter {
  content: string;
  encoding: string;
  newline: "lf" | "crlf" | "cr";
  bom: boolean;
}

export interface MockRecoveryLog extends RecoveryLog {
  baseline: SaveResult;
  providerIdentity?: string;
}

export interface MockRecoverySeed {
  vaultPath: string;
  relPath: string;
  content: string;
  savedAtMs?: number;
  deviceId?: string;
  deviceName?: string;
  kind?: string;
  version?: number;
  slot?: "draft" | "pending" | "archive";
}

export interface MockFont {
  fileName: string;
  /** Base64 of the stored bytes. */
  bytes: string;
}

export interface MockState {
  saved: Array<{
    vaultPath: string;
    relPath: string;
    content: string;
    vaultId: string;
    mode: SaveMode;
    expectedIdentity?: string;
  }>;
  mutations: VaultMutation[];
  pendingRename: PendingRename | null;
  renameAbandons: RenameAbandonRecord[];
  /** When set, the next save is refused the way Rust refuses a stale mtime. */
  conflictNext: boolean;
  /** Path returned by the next folder picker call; `null` keeps the first vault. */
  nextVaultPath: string | null;
  /** Chapter paths `open_file` reports as missing, as if deleted outside the app. */
  deleted: string[];
  /** Native window destroy requests received through `plugin:window|destroy`. */
  windowDestroyed: number;
  /** App exit requests received through `plugin:app|exit`. */
  appExited: number;
  /** Queued answers for the native file picker used by imports. */
  dialogPaths: Array<string | null>;
  /** Commands invoked so far (including plugin calls). */
  calls: string[];
  /** `open_file` calls that have answered, delayed ones included. */
  opened: number;
  /** Force the next invocation of a command to fail. */
  failNext: Record<string, { code: string; message: string } | undefined>;
  /** Recovery logs persisted across `page.reload()` via localStorage. */
  recovery: Record<string, MockRecoveryLog>;
  /** Fonts imported by `import_font`, persisted like the app's data directory. */
  fonts: Record<string, MockFont>;
  /** Vault currently passed to `start_watching`. */
  watchedVaultPath: string | null;
  deviceId: string;
  deviceName: string;
}

/** Simulate native events delivered to the WebView. */
export interface MockEmitter {
  windowClose(times?: number): void;
  appQuit(times?: number): void;
  backButton(times?: number): void;
  externalWrite(input: {
    vaultPath: string;
    relPath: string;
    content: string;
    emit?: boolean;
  }): void;
  externalDelete(input: { vaultPath: string; relPath: string; emit?: boolean }): void;
  vaultChanged(event: {
    vaultPath: string;
    changes: Array<{ relPath: string; kind: "modified" | "deleted" }>;
  }): void;
  seedRecovery(input: MockRecoverySeed): void;
  providerIdentity(vaultPath: string, relPath: string): string | undefined;
}

export interface MockChapterSummary {
  readonly title: string;
  readonly relPath: string;
  readonly fileName: string;
}

export interface MockDirectorySummary {
  readonly name: string;
  readonly relPath: string;
  readonly directories: ReadonlyArray<MockDirectorySummary>;
  readonly documents: ReadonlyArray<MockChapterSummary>;
}

export interface MockBookSummary {
  readonly directories?: ReadonlyArray<MockDirectorySummary>;
  readonly documents?: ReadonlyArray<MockChapterSummary>;
  readonly name: string;
  readonly relPath: string;
  readonly chapters: ReadonlyArray<MockChapterSummary>;
  readonly volumes: ReadonlyArray<MockBookSummary>;
}

export interface MockVaultTree {
  readonly safPending?: boolean;
  readonly safActions?: Record<string, string[]>;
  readonly books: ReadonlyArray<MockBookSummary>;
  readonly directories?: ReadonlyArray<MockDirectorySummary>;
  readonly documents?: ReadonlyArray<MockChapterSummary>;
  readonly notices?: ReadonlyArray<{ code: string; relPath: string; message: string }>;
}

export interface InstallTauriMockOptions {
  readonly modWarnings?: string[];
  readonly images?: Readonly<Record<string, string>>;
  readonly pendingRename?: PendingRename;
  /** Replace the scanned vault tree, for example with a very large book. */
  readonly vaultTree?: MockVaultTree;
  /**
   * Replace the files `open_file` can read. Custom `vaultTree` paths are not
   * added automatically; include them here if the test opens those chapters.
   */
  readonly chapters?: Readonly<Record<string, MockChapter>>;
}

export type MockArgs = Record<string, unknown>;
