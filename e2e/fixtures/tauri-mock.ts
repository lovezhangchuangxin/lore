import type { Page } from "@playwright/test";

import type {
  CheckpointRead,
  CheckpointRevision,
  DraftEntry,
  MutationReceipt,
  PendingRename,
  RecoveryLog,
  RenameAbandonCatalog,
  RenameAbandonReceipt,
  RenameAbandonRecord,
  RenameResolution,
  SaveMode,
  SaveReceipt,
  SaveResult,
  SourceVersion,
  VaultMutation,
  WriteOutcome,
} from "../../packages/host/src/index";

/**
 * Mock for Tauri IPC used by browser end-to-end tests. The Rust side is
 * covered by `cargo test`; here we exercise the UI, HostBridge frame decoding,
 * editor-kernel decorations and autosave flow in a real Chromium engine.
 */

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

export interface MockBookSummary {
  readonly name: string;
  readonly relPath: string;
  readonly chapters: ReadonlyArray<MockChapterSummary>;
  readonly volumes: ReadonlyArray<MockBookSummary>;
}

export interface MockVaultTree {
  readonly safPending?: boolean;
  readonly safActions?: Record<string, string[]>;
  readonly books: ReadonlyArray<MockBookSummary>;
  readonly documents?: ReadonlyArray<MockChapterSummary>;
  readonly notices?: ReadonlyArray<{ code: string; relPath: string; message: string }>;
}

export interface InstallTauriMockOptions {
  readonly modWarnings?: string[];
  readonly pendingRename?: PendingRename;
  /** Replace the scanned vault tree, for example with a very large book. */
  readonly vaultTree?: MockVaultTree;
  /**
   * Replace the files `open_file` can read. Custom `vaultTree` paths are not
   * added automatically; include them here if the test opens those chapters.
   */
  readonly chapters?: Readonly<Record<string, MockChapter>>;
}

interface MockScriptArgs {
  modWarnings: string[];
  pendingRename?: PendingRename;
  chapters: Readonly<Record<string, MockChapter>>;
  vaultTree: MockVaultTree;
  firstVersion: SaveResult;
  firstVault: string;
  secondVault: string;
}

export const FIRST_VAULT = "/mock/vault";
export const FIRST_VERSION: SaveResult = {
  mtimeMs: 1000,
  hash: "1".repeat(64),
  fileKey: "f".repeat(64),
};
/** A second vault with the very same book layout, so relative paths collide. */
export const SECOND_VAULT = "/mock/vault-copy";

export const CHAPTER_PATHS = {
  first: "示例书/正文/第1章 初入.md",
  second: "示例书/正文/第2章 夜雨.md",
  third: "示例书/正文/第3章 输入法测试.md",
  dialogue: "示例书/正文/第4章 对话.md",
  fifth: "示例书/正文/第5章 长夜.md",
  sixth: "示例书/正文/第6章 再长.md",
} as const;

export const FIRST_CHAPTER_CONTENT = "# 第1章 初入\n\n**重要** 段落。\n\n正文第一行。";
export const SECOND_CHAPTER_CONTENT = "# 第2章 夜雨\n\n旧编码的章节。";

export const DIALOGUE_CHAPTER: MockChapter = {
  content: "# 第4章 对话\n\n“你来了。”他说，“坐下吧。”\n\n「好。」她答道。\n\n没有引号的一行。",
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
};

export const LONG_CHAPTER: MockChapter = {
  content: `# 第5章 长夜\n\n${Array.from(
    { length: 80 },
    (_, index) =>
      `第${index + 1}段。夜色像一层湿布，慢慢压在窗棂上，屋里只剩下笔尖划过纸面的声音。`,
  ).join("\n\n")}`,
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
};

export const LONGER_CHAPTER: MockChapter = {
  content: `# 第6章 再长\n\n${Array.from(
    { length: 120 },
    (_, index) =>
      `再长第${index + 1}段。窗外的雨没有停，屋里的人也没有再说话，只有灯芯偶尔响一声。`,
  ).join("\n\n")}`,
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
};

interface DefaultChapterSpec {
  readonly path: string;
  readonly title: string;
  readonly fileName: string;
  readonly file: MockChapter;
}

const DEFAULT_CHAPTER_SPECS: ReadonlyArray<DefaultChapterSpec> = [
  {
    path: CHAPTER_PATHS.first,
    title: "第1章 初入",
    fileName: "第1章 初入.md",
    file: {
      content: FIRST_CHAPTER_CONTENT,
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
    },
  },
  {
    path: CHAPTER_PATHS.second,
    title: "第2章 夜雨",
    fileName: "第2章 夜雨.md",
    file: {
      content: SECOND_CHAPTER_CONTENT,
      encoding: "GBK",
      newline: "crlf",
      bom: false,
    },
  },
  {
    path: CHAPTER_PATHS.third,
    title: "第3章 输入法测试",
    fileName: "第3章 输入法测试.md",
    file: {
      content: "# 输入法测试\n\n他推开门，屋里没有人。\n\n## 小节 一\n\n夜雨敲窗。",
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
    },
  },
  {
    path: CHAPTER_PATHS.dialogue,
    title: "第4章 对话",
    fileName: "第4章 对话.md",
    file: DIALOGUE_CHAPTER,
  },
  {
    path: CHAPTER_PATHS.fifth,
    title: "第5章 长夜",
    fileName: "第5章 长夜.md",
    file: LONG_CHAPTER,
  },
  {
    path: CHAPTER_PATHS.sixth,
    title: "第6章 再长",
    fileName: "第6章 再长.md",
    file: LONGER_CHAPTER,
  },
];

const DEFAULT_CHAPTERS = Object.fromEntries(
  DEFAULT_CHAPTER_SPECS.map(({ path, file }) => [path, file]),
) as Record<string, MockChapter>;

export const DEFAULT_BOOK_NAME = "示例书";

export const DEFAULT_VAULT_TREE: MockVaultTree = {
  books: [
    {
      name: DEFAULT_BOOK_NAME,
      relPath: DEFAULT_BOOK_NAME,
      chapters: DEFAULT_CHAPTER_SPECS.map(({ path, title, fileName }) => ({
        title,
        relPath: path,
        fileName,
      })),
      volumes: [],
    },
  ],
};

export async function installTauriMock(
  page: Page,
  options: InstallTauriMockOptions = {},
): Promise<void> {
  // Playwright serializes this callback into the page, so nothing defined in it can move to
  // the module scope.
  // oxlint-disable unicorn/consistent-function-scoping
  await page.addInitScript(
    ({
      chapters,
      vaultTree,
      firstVault,
      firstVersion,
      secondVault,
      modWarnings,
      pendingRename,
    }: MockScriptArgs) => {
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
      const persistRecovery = (logs: Record<string, MockRecoveryLog>): void => {
        try {
          localStorage.setItem(recoveryStorageKey, JSON.stringify(logs));
        } catch {
          // Best effort like the real recovery log write.
        }
      };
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
        watchedVaultPath: null,
        deviceId: "mock-device",
        deviceName: "测试电脑",
      };
      (window as unknown as { __loreMock: MockState }).__loreMock = state;
      const recoveryKey = (vaultPath: string, relPath: string): string =>
        `${vaultPath}\u0000${relPath}`;
      const validEntryKey = (value: unknown): value is string =>
        typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
      const draftKey = (vault: string, path: string) =>
        recoveryKey(vault, path) +
        (vault.startsWith("content://") ? "" : "\u0000" + crypto.randomUUID().replaceAll("-", ""));
      const belongs = (key: string, vault: string, path: string) =>
        key === recoveryKey(vault, path) || key.startsWith(recoveryKey(vault, path) + "\u0000");
      const activeRecord = (key: string, vault: string, path: string) => {
        if (!vault.startsWith("content://")) return belongs(key, vault, path);
        const base = recoveryKey(vault, path);
        return key === base || key === base + "\u0000pending";
      };
      // Simulated writes outlive the WebView. A reload after saving must not
      // silently reset the file version and make a retained draft match again.
      const diskKey = "__loreMockDisk";
      const disk = JSON.parse(localStorage.getItem(diskKey) ?? "{}");
      if ("pendingRename" in disk) state.pendingRename = disk.pendingRename;
      if (Array.isArray(disk.renameAbandons)) state.renameAbandons = disk.renameAbandons;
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
      const vaultIdFor = (vaultPath: string): string => {
        if (vaultPath === firstVault) return "vault-mock-1";
        if (vaultPath === secondVault) return "vault-mock-2";
        let hash = 0;
        for (const ch of vaultPath) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
        return `vault-mock-${hash}`;
      };
      const isChapterPath = (relPath: string): boolean =>
        /^[^/]+\/正文\/(?:[^/]+\/)?[^/]+\.md$/i.test(relPath);

      const callbacks = new Map<number, (payload: unknown) => void>();
      let nextCallback = 1;
      const eventListeners = new Map<number, { event: string; handler: number }>();
      let nextEventId = 1;
      const appListeners = new Map<string, Set<number>>();
      const channelIndices = new Map<number, number>();

      const emitPluginEvent = (event: string, payload: unknown = null): void => {
        for (const [id, listener] of Array.from(eventListeners)) {
          if (listener.event !== event) {
            continue;
          }
          callbacks.get(listener.handler)?.({ event, id, payload });
        }
      };

      const emitBackButton = (): void => {
        for (const channelId of Array.from(appListeners.get("back-button") ?? [])) {
          const index = channelIndices.get(channelId) ?? 0;
          channelIndices.set(channelId, index + 1);
          callbacks.get(channelId)?.({ index, message: { canGoBack: false } });
        }
      };

      const emitter: MockEmitter = {
        providerIdentity,
        windowClose(times = 1) {
          for (let index = 0; index < times; index += 1) {
            emitPluginEvent("tauri://close-requested");
          }
        },
        appQuit(times = 1) {
          for (let index = 0; index < times; index += 1) {
            emitPluginEvent("lore://quit-requested");
          }
        },
        backButton(times = 1) {
          for (let index = 0; index < times; index += 1) {
            emitBackButton();
          }
        },
        externalWrite(input) {
          const { vaultPath, relPath } = input;
          const replaced = state.deleted.includes(relPath);
          if (replaced) {
            const key = recoveryKey(vaultPath, relPath);
            providerIds.delete(key);
            state.deleted = state.deleted.filter((path) => path !== relPath);
          }
          overlayFor(vaultPath)[relPath] = input.content;
          updateNode(relPath, { title: titleFromContent(relPath, input.content) });
          const previous = metaFor(vaultPath, relPath);
          const saf = vaultPath.startsWith("content://");
          const hash =
            saf && input.content === files[relPath]?.content
              ? firstVersion.hash
              : (externalSeq++).toString(16).padStart(64, "e");
          const fileKey = replaced && previous.fileKey ? hash : previous.fileKey;
          metas[vaultPath]![relPath] = {
            mtimeMs: saf ? 0 : previous.mtimeMs + 500,
            hash,
            fileKey,
          };
          if (replaced) updateNode(relPath, { entryKey: fileKey });
          persistDisk();
          if (input.emit !== false) {
            emitPluginEvent("lore://vault-changed", {
              vaultPath: input.vaultPath,
              changes: [{ relPath: input.relPath, kind: "modified" }],
            });
          }
        },
        externalDelete(input) {
          if (!state.deleted.includes(input.relPath)) {
            state.deleted.push(input.relPath);
          }
          const overlay = overlays[input.vaultPath];
          if (overlay) {
            delete overlay[input.relPath];
          }
          persistDisk();
          if (input.emit !== false) {
            emitPluginEvent("lore://vault-changed", {
              vaultPath: input.vaultPath,
              changes: [{ relPath: input.relPath, kind: "deleted" }],
            });
          }
        },
        vaultChanged(event) {
          emitPluginEvent("lore://vault-changed", event);
        },
        seedRecovery(input) {
          const log: MockRecoveryLog = {
            version: input.version ?? (input.vaultPath.startsWith("content://") ? 1 : 4),
            baseline: metaFor(input.vaultPath, input.relPath),
            providerIdentity: providerIdentity(input.vaultPath, input.relPath),
            relPath: input.relPath,
            kind: input.kind ?? (isChapterPath(input.relPath) ? "chapter" : "document"),
            content: input.content,
            savedAtMs: input.savedAtMs ?? Date.now(),
            deviceId: input.deviceId ?? state.deviceId,
            deviceName: input.deviceName ?? state.deviceName,
          };
          const key = draftKey(input.vaultPath, input.relPath);
          if (input.slot === "archive") archive(key, log);
          else state.recovery[input.slot === "pending" ? key + "\u0000pending" : key] = log;
          persistRecovery(state.recovery);
        },
      };

      const removeEventListener = (eventId: number): void => {
        const listener = eventListeners.get(eventId);
        if (!listener) {
          return;
        }
        eventListeners.delete(eventId);
        callbacks.delete(listener.handler);
      };

      const windowMocks = window as unknown as {
        __loreMockEmit: MockEmitter;
        __TAURI_EVENT_PLUGIN_INTERNALS__: {
          unregisterListener(event: string, eventId: number): void;
        };
      };
      windowMocks.__loreMockEmit = emitter;
      windowMocks.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener(_event: string, eventId: number) {
          removeEventListener(eventId);
        },
      };

      const tree: any = disk.tree ?? JSON.parse(JSON.stringify(vaultTree));
      tree.directories ??= [];
      tree.documents ??= [];
      tree.notices ??= [];
      const ensureKeys = (node: any): void => {
        if (validEntryKey(node.entryKey)) return;
        node.entryKey = firstVersion.fileKey;
      };
      const ensureDirectoryKeys = (dirs: any[]): void => {
        for (const dir of dirs) {
          ensureKeys(dir);
          for (const doc of dir.documents ?? []) ensureKeys(doc);
          ensureDirectoryKeys(dir.directories ?? []);
        }
      };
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
          }),
        );
      const treeCopy = (): any => JSON.parse(JSON.stringify(tree));
      const overlayFor = (vaultPath: string): Record<string, string> =>
        (overlays[vaultPath] ??= {});
      const metaFor = (vaultPath: string, relPath: string): SaveResult => {
        const vaultMetas = (metas[vaultPath] ??= {});
        const saf = vaultPath.startsWith("content://");
        return (vaultMetas[relPath] ??= {
          ...firstVersion,
          mtimeMs: saf ? 0 : firstVersion.mtimeMs,
          fileKey: saf ? undefined : firstVersion.fileKey,
        });
      };
      const sameVersion = (a: SaveResult, b: SaveResult): boolean =>
        a.mtimeMs === b.mtimeMs && a.hash === b.hash && a.fileKey === b.fileKey;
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
      const draftsFor = (vault: string) =>
        Object.entries(state.recovery)
          .filter(([key, log]) => belongs(key, vault, log.relPath))
          .map(([key, log]) => {
            const { relPath, savedAtMs, deviceName } = log;
            const id = tokenFor(key, log);
            const unknown = log.version !== 4;
            const entry: DraftEntry = {
              id,
              relPath,
              savedAtMs: unknown ? null : savedAtMs,
              deviceName: unknown ? null : deviceName,
              location: vault + "/.lore/recovery/" + key.split("\u0000").at(-1) + ".json",
              state: unknown
                ? "unknown"
                : !files[relPath] || state.deleted.includes(relPath)
                  ? "orphan"
                  : sameVersion(log.baseline, metaFor(vault, relPath))
                    ? "matching"
                    : "changed",
            };
            return { entry, content: unknown ? null : log.content };
          })
          .toSorted((a, b) => (b.entry.savedAtMs ?? 0) - (a.entry.savedAtMs ?? 0));
      const selectDraft = (vault: string, id: string) => {
        const draft = draftsFor(vault).find(({ entry }) => entry.id === id);
        if (!draft) throw { code: "conflict", message: "恢复记录已变化或不可读，请重新核对。" };
        return draft;
      };
      // Opening a replacement updates the provider view. Only the next
      // successful checkpoint read transfers the private draft authority.
      type OpenSafFile = {
        identity: string;
        kind: string;
        version: SaveResult;
        accepted: string;
        checked?: {
          identity: string;
          kind: string;
          revision: CheckpointRevision;
          baseline: SaveResult;
        };
      };
      const openedSaf = new Map<string, OpenSafFile>();
      const archive = (key: string, log: MockRecoveryLog) => {
        state.recovery[key + "\u0000archive-" + crypto.randomUUID()] = log;
      };
      const checkpoint = (
        cmd: "read_recovery" | "write_recovery" | "clear_recovery",
        args: Record<string, unknown>,
      ): CheckpointRead | CheckpointRevision | boolean => {
        const vault = String(args.vaultPath);
        const relPath = String(args.relPath);
        const key = recoveryKey(vault, relPath);
        const pendingKey = key + "\u0000pending";
        const file = openedSaf.get(key);
        const conflict = {
          code: "conflict",
          message: "恢复记录已变化，已保留原件。请在本机恢复中心核对。",
        };
        if (!file || args.vaultId !== vaultIdFor(vault)) throw conflict;
        const draft = state.recovery[key];
        const pending = state.recovery[pendingKey];
        const current: CheckpointRevision = {
          draft: draft ? tokenFor(key, draft) : null,
          pending: pending ? tokenFor(pendingKey, pending) : null,
        };
        const matches = (log: MockRecoveryLog, baseline: SaveResult, kind = file.kind) =>
          log.version === 1 &&
          log.providerIdentity === args.providerIdentity &&
          log.kind === kind &&
          sameVersion(log.baseline, baseline);
        const baseline = args.baseline as SaveResult;
        if (cmd === "read_recovery") {
          if (file.identity !== args.providerIdentity || !sameVersion(file.version, baseline))
            throw conflict;
          const records = [draft, pending].filter((log): log is MockRecoveryLog => !!log);
          const log = records.find((item) => matches(item, baseline));
          file.accepted = baseline.hash;
          file.checked = {
            identity: file.identity,
            kind: file.kind,
            revision: { ...current },
            baseline,
          };
          return {
            info: log
              ? { log, fromOtherDevice: log.deviceId !== state.deviceId, stale: false }
              : null,
            warning: records.some((item) => !matches(item, baseline))
              ? "存在与当前正文不匹配的草稿，已保留原件。请在本机恢复中心核对并另存。"
              : null,
            revision: current,
          };
        }
        const expected = args.revision as CheckpointRevision;
        const checked = file.checked;
        if (
          !checked ||
          checked.identity !== args.providerIdentity ||
          checked.revision.draft !== expected?.draft ||
          checked.revision.pending !== expected.pending
        )
          throw conflict;
        const sameObject = file.identity === checked.identity && file.kind === checked.kind;
        if (cmd === "write_recovery") {
          if (
            expected.draft !== current.draft ||
            typeof args.preservePrevious !== "boolean" ||
            (!sameVersion(checked.baseline, baseline) &&
              (!sameObject || !sameVersion(file.version, baseline)))
          )
            throw conflict;
          if (draft && (args.preservePrevious || !matches(draft, baseline, checked.kind)))
            archive(key, draft);
          const log: MockRecoveryLog = {
            version: 1,
            relPath,
            baseline,
            providerIdentity: checked.identity,
            kind: checked.kind,
            content: String(args.content),
            savedAtMs: Date.now(),
            deviceId: state.deviceId,
            deviceName: state.deviceName,
          };
          state.recovery[key] = log;
          persistRecovery(state.recovery);
          const revision = { draft: tokenFor(key, log), pending: expected.pending };
          if (sameObject && sameVersion(file.version, baseline)) file.accepted = baseline.hash;
          file.checked = { ...checked, revision: { ...revision }, baseline };
          return revision;
        }
        if (
          !sameObject ||
          (draft && (expected.draft !== current.draft || !matches(draft, checked.baseline))) ||
          (pending && (expected.pending !== current.pending || !matches(pending, checked.baseline)))
        )
          throw conflict;
        if (pending) archive(key, pending);
        delete state.recovery[key];
        delete state.recovery[pendingKey];
        persistRecovery(state.recovery);
        file.accepted = file.version.hash;
        file.checked = {
          ...checked,
          revision: { draft: null, pending: null },
          baseline: file.version,
        };
        return !!draft || !!pending;
      };
      const contentAt = (vaultPath: string, relPath: string, fallback: string): string => {
        const overlay = overlays[vaultPath];
        if (overlay && relPath in overlay) return overlay[relPath] as string;
        return fallback;
      };

      const walkDirs = (dirs: any[]): any[] =>
        dirs.flatMap((dir) => [dir, ...walkDirs(dir.directories ?? [])]);
      const allDirs = (root: any): any[] => [
        ...walkDirs(root.directories ?? []),
        ...(root.books ?? []).flatMap((book: any) => walkDirs(book.directories ?? [])),
      ];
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
      const collectObjects = (value: any, visit: (item: any) => void): void => {
        if (Array.isArray(value)) {
          for (const item of value) collectObjects(item, visit);
        } else if (value && typeof value === "object") {
          if (typeof value.relPath === "string") visit(value);
          for (const key of Object.keys(value)) {
            if (key !== "relPath") collectObjects(value[key], visit);
          }
        }
      };
      const replacePrefix = (vault: string, oldPath: string, newPath: string): void => {
        if (oldPath === newPath) return;
        const affected = (path: string, from: string) =>
          path === from || path.startsWith(`${from}/`);
        const map = (path: string) => newPath + path.slice(oldPath.length);
        const logs = Object.entries(state.recovery).filter(
          ([key, log]) => activeRecord(key, vault, log.relPath) && affected(log.relPath, oldPath),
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
          if (affected(item.relPath, oldPath)) item.relPath = map(item.relPath);
        });
        const move = <T>(entries: Record<string, T>) => {
          for (const [path, value] of Object.entries(entries)) {
            if (!affected(path, oldPath)) continue;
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
      const safeStem = (value: string): string =>
        value
          .trim()
          .replace(/[\\/:*?"<>|]/g, "_")
          .replace(/\.+$/g, "") || "未命名";
      const titleFromContent = (relPath: string, content: string): string => {
        const first = (content.split("\n", 1)[0] ?? "").replace(/\r$/u, "");
        if (first.startsWith("# ")) {
          const title = first.slice(2).trim();
          if (title) return title;
        }
        const name = relPath.slice(relPath.lastIndexOf("/") + 1);
        return name.toLowerCase().endsWith(".md") ? name.slice(0, -3) : name;
      };
      const updateNode = (relPath: string, patch: { title?: string; entryKey?: string }): void => {
        collectObjects(tree, (item) => {
          if (item.relPath !== relPath) return;
          if (patch.entryKey && validEntryKey(patch.entryKey)) item.entryKey = patch.entryKey;
          if (patch.title !== undefined && item.title !== undefined) item.title = patch.title;
        });
      };
      const chapterNode = (parentRel: string, title: string): any => {
        const fileName = `${safeStem(title)}.md`;
        const relPath = `${parentRel}/${fileName}`;
        files[relPath] = { content: `# ${title}\n`, encoding: "UTF-8", newline: "lf", bom: false };
        return { entryKey: firstVersion.fileKey, title, relPath, fileName };
      };

      const encoder = new TextEncoder();
      const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
        Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
      const frame = async (
        meta: Record<string, unknown>,
        content: string,
      ): Promise<ArrayBuffer> => {
        const body = encoder.encode(content);
        const header = encoder.encode(
          JSON.stringify({ ...meta, bodyBytes: body.length, bodyHash: await digest(body) }),
        );
        const out = new Uint8Array(4 + header.length + body.length);
        new DataView(out.buffer).setUint32(0, header.length, true);
        out.set(header, 4);
        out.set(body, 4 + header.length);
        return out.buffer;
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
      const save = (saved: MockState["saved"][number], hash: string): SaveReceipt => {
        state.saved.push(saved);
        const { vaultPath, vaultId, relPath, mode, content, expectedIdentity } = saved;
        if (vaultId !== vaultIdFor(vaultPath)) throw new Error("wrong vault id");
        const meta = metaFor(vaultPath, relPath);
        const checked = "checked" in mode;
        const baseline = checked ? mode.checked : mode.overwrite;
        const key = recoveryKey(vaultPath, relPath);
        const file = openedSaf.get(key);
        const pendingKey = key + "\u0000pending";
        const previous = file && state.recovery[pendingKey];
        if (
          expectedIdentity !== providerIdentity(vaultPath, relPath) ||
          expectedIdentity !== file?.identity ||
          baseline.fileKey !== meta.fileKey
        )
          throw {
            code: "conflict",
            message: checked
              ? "文件身份已变化"
              : "原位置已是另一文件，不能覆盖。请另存或重新打开核对。",
          };
        if (file) {
          const issued =
            file.checked?.identity === file.identity && file.checked.kind === file.kind
              ? file.checked
              : undefined;
          if (
            (file.version.hash !== baseline.hash && (!issued || file.accepted !== baseline.hash)) ||
            (checked && previous && issued?.revision.pending !== tokenFor(pendingKey, previous))
          )
            throw {
              code: "conflict",
              message: "恢复记录已变化，已保留原件。请在本机恢复中心核对。",
            };
        }
        if (
          state.conflictNext ||
          (checked && (state.deleted.includes(relPath) || !sameVersion(baseline, meta)))
        ) {
          state.conflictNext = false;
          throw { code: "conflict", message: "file changed on disk" };
        }
        overlayFor(vaultPath)[relPath] = content;
        state.deleted = state.deleted.filter((path) => path !== relPath);
        const version = replaceVersion(vaultPath, relPath, hash);
        updateNode(relPath, {
          entryKey: vaultPath.startsWith("content://") ? undefined : version.fileKey,
          title: titleFromContent(relPath, content),
        });
        if (file) {
          file.version = version;
          file.accepted = version.hash;
          if (previous) {
            archive(key, previous);
            delete state.recovery[pendingKey];
            persistRecovery(state.recovery);
          }
        }
        return { version, warning: null };
      };
      const walkAllDirs = (dirs: any[]): any[] =>
        dirs.flatMap((dir) => [dir, ...walkAllDirs(dir.directories ?? [])]);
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
            for (const chapter of volume.chapters ?? [])
              pairs.set(chapter.relPath, chapter.entryKey);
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
            const dir = walkAllDirs(book.directories ?? []).find(
              (item) => item.relPath === relPath,
            );
            if (dir) return dir;
          }
          if (kind === "document") {
            const direct = (book.documents ?? []).find((item: any) => item.relPath === relPath);
            if (direct) return direct;
            for (const dir of walkAllDirs(book.directories ?? [])) {
              const doc = (dir.documents ?? []).find((item: any) => item.relPath === relPath);
              if (doc) return doc;
            }
          }
        }
        if (kind === "directory")
          return walkAllDirs(tree.directories ?? []).find((item) => item.relPath === relPath);
        if (kind === "document") {
          const direct = (tree.documents ?? []).find((item: any) => item.relPath === relPath);
          if (direct) return direct;
          for (const dir of walkAllDirs(tree.directories ?? [])) {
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
      const mutate = (
        vault: string,
        change: VaultMutation,
        openPaths: string[],
      ): MutationReceipt => {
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
        const receipt = (
          relPath: string,
          effect: MutationReceipt["effect"] = { kind: "created" },
        ): MutationReceipt => ({ relPath, effect, warning: null });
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
          if (reserved(relPath))
            throw { code: "already-exists", message: "目标已有恢复日志或已打开" };
          if (files[relPath] || findDir(relPath))
            throw { code: "already-exists", message: "already exists" };
        };
        switch (change.kind) {
          case "createBook":
          case "importBook": {
            const { name } = change;
            vacancy(name);
            const book: any = {
              entryKey: firstVersion.fileKey,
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
              entryKey: firstVersion.fileKey,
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
              book.volumes.push({ entryKey: firstVersion.fileKey, name, relPath, chapters: [] });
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
              entryKey: firstVersion.fileKey,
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
              entryKey: firstVersion.fileKey,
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
            addDocument(parent, { entryKey: firstVersion.fileKey, title, relPath, fileName });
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

      const internals = {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: (callback: (payload: unknown) => void, once = false) => {
          const id = nextCallback;
          nextCallback += 1;
          callbacks.set(id, (payload) => {
            if (once) {
              callbacks.delete(id);
            }
            callback(payload);
          });
          return id;
        },
        unregisterCallback: (id: number) => {
          callbacks.delete(id);
        },
        convertFileSrc: (path: string) => path,
        invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
          state.calls.push(cmd);
          const forced = state.failNext[cmd];
          if (forced) {
            delete state.failNext[cmd];
            if (
              cmd === "save_file" ||
              cmd === "mutate_vault" ||
              cmd === "reconcile_rename" ||
              cmd === "abandon_rename"
            )
              return { status: "rejected", ...forced };
            throw forced;
          }
          if (
            (cmd === "read_recovery" || cmd === "write_recovery" || cmd === "clear_recovery") &&
            String(args.vaultPath).startsWith("content://")
          )
            return checkpoint(cmd, args);
          switch (cmd) {
            case "pick_mobile_vault":
            case "plugin:dialog|open":
              if (state.dialogPaths.length > 0) {
                return state.dialogPaths.shift() ?? null;
              }
              return state.nextVaultPath ?? firstVault;
            case "plugin:window|show":
            case "plugin:window|set_focus":
              return undefined;
            case "plugin:window|destroy":
              state.windowDestroyed += 1;
              return undefined;
            case "plugin:event|listen": {
              const eventId = nextEventId;
              nextEventId += 1;
              eventListeners.set(eventId, {
                event: String(args.event),
                handler: Number(args.handler),
              });
              return eventId;
            }
            case "plugin:event|unlisten":
              removeEventListener(Number(args.eventId));
              return undefined;
            case "plugin:app|register_listener": {
              const event = String(args.event);
              const handler = args.handler as { id?: unknown } | undefined;
              const channelId = Number(handler?.id);
              if (Number.isFinite(channelId)) {
                const ids = appListeners.get(event) ?? new Set<number>();
                ids.add(channelId);
                appListeners.set(event, ids);
              }
              return undefined;
            }
            case "plugin:app|remove_listener": {
              const event = String(args.event);
              const channelId = Number(args.channelId);
              appListeners.get(event)?.delete(channelId);
              channelIndices.delete(channelId);
              callbacks.delete(channelId);
              return undefined;
            }
            case "plugin:app|exit":
              state.appExited += 1;
              return undefined;
            case "scan_vault":
              return treeCopy();
            case "register_vault": {
              const vaultPath = String(args.vaultPath);
              return {
                vaultId: vaultIdFor(vaultPath),
                deviceId: state.deviceId,
                deviceName: state.deviceName,
              };
            }
            case "list_local_recovery": {
              const offset = Number(args.offset);
              const query = String(args.query).toLowerCase();
              const matches = Object.entries(state.recovery).filter(([id, log]) =>
                [id, log.relPath, log.deviceName].some((value) =>
                  value.toLowerCase().includes(query),
                ),
              );
              return {
                totalEntries: matches.length,
                operations: [],
                importedBytes: 0,
                damagedBytes: 0,
                entries: matches.slice(offset, offset + 30).map(([id, log]) => ({
                  id,
                  tree: id.split("\u0000")[0],
                  relPath: log.relPath,
                  savedAtMs: log.savedAtMs,
                  source: "draft",
                  versions: ["draft"],
                  integrity: "structure",
                  deviceName: log.deviceName,
                  byteCount: new TextEncoder().encode(log.content).length,
                })),
                unreadable: 0,
                totalBytes: Object.values(state.recovery).reduce(
                  (size, log) => size + new TextEncoder().encode(log.content).length,
                  0,
                ),
                archiveBytes: 0,
              };
            }
            case "inspect_local_recovery": {
              const log = state.recovery[String(args.id)];
              if (!log || args.version !== "draft") throw { code: "stale", message: "记录已变化" };
              return {
                version: "draft",
                truncated: false,
                content: log.content,
                byteCount: new TextEncoder().encode(log.content).length,
                encoding: "UTF-8",
                newline: "LF",
                bom: false,
                lossy: false,
              };
            }
            case "export_local_recovery":
              if (!state.recovery[String(args.id)] || args.version !== "draft") {
                throw { code: "stale", message: "记录已变化" };
              }
              return "草稿副本.md";
            case "pending_rename":
              return state.pendingRename && { ...state.pendingRename };
            case "reconcile_rename":
              return publish<RenameResolution>(() => {
                const plan = state.pendingRename;
                if (!plan?.from || !plan.to || !plan.token || plan.token !== args.token)
                  throw { code: "conflict", message: "核对凭据已过期，请重新检查改名状态。" };
                if (
                  args.vaultId !== vaultIdFor(String(args.vaultPath)) ||
                  !Array.isArray(args.openPaths)
                )
                  throw new Error("missing recovery context");
                // The fixture models an intact source before publication.
                if (!files[plan.from] || files[plan.to])
                  throw { code: "conflict", message: "原位置已变化" };
                state.pendingRename = null;
                return { relPath: plan.from, warning: null };
              });
            case "abandon_rename": {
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
            }
            case "list_rename_abandons": {
              if (args.vaultId !== vaultIdFor(String(args.vaultPath)))
                throw { code: "conflict", message: "书库不匹配，请重新核对。" };
              return {
                entries: state.renameAbandons,
                warnings: [],
              } satisfies RenameAbandonCatalog;
            }
            case "list_drafts":
              return {
                entries: draftsFor(String(args.vaultPath)).map(({ entry }) => entry),
                warnings: [],
              };
            case "inspect_draft": {
              const { entry, content } = selectDraft(String(args.vaultPath), String(args.id));
              if (content === null) return { entry, content, truncated: false };
              const text = Array.from(content);
              return {
                entry,
                content: text.slice(0, 8192).join(""),
                truncated: text.length > 8192,
              };
            }
            case "read_recovery": {
              const vaultPath = String(args.vaultPath);
              const relPath = String(args.relPath);
              const diskMtime = metaFor(vaultPath, relPath).mtimeMs;
              const records = Object.entries(state.recovery)
                .filter(([key, log]) => belongs(key, vaultPath, relPath) && log.version === 4)
                .map(([key, log]) => ({
                  token: JSON.stringify([key, log]),
                  baseline: log.baseline,
                  verified: args.vaultId === vaultIdFor(vaultPath),
                  info: {
                    log,
                    fromOtherDevice: log.deviceId !== state.deviceId,
                    stale: log.savedAtMs <= diskMtime,
                  },
                }))
                .toSorted((a, b) => b.info.log.savedAtMs - a.info.log.savedAtMs);
              const unknown = Object.entries(state.recovery).some(
                ([key, log]) => belongs(key, vaultPath, relPath) && log.version !== 4,
              );
              return {
                records,
                warnings: unknown ? ["恢复日志无法识别，原件已保留，请前往书库恢复核对。"] : [],
              };
            }
            case "write_recovery": {
              const vaultPath = String(args.vaultPath);
              const relPath = String(args.relPath);
              const baseline = args.baseline as SaveResult;
              if (args.vaultId !== vaultIdFor(vaultPath) || !baseline?.hash)
                throw new Error("missing draft identity");
              const log: MockRecoveryLog = {
                baseline,
                version: 4,
                relPath,
                kind: isChapterPath(relPath) ? "chapter" : "document",
                content: String(args.content),
                savedAtMs: Date.now(),
                deviceId: state.deviceId,
                deviceName: state.deviceName,
              };
              const key = draftKey(vaultPath, relPath);
              state.recovery[key] = log;
              persistRecovery(state.recovery);
              return JSON.stringify([key, log]);
            }
            case "clear_recovery": {
              const vault = String(args.vaultPath);
              const path = String(args.relPath);
              const key = JSON.parse(String(args.token))[0];
              if (
                !belongs(key, vault, path) ||
                (key in state.recovery && JSON.stringify([key, state.recovery[key]]) !== args.token)
              ) {
                throw { code: "conflict", message: "恢复日志已被替换" };
              }
              const existed = key in state.recovery;
              delete state.recovery[key];
              persistRecovery(state.recovery);
              return existed;
            }
            case "start_watching":
              state.watchedVaultPath = String(args.vaultPath);
              return undefined;
            case "stop_watching":
              state.watchedVaultPath = null;
              return undefined;
            case "open_file": {
              const relPath = String(args.relPath);
              const vaultKey = String(args.vaultPath);
              const chapter = files[relPath];
              if (!chapter || state.deleted.includes(relPath)) {
                throw { code: "not-found", message: "chapter not found" };
              }
              // A delayed answer describes the file as it was when the request
              // came in, like a slow read that returns after a later write.
              const isChapter =
                /^[^/]+\/正文\/(?:[^/]+\/)?[^/]+\.md$/i.test(relPath) &&
                tree.books.some((book: any) => relPath.startsWith(`${book.relPath}/`));
              const meta = metaFor(vaultKey, relPath);
              const identity = providerIdentity(vaultKey, relPath);
              if (identity) {
                const key = recoveryKey(vaultKey, relPath);
                const opened = openedSaf.get(key);
                const kind = isChapter ? "chapter" : "document";
                const accepted =
                  opened?.identity === identity && opened.kind === kind
                    ? opened.accepted
                    : meta.hash;
                openedSaf.set(key, { ...opened, kind, identity, version: meta, accepted });
              }
              const overlay = overlays[vaultKey];
              const base =
                vaultKey === secondVault && !(overlay && relPath in overlay)
                  ? chapter.content.replace("正文第一行。", "另一个书库的同一章。")
                  : chapter.content;
              const content = contentAt(vaultKey, relPath, base);
              const delays = JSON.parse(
                localStorage.getItem("__loreMockOpenDelays") ?? "{}",
              ) as Record<string, number>;
              const delay = delays[relPath] ?? 0;
              if (delay > 0) {
                await new Promise((resolve) => setTimeout(resolve, delay));
              }
              state.opened += 1;
              return frame(
                {
                  requestId: args.requestId,
                  relPath,
                  kind: isChapter ? "chapter" : "document",
                  encoding: chapter.encoding,
                  newline: chapter.newline,
                  bom: chapter.bom,
                  lossy: false,
                  ...meta,
                  providerIdentity: identity,
                },
                content,
              );
            }
            case "save_file": {
              const hash = await digest(
                encoder.encode(String(args.content).replace(/\r\n?/gu, "\n")),
              );
              return publish<SaveReceipt>(() =>
                save(args as unknown as MockState["saved"][number], hash),
              );
            }
            case "source_token": {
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
                selection.kind === "book" ||
                selection.kind === "volume" ||
                selection.kind === "directory"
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
                JSON.stringify(
                  [...actualFiles].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
                ) !== JSON.stringify(expectedFiles)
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
            case "mutate_vault": {
              const change = args.change as VaultMutation;
              state.mutations.push(change);
              const vaultPath = String(args.vaultPath);
              if (args.vaultId !== vaultIdFor(vaultPath) || !Array.isArray(args.openPaths))
                throw new Error("missing mutation context");
              const openPaths = args.openPaths;
              return publish<MutationReceipt>(() => mutate(vaultPath, change, openPaths));
            }
            case "list_mods": {
              const response = await fetch("/mods/index.json");
              if (!response.ok) {
                throw { code: "io", message: "mods index not found" };
              }
              return { entries: await response.json(), warnings: modWarnings };
            }
            case "read_mod_file": {
              if (typeof args.official !== "boolean") throw new Error("missing Mod source");
              const modId = String(args.modId);
              const version = String(args.version);
              const relativePath = String(args.relativePath);
              const response = await fetch(`/mods/${modId}/${version}/${relativePath}`);
              const contentType = response.headers.get("content-type") ?? "";
              if (!response.ok || !contentType.includes("javascript")) {
                throw { code: "io", message: `mod file not found: ${relativePath}` };
              }
              return await response.text();
            }
            default:
              throw new Error(`unhandled mock command: ${cmd}`);
          }
        },
      };
      const { invoke } = internals;
      const transport = {
        ...internals,
        invoke: async (cmd: string, { request, ...args }: Record<string, unknown> = {}) => {
          if (!request) return invoke(cmd, args);
          const { id, contentHash } = request as { id: string; contentHash: string | null };
          const change = args.change as { content?: unknown } | undefined;
          const submitted =
            typeof args.content === "string"
              ? args.content
              : typeof change?.content === "string"
                ? change.content
                : null;
          if (submitted !== null && contentHash !== (await digest(encoder.encode(submitted))))
            throw new Error("body mismatch");
          return { requestId: id, relPath: args.relPath ?? null, result: await invoke(cmd, args) };
        },
      };
      (window as unknown as { __TAURI_INTERNALS__: typeof transport }).__TAURI_INTERNALS__ =
        transport;
    },
    {
      modWarnings: options.modWarnings ?? [],
      pendingRename: options.pendingRename,
      chapters: options.chapters ?? DEFAULT_CHAPTERS,
      vaultTree: options.vaultTree ?? DEFAULT_VAULT_TREE,
      firstVault: FIRST_VAULT,
      firstVersion: FIRST_VERSION,
      secondVault: SECOND_VAULT,
    } satisfies MockScriptArgs,
  );
  // oxlint-enable unicorn/consistent-function-scoping
}

/** Hold one host response after the operation completed, optionally simulating
 * a transport disconnect after the host has published a committed write. */
export async function interceptNextReply(
  page: Page,
  command: string,
  options: { hold?: boolean; drop?: boolean },
) {
  await page.evaluate(
    ({ name, hold, drop }) => {
      const host = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke(cmd: string, args: Record<string, unknown>): Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      const released = hold
        ? new Promise<void>((resolve) =>
            window.addEventListener("release-response", () => resolve(), { once: true }),
          )
        : undefined;
      host.invoke = async (cmd, args) => {
        if (cmd !== name) return invoke(cmd, args);
        host.invoke = invoke;
        try {
          const result = await invoke(cmd, args);
          if (
            drop &&
            (result as { result?: WriteOutcome<unknown> })?.result?.status === "committed"
          )
            throw new Error("回执传输中断");
          return result;
        } finally {
          if (released) await released;
        }
      };
    },
    { name: command, ...options },
  );
  return () =>
    page.evaluate(() => {
      window.dispatchEvent(new Event("release-response"));
    });
}
