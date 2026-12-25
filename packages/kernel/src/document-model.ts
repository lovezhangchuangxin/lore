import type {
  DocumentEncoding,
  DocumentId,
  DocumentPending,
  DocumentRecovery,
  DocumentSaveState,
  DocumentStatus,
  EditorViewKind,
} from "@loreapp/mod-api";

type Timer = ReturnType<typeof setTimeout>;

/** A document as read from or written to disk by the host. */
export interface StoredDocument extends DocumentEncoding {
  readonly content: string;
  readonly kind: EditorViewKind;
  readonly mtimeMs: number;
  readonly hash: string;
}

export interface SaveDocumentInput {
  readonly relPath: DocumentId;
  readonly content: string;
  /** `null` skips the on-disk change check and overwrites the file. */
  readonly expectedMtimeMs: number | null;
  /** `null` skips the content hash check (used with overwrite). */
  readonly expectedHash: string | null;
}

/** Recovery log returned by the host when opening a document. */
export interface StoredRecovery extends DocumentRecovery {}

export type ExternalChangeKind = "modified" | "deleted";

export interface ExternalChange {
  readonly relPath: DocumentId;
  readonly kind: ExternalChangeKind;
}

export interface DocRecord {
  readonly id: DocumentId;
  title: string;
  readonly kind: EditorViewKind;
  content: string;
  savedContent: string;
  mtimeMs: number;
  hash: string;
  encoding: DocumentEncoding;
  normalizationAccepted: boolean;
  statusTimer: Timer | null;
  saveTimer: Timer | null;
  saving: Promise<void> | null;
  /** Text currently being written; a reversion to the prior baseline is still dirty until it settles. */
  savingContent: string | null;
  saveState: DocumentSaveState;
  saveError: string | null;
  conflict: boolean;
  pending: DocumentPending | null;
  /** Pending recovery log that differs from disk, awaiting a user decision. */
  recovery: DocumentRecovery | null;
  /** The user chose "稍后处理": keep the prompt data and log, hide the dialog. */
  recoveryDismissed: boolean;
  /** User-visible last recovery-log failure (read / write / clear), or null. */
  recoveryError: string | null;
  /** Debounce timer for writing the recovery log. */
  recoveryTimer: Timer | null;
  /** Disk file disappeared; local text must not be treated as saved. */
  externalMissing: boolean;
  /** Remove the tab once the pending decision is accepted. */
  closing: boolean;
  /** Request order of the `open` that added the tab; tabs are arranged by it. */
  openSeq: number;
  wordCount: number;
  hasUnsaved: boolean;
}

export interface PendingOpen {
  /** Request order; a tab takes its place by it even when its file arrives late. */
  readonly seq: number;
  /** The caller, or a later one for the same path, wants the tab in front once it is open. */
  activate: boolean;
  /** Invalidated by close / vault detach while the host read is in flight. */
  cancelled: boolean;
  /** Settles when the tab is open, or rejects when the file could not be read. */
  done: Promise<void>;
}

export interface SaveOptions {
  readonly overwrite: boolean;
  readonly bypassNormalization: boolean;
}

export function countWords(text: string): number {
  // 口径暂按非空白字符计数；Rust 侧统一字数口径后替换（data-model §3）。
  return text.replace(/\s/g, "").length;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Host errors are plain `{ code, message }` objects; the kernel cannot import `@loreapp/host`. */
export function isConflict(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "conflict"
  );
}

export function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "not-found"
  );
}

export function encodingOf(stored: StoredDocument): DocumentEncoding {
  return {
    encoding: stored.encoding,
    newline: stored.newline,
    bom: stored.bom,
    lossy: stored.lossy,
  };
}

export function needsNormalization(encoding: DocumentEncoding): boolean {
  return (
    encoding.encoding !== "UTF-8" || encoding.newline !== "lf" || encoding.bom || encoding.lossy
  );
}

/** Local content exists that is not safely on disk yet. */
export function isDirty(
  doc: Pick<DocRecord, "content" | "savedContent" | "externalMissing" | "savingContent">,
): boolean {
  return (
    doc.content !== doc.savedContent ||
    (doc.savingContent !== null && doc.content !== doc.savingContent) ||
    doc.externalMissing
  );
}

export function createDocRecord(
  id: DocumentId,
  title: string,
  stored: StoredDocument,
  seq: number,
): DocRecord {
  return {
    id,
    title,
    kind: stored.kind,
    content: stored.content,
    savedContent: stored.content,
    mtimeMs: stored.mtimeMs,
    hash: stored.hash,
    encoding: encodingOf(stored),
    normalizationAccepted: false,
    statusTimer: null,
    saveTimer: null,
    saving: null,
    savingContent: null,
    saveState: "saved",
    saveError: null,
    conflict: false,
    pending: null,
    recovery: null,
    recoveryDismissed: false,
    recoveryError: null,
    recoveryTimer: null,
    externalMissing: false,
    closing: false,
    openSeq: seq,
    wordCount: countWords(stored.content),
    hasUnsaved: false,
  };
}

export function statusOf(doc: DocRecord): DocumentStatus {
  return Object.freeze({
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    saveState: doc.saveState,
    hasUnsaved: doc.hasUnsaved,
    wordCount: doc.wordCount,
    encoding: doc.encoding.encoding,
    newline: doc.encoding.newline,
    bom: doc.encoding.bom,
    lossy: doc.encoding.lossy,
    needsNormalization: needsNormalization(doc.encoding),
    saveError: doc.saveError,
    conflict: doc.conflict,
    pending: doc.pending,
    recovery: doc.recoveryDismissed ? null : doc.recovery,
    recoveryError: doc.recoveryError,
  });
}
