import {
  Kernel,
  type DocumentStore,
  type KernelErrorReport,
  type SaveDocumentInput,
} from "../../../index";
import { createStore as createRecoveryStore } from "./recovery-store";

interface FakeFile {
  content: string;
  encoding?: string;
  newline?: "lf" | "crlf" | "cr";
  mtimeMs?: number;
}

interface FakeStore extends DocumentStore {
  readonly saved: SaveDocumentInput[];
  files: Record<string, Required<FakeFile>>;
  /** Make the next `save` fail the way the host reports an on-disk change. */
  conflictNext: boolean;
}

export function createStore(initial: Record<string, FakeFile>): FakeStore {
  const files: Record<string, Required<FakeFile>> = {};
  for (const [path, file] of Object.entries(initial)) {
    files[path] = {
      content: file.content,
      encoding: file.encoding ?? "UTF-8",
      newline: file.newline ?? "lf",
      mtimeMs: file.mtimeMs ?? 1000,
    };
  }
  const store: FakeStore = {
    recovery: createRecoveryStore(initial).recovery,
    saved: [],
    files,
    conflictNext: false,
    async open(relPath) {
      const file = files[relPath];
      if (!file) {
        throw new Error(`chapter not found: ${relPath}`);
      }
      return {
        content: file.content,
        kind: "chapter" as const,
        encoding: file.encoding,
        newline: file.newline,
        mtimeMs: file.mtimeMs,
        hash: "hash",
        bom: false,
        lossy: false,
      };
    },
    async save(input) {
      store.saved.push(input);
      if (store.conflictNext) {
        store.conflictNext = false;
        throw { code: "conflict", message: "file changed on disk" };
      }
      const file = files[input.relPath];
      // Same rule as the Rust side: a stale mtime is refused unless the write is unconditional.
      if (input.expectedMtimeMs !== null && (file?.mtimeMs ?? -1) !== input.expectedMtimeMs) {
        throw { code: "conflict", message: "file changed on disk" };
      }
      const mtimeMs = (file?.mtimeMs ?? 0) + 1;
      files[input.relPath] = {
        content: input.content,
        encoding: "UTF-8",
        newline: "lf",
        mtimeMs,
      };
      return { mtimeMs, hash: `hash-${mtimeMs}` };
    },
  };
  return store;
}

export function setup() {
  const reports: KernelErrorReport[] = [];
  const kernel = new Kernel({ onError: (report) => reports.push(report) });
  return { kernel, documents: kernel.documents, reports };
}

/** Hold every `open` until `release(path)` is called, as a slow disk would. */
export function holdOpens(store: FakeStore): (relPath: string) => void {
  const gates = new Map<string, () => void>();
  const read = store.open.bind(store);
  store.open = async (relPath) => {
    await new Promise<void>((resolve) => {
      gates.set(relPath, resolve);
    });
    return read(relPath);
  };
  return (relPath) => {
    gates.get(relPath)?.();
  };
}
