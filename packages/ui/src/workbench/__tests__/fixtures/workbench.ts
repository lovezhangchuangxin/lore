import { vi } from "vitest";

import type { HostBridge, VaultChangedEvent, VaultTree } from "@loreapp/host";
import { Kernel } from "@loreapp/kernel";

import type { WorkbenchRuntime } from "../../../runtime";

export const CHAPTER_A = "示例书/正文/第1章 初入.md";
export const CHAPTER_B = "示例书/正文/第2章 雨夜.md";

export const TREE = {
  books: [
    {
      name: "示例书",
      relPath: "示例书",
      chapters: [
        {
          title: "第1章 初入",
          relPath: CHAPTER_A,
          fileName: "第1章 初入.md",
        },
        {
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
    async createChapter(
      _vaultPath: string,
      bookRelPath: string,
      title: string,
      volume: string | null,
    ) {
      if (!options.createChapter) {
        throw new Error("测试桥没有配置 createChapter");
      }
      return options.createChapter(bookRelPath, title, volume);
    },
    async openFile(_vaultPath: string, relPath: string) {
      calls.opened += 1;
      const content = files.get(relPath) ?? `内容：${relPath}`;
      return {
        meta: {
          relPath,
          kind: "chapter" as const,
          encoding: "UTF-8",
          newline: "lf" as const,
          bom: false,
          lossy: false,
          mtimeMs: 1000,
          hash: `hash:${content}`,
        },
        content,
      };
    },
    async saveFile(input: { relPath: string; content: string }) {
      files.set(input.relPath, input.content);
      return { mtimeMs: 2000, hash: `hash:${input.content}` };
    },
    async readRecovery() {
      return null;
    },
    async writeRecovery(vaultPath: string, vaultId: string, relPath: string, content: string) {
      calls.recoveryWrites.push({ vaultPath, vaultId, relPath });
      return {
        version: 1,
        relPath,
        kind: "chapter",
        content,
        savedAtMs: 1,
        deviceId: "device",
        deviceName: "测试电脑",
      };
    },
    async clearRecovery() {
      return false;
    },
  } as unknown as HostBridge;
  return {
    bridge,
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
