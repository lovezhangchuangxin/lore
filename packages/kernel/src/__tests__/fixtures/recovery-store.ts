import type { DocumentRecovery } from "@loreapp/mod-api";

import {
  Kernel,
  type DocumentStore,
  type SaveDocumentInput,
  type DocumentVersion,
  type CheckpointRecoveryStore,
  type RecordRecoveryStore,
} from "../../index";

interface FakeFile {
  content: string;
  encoding?: string;
  newline?: "lf" | "crlf" | "cr";
  bom?: boolean;
  lossy?: boolean;
  mtimeMs?: number;
}

interface FakeStore extends DocumentStore {
  readonly recovery: RecordRecoveryStore;
  readonly checkpoint: CheckpointRecoveryStore;
  readonly openProvider: DocumentStore["open"];
  readonly baselines: Map<string, DocumentVersion>;
  readonly archived: DocumentRecovery[];
  readonly saved: SaveDocumentInput[];
  files: Record<string, Required<FakeFile>>;
  logs: Record<string, DocumentRecovery>;
  records: Map<string, DocumentRecovery>;
  cleared: string[];
  written: Array<{ relPath: string; content: string }>;
  conflictNext: boolean;
}

export function hashOf(content: string): string {
  return `hash:${content}`;
}

export function createStore(
  initial: Record<string, FakeFile>,
  logs: Record<string, DocumentRecovery> = {},
): FakeStore {
  const files: Record<string, Required<FakeFile>> = {};
  for (const [path, file] of Object.entries(initial)) {
    files[path] = {
      content: file.content,
      encoding: file.encoding ?? "UTF-8",
      newline: file.newline ?? "lf",
      bom: file.bom ?? false,
      lossy: file.lossy ?? false,
      mtimeMs: file.mtimeMs ?? 1000,
    };
  }
  const records = new Map(Object.entries(logs));
  const baselines = new Map<string, DocumentVersion>();
  for (const path of Object.keys(logs)) {
    const file = files[path]!;
    baselines.set(path, { mtimeMs: file.mtimeMs, hash: hashOf(file.content) });
  }
  const checkpoints = new WeakMap<
    DocumentRecovery,
    { digest: string; identity: string; hash: string }
  >();
  let counter = 0;
  function stamp(draft: DocumentRecovery, identity: string, hash: string) {
    const existing = checkpoints.get(draft);
    if (existing) return existing;
    const meta = { digest: (++counter).toString(16).padStart(64, "0"), identity, hash };
    checkpoints.set(draft, meta);
    return meta;
  }
  const store: FakeStore = {
    baselines,
    archived: [],
    records,
    saved: [],
    files,
    logs: { ...logs },
    cleared: [],
    written: [],
    conflictNext: false,
    async openProvider(id) {
      return { ...(await store.open(id)), providerIdentity: "provider" };
    },
    async open(relPath) {
      const file = files[relPath];
      if (!file) {
        throw { code: "not-found", message: `file not found: ${relPath}` };
      }
      return {
        content: file.content,
        kind: "chapter" as const,
        encoding: file.encoding,
        newline: file.newline,
        bom: file.bom,
        lossy: file.lossy,
        mtimeMs: file.mtimeMs,
        hash: hashOf(file.content),
      };
    },
    async save(input) {
      store.saved.push(input);
      if (store.conflictNext) {
        store.conflictNext = false;
        throw { code: "conflict", message: "file changed on disk" };
      }
      const file = files[input.relPath];
      if (input.expectedMtimeMs !== null) {
        if (!file || file.mtimeMs !== input.expectedMtimeMs) {
          throw { code: "conflict", message: "file changed on disk" };
        }
        if (input.expectedHash !== null && hashOf(file.content) !== input.expectedHash) {
          throw { code: "conflict", message: "file changed on disk" };
        }
      }
      const mtimeMs = (file?.mtimeMs ?? 0) + 1;
      files[input.relPath] = {
        content: input.content,
        encoding: "UTF-8",
        newline: "lf",
        bom: false,
        lossy: false,
        mtimeMs,
      };
      return { mtimeMs, hash: hashOf(input.content) };
    },
    recovery: {
      kind: "records",
      async read(relPath) {
        return {
          warnings: [],
          records: [...records]
            .filter(([key]) => key === relPath || key.startsWith(relPath + "#"))
            .toReversed()
            .map(([token, draft]) => ({ token, draft, baseline: baselines.get(token)! })),
        };
      },
      async write(relPath, content, baseline) {
        store.written.push({ relPath, content });
        store.logs[relPath] = {
          content,
          savedAtMs: 1234,
          deviceId: "device-current",
          deviceName: "本机",
          fromOtherDevice: false,
          stale: false,
        };
        const token = relPath + "#" + store.written.length;
        records.set(token, store.logs[relPath]!);
        baselines.set(token, baseline);
        return token;
      },
      async clear(relPath, token) {
        store.cleared.push(relPath);
        records.delete(token);
        baselines.delete(token);
        const remaining = [...records]
          .toReversed()
          .find(([key]) => key === relPath || key.startsWith(relPath + "#"));
        if (remaining) store.logs[relPath] = remaining[1];
        else delete store.logs[relPath];
      },
    },
    checkpoint: {
      kind: "checkpoint",
      async read({ relPath, providerIdentity, baseline }) {
        const draft = store.logs[relPath] ?? null;
        const meta = draft && stamp(draft, providerIdentity, baseline.hash);
        const changed = meta && (meta.identity !== providerIdentity || meta.hash !== baseline.hash);
        return {
          draft: changed ? null : draft,
          revision: { draft: meta?.digest ?? null, pending: null },
          warning: changed ? "文件身份或版本已变化，请核对" : null,
        };
      },
      async write({ relPath, providerIdentity, baseline, content, preservePrevious, revision }) {
        const previous = store.logs[relPath];
        if ((previous ? checkpoints.get(previous)?.digest : null) !== revision.draft)
          throw { code: "conflict", message: "恢复记录已变化" };
        if (preservePrevious && previous) store.archived.push(previous);
        store.written.push({ relPath, content });
        const draft = recoveryOf({ content });
        store.logs[relPath] = draft;
        return {
          draft: stamp(draft, providerIdentity, baseline.hash).digest,
          pending: revision.pending,
        };
      },
      async clear({ relPath, providerIdentity, revision }) {
        const previous = store.logs[relPath];
        const meta = previous && checkpoints.get(previous);
        if (previous && (meta?.identity !== providerIdentity || meta.digest !== revision.draft))
          throw { code: "conflict", message: "恢复记录已变化" };
        store.cleared.push(relPath);
        delete store.logs[relPath];
        return !!previous;
      },
    },
  };
  return store;
}

export const CHAPTER_A = "示例书/正文/第1章 初入.md";

export function setup() {
  const kernel = new Kernel();
  return { kernel, documents: kernel.documents };
}

export async function flushMicrotasks(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}

export function recoveryOf(overrides: Partial<DocumentRecovery> = {}): DocumentRecovery {
  return {
    content: "恢复的正文",
    savedAtMs: 1_700_000_000_000,
    deviceId: "device-current",
    deviceName: "测试电脑",
    fromOtherDevice: false,
    stale: false,
    ...overrides,
  };
}
