import type {
  DocumentEncoding,
  DocumentId,
  DocumentRecovery,
  EditorViewKind,
} from "@loreapp/mod-api";

/** A document as read from or written to disk by the host. */
export interface StoredDocument extends DocumentEncoding {
  readonly content: string;
  readonly kind: EditorViewKind;
  readonly providerIdentity?: string;
  readonly mtimeMs: number;
  readonly hash: string;
}

export interface SaveDocumentInput {
  readonly relPath: DocumentId;
  readonly content: string;
  /** An explicit overwrite only bypasses version checks on the same provider object. */
  readonly providerIdentity?: string;
  /** `null` skips the on-disk change check and overwrites the file. */
  readonly expectedMtimeMs: number | null;
  /** `null` skips the content hash check (used with overwrite). */
  readonly expectedHash: string | null;
}

/** Recovery log returned by the host when opening a document. */
export interface StoredRecovery {
  readonly token: string;
  readonly draft: DocumentRecovery;
}

export interface RecoveryRecords {
  readonly records: readonly StoredRecovery[];
  readonly warnings: readonly string[];
}

export type ExternalChangeKind = "modified" | "deleted";

export interface ExternalChange {
  readonly relPath: DocumentId;
  readonly kind: ExternalChangeKind;
}

/** File access for open documents; the shell adapts `@loreapp/host` to this. */
export interface DocumentStore {
  /** A recovered draft may predate an external version or a partial provider write. */
  readonly requiresExplicitOverwrite?: boolean;
  open(relPath: DocumentId): Promise<StoredDocument>;
  save(input: SaveDocumentInput): Promise<{ readonly mtimeMs: number; readonly hash: string }>;
  /** Optional recovery-log operations; absent in stores that do not support them. */
  readRecovery?(relPath: DocumentId): Promise<RecoveryRecords>;
  /** Archive the unresolved draft before publishing a replacement when requested. */
  writeRecovery?(relPath: DocumentId, content: string, preservePrevious?: boolean): Promise<string>;
  clearRecovery?(relPath: DocumentId, token: string | null): Promise<void>;
}

/**
 * Active IME composition gate for automatic reloads. The shell passes the
 * editor core's stable methods so an external reload never replaces preedit
 * text or text committed while the disk read was in flight.
 */
export interface ExternalChangeGuard {
  isComposing(): boolean;
  whenCompositionSettled(): Promise<void>;
}

/** The host may reject with a plain object rather than an Error. */
export function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

export function errorText(error: unknown): string {
  return typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);
}
