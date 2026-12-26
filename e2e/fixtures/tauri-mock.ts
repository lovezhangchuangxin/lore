import type { Page } from "@playwright/test";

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

export interface MockRecoveryLog {
  version: number;
  relPath: string;
  kind: string;
  content: string;
  savedAtMs: number;
  deviceId: string;
  deviceName: string;
}

export interface MockRecoverySeed {
  vaultPath: string;
  relPath: string;
  content: string;
  savedAtMs?: number;
  deviceId?: string;
  deviceName?: string;
  kind?: string;
}

export interface MockState {
  saved: Array<{
    vaultPath: string;
    relPath: string;
    content: string;
    mode?: "overwrite" | { checked: { mtimeMs: number; hash: string } };
    overwrite?: boolean;
    expectedHash?: string | null;
    expectedIdentity?: string;
  }>;
  /** When set, the next save is refused the way Rust refuses a stale mtime. */
  conflictNext: boolean;
  /** Path returned by the next folder picker call; `null` keeps the first vault. */
  nextVaultPath: string | null;
  /** Chapter paths `open_chapter` reports as missing, as if deleted outside the app. */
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
}

export interface InstallTauriMockOptions {
  readonly modWarnings?: string[];
  /** Replace the scanned vault tree, for example with a very large book. */
  readonly vaultTree?: MockVaultTree;
  /**
   * Replace the files `open_chapter` can read. Custom `vaultTree` paths are not
   * added automatically; include them here if the test opens those chapters.
   */
  readonly chapters?: Readonly<Record<string, MockChapter>>;
}

interface MockScriptArgs {
  modWarnings: string[];
  chapters: Readonly<Record<string, MockChapter>>;
  vaultTree: MockVaultTree;
  firstVault: string;
  secondVault: string;
}

export const FIRST_VAULT = "/mock/vault";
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
    ({ chapters, vaultTree, firstVault, secondVault, modWarnings }: MockScriptArgs) => {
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
      const draftKey = (vault: string, path: string) =>
        recoveryKey(vault, path) +
        (vault.startsWith("content://") ? "" : "\u0000" + crypto.randomUUID());
      const belongs = (key: string, vault: string, path: string) =>
        key === recoveryKey(vault, path) || key.startsWith(recoveryKey(vault, path) + "\u0000");
      const providerVersions = new Map<string, number>();
      const providerIdentity = (vaultPath: string, relPath: string) => {
        if (!vaultPath.startsWith("content://")) return undefined;
        const key = recoveryKey(vaultPath, relPath);
        return relPath + "#" + (providerVersions.get(key) ?? 1);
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
          if (input.vaultPath.startsWith("content://") && state.deleted.includes(input.relPath)) {
            const key = recoveryKey(input.vaultPath, input.relPath);
            providerVersions.set(key, (providerVersions.get(key) ?? 1) + 1);
            state.deleted = state.deleted.filter((path) => path !== input.relPath);
          }
          overlayFor(input.vaultPath)[input.relPath] = input.content;
          const vaultMetas = (metas[input.vaultPath] ??= {});
          const previous = vaultMetas[input.relPath]?.mtimeMs ?? 1000;
          vaultMetas[input.relPath] = {
            mtimeMs: previous + 500,
            hash: `hash-ext-${externalSeq}`,
          };
          externalSeq += 1;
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
            version: 1,
            relPath: input.relPath,
            kind: input.kind ?? (isChapterPath(input.relPath) ? "chapter" : "document"),
            content: input.content,
            savedAtMs: input.savedAtMs ?? Date.now(),
            deviceId: input.deviceId ?? state.deviceId,
            deviceName: input.deviceName ?? state.deviceName,
          };
          state.recovery[draftKey(input.vaultPath, input.relPath)] = log;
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

      const tree: any = JSON.parse(JSON.stringify(vaultTree));
      tree.directories ??= [];
      tree.documents ??= [];
      tree.notices ??= [];
      for (const book of tree.books) {
        book.directories ??= [];
        book.documents ??= [];
        book.volumes ??= [];
        for (const volume of book.volumes) {
          volume.chapters ??= [];
        }
      }
      const files: Record<string, MockChapter> = chapters as Record<string, MockChapter>;
      const overlays: Record<string, Record<string, string>> = {};
      const metas: Record<string, Record<string, { mtimeMs: number; hash: string }>> = {};
      let externalSeq = 1;
      const treeCopy = (): any => JSON.parse(JSON.stringify(tree));
      const overlayFor = (vaultPath: string): Record<string, string> =>
        (overlays[vaultPath] ??= {});
      const metaFor = (vaultPath: string, relPath: string): { mtimeMs: number; hash: string } => {
        const vaultMetas = (metas[vaultPath] ??= {});
        return (vaultMetas[relPath] ??= { mtimeMs: 1000, hash: "hash-1" });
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
        const logs = Object.entries(state.recovery).filter(([key, log]) =>
          belongs(key, vault, log.relPath),
        );
        if (logs.some(([, log]) => affected(log.relPath, newPath))) {
          throw { code: "already-exists", message: "目标已有恢复日志" };
        }
        for (const [key, log] of logs) {
          if (!affected(log.relPath, oldPath)) continue;
          const relPath = map(log.relPath);
          state.recovery[draftKey(vault, relPath)] = { ...log, relPath };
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
      const chapterNode = (parentRel: string, title: string): any => {
        const fileName = `${safeStem(title)}.md`;
        const relPath = `${parentRel}/${fileName}`;
        files[relPath] = { content: `# ${title}\n`, encoding: "UTF-8", newline: "lf", bom: false };
        return { title, relPath, fileName };
      };

      const encoder = new TextEncoder();
      const frame = (meta: Record<string, unknown>, content: string): ArrayBuffer => {
        const header = encoder.encode(JSON.stringify(meta));
        const body = encoder.encode(content);
        const out = new Uint8Array(4 + header.length + body.length);
        new DataView(out.buffer).setUint32(0, header.length, true);
        out.set(header, 4);
        out.set(body, 4 + header.length);
        return out.buffer;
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
            throw forced;
          }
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
            case "read_recovery": {
              const vaultPath = String(args.vaultPath);
              const relPath = String(args.relPath);
              const diskMtime = metas[vaultPath]?.[relPath]?.mtimeMs ?? 1000;
              const records = Object.entries(state.recovery)
                .filter(([key]) => belongs(key, vaultPath, relPath))
                .map(([key, log]) => ({
                  token: JSON.stringify([key, log]),
                  info: {
                    log,
                    fromOtherDevice: log.deviceId !== state.deviceId,
                    stale: log.savedAtMs <= diskMtime,
                  },
                }))
                .toSorted((a, b) => b.info.log.savedAtMs - a.info.log.savedAtMs);
              return vaultPath.startsWith("content://")
                ? (records[0]?.info ?? null)
                : { records, warnings: [] };
            }
            case "write_recovery": {
              const vaultPath = String(args.vaultPath);
              const relPath = String(args.relPath);
              const log: MockRecoveryLog = {
                version: 1,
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
              return vaultPath.startsWith("content://") ? undefined : JSON.stringify([key, log]);
            }
            case "clear_recovery": {
              const vault = String(args.vaultPath);
              const path = String(args.relPath);
              const key = vault.startsWith("content://")
                ? recoveryKey(vault, path)
                : JSON.parse(String(args.token))[0];
              if (
                !belongs(key, vault, path) ||
                (key in state.recovery &&
                  !vault.startsWith("content://") &&
                  JSON.stringify([key, state.recovery[key]]) !== args.token)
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
                  relPath,
                  kind: isChapter ? "chapter" : "document",
                  encoding: chapter.encoding,
                  newline: chapter.newline,
                  bom: chapter.bom,
                  lossy: false,
                  mtimeMs: meta.mtimeMs,
                  hash: meta.hash,
                  providerIdentity: identity,
                },
                content,
              );
            }
            case "save_file": {
              const saved = args as unknown as MockState["saved"][number];
              state.saved.push(saved);
              if (state.conflictNext) {
                state.conflictNext = false;
                throw { code: "conflict", message: "file changed on disk" };
              }
              const vaultPath = String(args.vaultPath);
              const relPath = String(args.relPath);
              const expectedHash = args.expectedHash as string | null | undefined;
              if (args.expectedIdentity !== providerIdentity(vaultPath, relPath)) {
                throw { code: "conflict", message: "文件身份已变化" };
              }
              if (vaultPath.startsWith("content://")) {
                const baseline = args.overwrite === true ? null : metaFor(vaultPath, relPath).hash;
                if (typeof args.overwrite !== "boolean" || expectedHash !== baseline) {
                  throw { code: "conflict", message: "file changed on disk" };
                }
              } else if (saved.mode !== "overwrite") {
                const meta = metaFor(vaultPath, relPath);
                const baseline = saved.mode?.checked;
                if (baseline?.mtimeMs !== meta.mtimeMs || baseline.hash !== meta.hash) {
                  throw { code: "conflict", message: "file changed on disk" };
                }
              }
              overlayFor(vaultPath)[relPath] = String(args.content);
              state.deleted = state.deleted.filter((path) => path !== relPath);
              const mtimeMs = 1000 + state.saved.length;
              const hash = `hash-${state.saved.length + 1}`;
              (metas[vaultPath] ??= {})[relPath] = { mtimeMs, hash };
              return { mtimeMs, hash };
            }
            case "create_book": {
              const name = String(args.name);
              if (tree.books.some((book: any) => book.name === name || book.relPath === name)) {
                throw { code: "already-exists", message: "already exists" };
              }
              tree.books.push({
                name,
                relPath: name,
                chapters: [],
                volumes: [],
                directories: [],
                documents: [],
              });
              return { tree: treeCopy(), relPath: name };
            }
            case "create_volume": {
              const book = tree.books.find(
                (item: any) => item.relPath === String(args.bookRelPath),
              );
              if (!book) throw { code: "not-found", message: "book not found" };
              const name = String(args.name);
              if (book.volumes.some((item: any) => item.name === name)) {
                throw { code: "already-exists", message: "already exists" };
              }
              const relPath = `${book.relPath}/正文/${name}`;
              book.volumes.push({ name, relPath, chapters: [] });
              return { tree: treeCopy(), relPath };
            }
            case "create_chapter": {
              const book = tree.books.find(
                (item: any) => item.relPath === String(args.bookRelPath),
              );
              if (!book) throw { code: "not-found", message: "book not found" };
              const title = String(args.title);
              if (args.volume) {
                const volume = book.volumes.find((item: any) => item.name === String(args.volume));
                if (!volume) throw { code: "not-found", message: "volume not found" };
                const fileName = `${safeStem(title)}.md`;
                if (volume.chapters.some((item: any) => item.fileName === fileName)) {
                  throw { code: "already-exists", message: "already exists" };
                }
                const node = chapterNode(volume.relPath, title);
                volume.chapters.push(node);
                return { tree: treeCopy(), relPath: node.relPath };
              }
              const fileName = `${safeStem(title)}.md`;
              if (book.chapters.some((item: any) => item.fileName === fileName)) {
                throw { code: "already-exists", message: "already exists" };
              }
              const node = chapterNode(`${book.relPath}/正文`, title);
              book.chapters.push(node);
              return { tree: treeCopy(), relPath: node.relPath };
            }
            case "create_directory": {
              const name = String(args.name);
              const parentRel = args.parentRelPath === null ? null : String(args.parentRelPath);
              const parent = findDir(parentRel);
              if (!parent) throw { code: "not-found", message: "parent not found" };
              const relPath = parentRel === null ? name : `${parentRel}/${name}`;
              if (parent.directories.some((item: any) => item.name === name)) {
                throw { code: "already-exists", message: "already exists" };
              }
              parent.directories.push({ name, relPath, directories: [], documents: [] });
              return { tree: treeCopy(), relPath };
            }
            case "create_document": {
              const title = String(args.title);
              const parentRel = args.parentRelPath === null ? null : String(args.parentRelPath);
              if (!findDir(parentRel)) throw { code: "not-found", message: "parent not found" };
              const fileName = `${safeStem(title)}.md`;
              const relPath = parentRel === null ? fileName : `${parentRel}/${fileName}`;
              if (files[relPath]) throw { code: "already-exists", message: "already exists" };
              files[relPath] = { content: "", encoding: "UTF-8", newline: "lf", bom: false };
              addDocument(parentRel, { title, relPath, fileName });
              return { tree: treeCopy(), relPath };
            }
            case "rename_entry": {
              const oldPath = String(args.relPath);
              const parent = oldPath.includes("/")
                ? oldPath.slice(0, oldPath.lastIndexOf("/"))
                : null;
              const newName = String(args.newName).replace(/\.md$/i, "");
              const isFile = Boolean(files[oldPath]);
              const fileName = isFile ? `${safeStem(newName)}.md` : safeStem(newName);
              const newPath = parent === null ? fileName : `${parent}/${fileName}`;
              if (newPath !== oldPath && files[newPath]) {
                throw { code: "already-exists", message: "already exists" };
              }
              let target: any;
              collectObjects(tree, (item) => {
                if (item.relPath === oldPath) target = item;
              });
              if (!target) throw { code: "not-found", message: "entry not found" };
              const oldStem = oldPath.split("/").pop()!.replace(/\.md$/i, "");
              const vault = String(args.vaultPath);
              if (args.vaultId !== vaultIdFor(vault)) throw new Error("wrong vault id");
              replacePrefix(vault, oldPath, newPath);
              if (target.name !== undefined) target.name = fileName;
              if (target.fileName !== undefined) target.fileName = fileName;
              if (
                !isChapterPath(oldPath) &&
                target.title !== undefined &&
                target.title === oldStem
              ) {
                target.title = fileName.replace(/\.md$/i, "");
              }
              return vault.startsWith("content://")
                ? { tree: treeCopy(), relPath: newPath }
                : { relPath: newPath };
            }
            case "rename_chapter_title": {
              const relPath = String(args.relPath);
              const title = String(args.title);
              const file = files[relPath];
              if (!file) throw { code: "not-found", message: "chapter not found" };
              const baseline = args.expected as { mtimeMs: number; hash: string };
              const meta = metaFor(String(args.vaultPath), relPath);
              if (baseline.mtimeMs !== meta.mtimeMs || baseline.hash !== meta.hash)
                throw { code: "conflict", message: "章节已修改" };
              meta.mtimeMs++;
              meta.hash += "-title";
              const vaultOverlay = overlayFor(String(args.vaultPath));
              const current = contentAt(String(args.vaultPath), relPath, file.content);
              vaultOverlay[relPath] = current.startsWith("# ")
                ? current.replace(/^# [^\n]*/, `# ${title}`)
                : `# ${title}\n${current}`;
              collectObjects(tree, (item) => {
                if (item.relPath === relPath && item.title !== undefined) item.title = title;
              });
              return { mtimeMs: meta.mtimeMs, hash: meta.hash };
            }
            case "delete_entry": {
              const relPath = String(args.relPath);
              removeFromTree(relPath);
              for (const path of Object.keys(files)) {
                if (path === relPath || path.startsWith(`${relPath}/`)) delete files[path];
              }
              for (const overlay of Object.values(overlays)) {
                for (const path of Object.keys(overlay)) {
                  if (path === relPath || path.startsWith(`${relPath}/`)) delete overlay[path];
                }
              }
              return null;
            }
            case "import_book_from_txt": {
              const name = String(args.name);
              if (tree.books.some((book: any) => book.relPath === name)) {
                throw { code: "already-exists", message: "already exists" };
              }
              const book: any = {
                name,
                relPath: name,
                chapters: [],
                volumes: [],
                directories: [],
                documents: [],
              };
              tree.books.push(book);
              const first = chapterNode(`${name}/正文`, "第1章 导入一");
              first.title = "第1章 导入一";
              book.chapters.push(first);
              const second = chapterNode(`${name}/正文`, "第2章 导入二");
              second.title = "第2章 导入二";
              book.chapters.push(second);
              const volumeRel = `${name}/正文/第一卷 导入卷`;
              book.volumes.push({ name: "第一卷 导入卷", relPath: volumeRel, chapters: [] });
              const third = chapterNode(volumeRel, "第3章 导入三");
              third.title = "第3章 导入三";
              book.volumes[0].chapters.push(third);
              return {
                tree: treeCopy(),
                relPath: name,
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
              };
            }
            case "import_document": {
              const source = String(args.sourcePath).split(/[\\/]/).pop() ?? "导入文档";
              const stem = source.replace(/\.[^.]+$/, "") || "导入文档";
              const parentRel = args.parentRelPath === null ? null : String(args.parentRelPath);
              if (!findDir(parentRel)) throw { code: "not-found", message: "parent not found" };
              let fileName = `${stem}.md`;
              let relPath = parentRel === null ? fileName : `${parentRel}/${fileName}`;
              let suffix = 2;
              while (files[relPath]) {
                fileName = `${stem} (${suffix}).md`;
                relPath = parentRel === null ? fileName : `${parentRel}/${fileName}`;
                suffix += 1;
              }
              files[relPath] = {
                content: "**导入正文**\n",
                encoding: "UTF-8",
                newline: "lf",
                bom: false,
              };
              addDocument(parentRel, { title: stem, relPath, fileName });
              return {
                tree: treeCopy(),
                relPath,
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
              };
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
      (window as unknown as { __TAURI_INTERNALS__: typeof internals }).__TAURI_INTERNALS__ =
        internals;
    },
    {
      modWarnings: options.modWarnings ?? [],
      chapters: options.chapters ?? DEFAULT_CHAPTERS,
      vaultTree: options.vaultTree ?? DEFAULT_VAULT_TREE,
      firstVault: FIRST_VAULT,
      secondVault: SECOND_VAULT,
    } satisfies MockScriptArgs,
  );
  // oxlint-enable unicorn/consistent-function-scoping
}
