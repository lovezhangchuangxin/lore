import { vi } from "vitest";

import {
  createHostBridge,
  type DraftRecords,
  type MutationReceipt,
  type MutationEffect,
  type WriteOutcome,
  type VaultStorage,
  type HostBridge,
  type VaultChangedEvent,
  type VaultTree,
} from "@loreapp/host";
import { Kernel } from "@loreapp/kernel";

import type { WorkbenchRuntime } from "../../../runtime";

export const CHAPTER_A = "示例书/正文/第1章 初入.md";
export const CHAPTER_B = "示例书/正文/第2章 雨夜.md";

export const TREE = {
  books: [
    {
      entryKey: "3".repeat(64),
      name: "示例书",
      relPath: "示例书",
      chapters: [
        {
          entryKey: "1".repeat(64),
          title: "第1章 初入",
          relPath: CHAPTER_A,
          fileName: "第1章 初入.md",
        },
        {
          entryKey: "2".repeat(64),
          title: "第2章 雨夜",
          relPath: CHAPTER_B,
          fileName: "第2章 雨夜.md",
        },
      ],
      volumes: [],
      directories: [],
      documents: [],
    },
  ],
  directories: [],
  documents: [],
  notices: [],
} as unknown as VaultTree;

export function createRuntime() {
  const kernel = new Kernel();
  let composing = false;
  let waiters: Array<() => void> = [];
  const flushPendingChanges = vi.fn(async () => undefined);
  const editorCore = {
    isComposing: () => composing,
    whenCompositionSettled: () => {
      if (!composing) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    },
    flushPendingChanges,
    invalidateDecorations: vi.fn(),
    blurContent: vi.fn(),
  };
  const runtime = { kernel, editorCore } as unknown as Pick<
    WorkbenchRuntime,
    "kernel" | "editorCore"
  >;
  return {
    kernel,
    editorCore,
    runtime,
    startComposition() {
      composing = true;
    },
    endComposition() {
      composing = false;
      const pending = waiters;
      waiters = [];
      for (const resolve of pending) {
        resolve();
      }
    },
  };
}

interface BridgeOptions {
  readonly registerError?: Error;
  readonly startWatchingError?: Error;
  readonly stopWatchingError?: Error;
  readonly scan?: (vaultPath: string) => Promise<VaultTree>;
  readonly createChapter?: (
    bookRelPath: string,
    title: string,
    volume: string | null,
  ) => Promise<{ tree: VaultTree; relPath: string }>;
}

export const sourceToken = "a".repeat(64);

export function committed(relPath: string, effect: MutationEffect): WriteOutcome<MutationReceipt> {
  return { status: "committed", value: { relPath, effect, warning: null } };
}

export function rejected(message: string, code = "io"): WriteOutcome<MutationReceipt> {
  return { status: "rejected", code, message };
}

export function createBridge(options: BridgeOptions = {}) {
  let handler: ((event: VaultChangedEvent) => void) | null = null;
  let nextPath: string | null = null;
  const files = new Map<string, string>();
  const calls = {
    scans: [] as string[],
    registrations: [] as string[],
    started: [] as string[],
    stopped: 0,
    stopStarted: 0,
    opened: 0,
    listenerCount: 0,
    activeListeners: 0,
    recoveryWrites: [] as Array<{ vaultPath: string; vaultId: string; relPath: string }>,
  };
  const bridge = {
    async pickVaultFolder() {
      return nextPath;
    },
    async scanVault(vaultPath: string) {
      calls.scans.push(vaultPath);
      return options.scan ? options.scan(vaultPath) : TREE;
    },
    async registerVault(vaultPath: string) {
      calls.registrations.push(vaultPath);
      if (options.registerError) {
        throw options.registerError;
      }
      return { vaultId: `vault:${vaultPath}`, deviceId: "device", deviceName: "测试电脑" };
    },
    async startWatching(vaultPath: string) {
      calls.started.push(vaultPath);
      if (options.startWatchingError) {
        throw options.startWatchingError;
      }
    },
    async stopWatching() {
      calls.stopped += 1;
      calls.stopStarted += 1;
      if (options.stopWatchingError) {
        throw options.stopWatchingError;
      }
    },
    async onVaultChanged(next: (event: VaultChangedEvent) => void) {
      calls.listenerCount += 1;
      calls.activeListeners += 1;
      handler = next;
      return () => {
        if (handler === next) {
          handler = null;
          calls.activeListeners -= 1;
        }
      };
    },
    bindVault(vaultPath: string, vaultId: string): VaultStorage {
      const { affectedPaths, recovery } = createHostBridge().bindVault(vaultPath, vaultId);
      return {
        readImage: async () => {
          throw new Error("no image");
        },
        async open(relPath) {
          const opened = await storage.open(relPath);
          if (recovery.kind === "checkpoint") opened.meta.providerIdentity = "d".repeat(64);
          return opened;
        },
        save: (input) => storage.save(input),
        sourceToken: (selection, accepted) => storage.sourceToken(selection, accepted),
        mutate: (change, paths) => storage.mutate(change, paths),
        affectedPaths,
        recovery:
          recovery.kind === "checkpoint"
            ? {
                kind: "checkpoint",
                async read() {
                  return { info: null, warning: null, revision: { draft: null, pending: null } };
                },
                async write({ relPath, revision }) {
                  calls.recoveryWrites.push({ vaultPath, vaultId, relPath });
                  return {
                    draft: calls.recoveryWrites.length.toString(16).padStart(64, "0"),
                    pending: revision.pending,
                  };
                },
                async clear() {
                  return false;
                },
              }
            : {
                ...recovery,
                async read() {
                  return { records: [], warnings: [] };
                },
                async pendingRename() {
                  return null;
                },
                async write(relPath: string) {
                  calls.recoveryWrites.push({ vaultPath, vaultId, relPath });
                  if (options.registerError) throw options.registerError;
                  return String(calls.recoveryWrites.length);
                },
                clear: (path: string, token: string) => storage.clear(path, token),
              },
      };
    },
  } as unknown as HostBridge;
  const storage: Pick<VaultStorage, "open" | "save" | "sourceToken" | "mutate"> &
    Pick<DraftRecords, "clear"> = {
    async sourceToken() {
      return sourceToken;
    },
    async mutate(change) {
      if (change.kind !== "createChapter" || !options.createChapter)
        throw new Error("测试桥未配置写入");
      const result = await options.createChapter(change.bookRelPath, change.title, change.volume);
      return committed(result.relPath, { kind: "created" });
    },
    async open(relPath) {
      calls.opened += 1;
      const content = files.get(relPath) ?? `内容：${relPath}`;
      return {
        meta: {
          relPath,
          kind: "chapter",
          encoding: "UTF-8",
          newline: "lf",
          bom: false,
          lossy: false,
          mtimeMs: 1000,
          hash: `hash:${content}`,
        },
        content,
      };
    },
    async save(input) {
      files.set(input.relPath, input.content);
      return { version: { mtimeMs: 2000, hash: `hash:${input.content}` }, warning: null };
    },
    async clear() {
      return false;
    },
  };

  return {
    bridge,
    storage,
    calls,
    files,
    setPicker(path: string | null) {
      nextPath = path;
    },
    emitVaultChanged(event: VaultChangedEvent) {
      handler?.(event);
    },
  };
}

export async function flushMicrotasks(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}
