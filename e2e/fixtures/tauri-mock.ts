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

export interface MockState {
  saved: Array<{
    vaultPath: string;
    relPath: string;
    content: string;
    expectedMtimeMs: number | null;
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
}

/** Simulate native events delivered to the WebView. */
export interface MockEmitter {
  windowClose(times?: number): void;
  appQuit(times?: number): void;
  backButton(times?: number): void;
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
  readonly books: ReadonlyArray<MockBookSummary>;
}

export interface InstallTauriMockOptions {
  /** Replace the scanned vault tree, for example with a very large book. */
  readonly vaultTree?: MockVaultTree;
  /**
   * Replace the files `open_chapter` can read. Custom `vaultTree` paths are not
   * added automatically; include them here if the test opens those chapters.
   */
  readonly chapters?: Readonly<Record<string, MockChapter>>;
}

interface MockScriptArgs {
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
  await page.addInitScript(
    ({ chapters, vaultTree, firstVault, secondVault }: MockScriptArgs) => {
      const state: MockState = {
        saved: [],
        conflictNext: false,
        nextVaultPath: null,
        deleted: [],
        windowDestroyed: 0,
        appExited: 0,
      };
      (window as unknown as { __loreMock: MockState }).__loreMock = state;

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
          switch (cmd) {
            case "plugin:dialog|open":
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
              return vaultTree;
            case "open_chapter": {
              const chapter = chapters[String(args.relPath)];
              if (!chapter || state.deleted.includes(String(args.relPath))) {
                throw { code: "io", message: "chapter not found" };
              }
              // A slow disk: chapters listed in localStorage answer late, so
              // several opens can overlap. Kept outside `state` to survive a reload.
              const delays = JSON.parse(
                localStorage.getItem("__loreMockOpenDelays") ?? "{}",
              ) as Record<string, number>;
              const delay = delays[String(args.relPath)] ?? 0;
              if (delay > 0) {
                await new Promise((resolve) => setTimeout(resolve, delay));
              }
              return frame(
                {
                  relPath: args.relPath,
                  encoding: chapter.encoding,
                  newline: chapter.newline,
                  bom: chapter.bom,
                  lossy: false,
                  mtimeMs: 1000,
                  hash: "hash-1",
                },
                // The other vault's file under the same path has different text.
                args.vaultPath === secondVault
                  ? chapter.content.replace("正文第一行。", "另一个书库的同一章。")
                  : chapter.content,
              );
            }
            case "save_chapter": {
              const saved = args as unknown as MockState["saved"][number];
              state.saved.push(saved);
              if (state.conflictNext) {
                state.conflictNext = false;
                throw { code: "conflict", message: "file changed on disk" };
              }
              return { mtimeMs: 1000 + state.saved.length, hash: `hash-${state.saved.length + 1}` };
            }
            case "list_mods": {
              const response = await fetch("/mods/index.json");
              if (!response.ok) {
                throw { code: "io", message: "mods index not found" };
              }
              return await response.json();
            }
            case "read_mod_file": {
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
      chapters: options.chapters ?? DEFAULT_CHAPTERS,
      vaultTree: options.vaultTree ?? DEFAULT_VAULT_TREE,
      firstVault: FIRST_VAULT,
      secondVault: SECOND_VAULT,
    } satisfies MockScriptArgs,
  );
}
