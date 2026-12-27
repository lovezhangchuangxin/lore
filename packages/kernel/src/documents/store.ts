import type {
  DocumentEncoding,
  DocumentId,
  DocumentRecovery,
  EditorViewKind,
} from "@loreapp/mod-api";

/** The raw-byte version accepted by the editor, including its original encoding. */
export interface DocumentVersion {
  readonly mtimeMs: number;
  readonly hash: string;
  /** A local object clue. Atomic replacement can change it on every save. */
  readonly fileKey?: string;
}

/** One open tab's accepted source before a structural change. */
export interface DocumentSourceVersion {
  readonly relPath: DocumentId;
  readonly version: DocumentVersion;
  readonly providerIdentity?: string;
}

/** A confirmed publication. Cleanup can fail independently of the disk version. */
export interface DocumentSaveReceipt extends DocumentVersion {
  readonly warning?: string | null;
}

export function versionOf({ mtimeMs, hash, fileKey }: DocumentVersion): DocumentVersion {
  return { mtimeMs, hash, fileKey };
}

export function sameVersion(a: DocumentVersion, b: DocumentVersion): boolean {
  return a.mtimeMs === b.mtimeMs && a.hash === b.hash && a.fileKey === b.fileKey;
}

export interface StoredDocument extends DocumentEncoding, DocumentVersion {
  readonly content: string;
  readonly kind: EditorViewKind;
  readonly providerIdentity?: string;
}

/** A checked write always supplies both version fields. Overwrite approval is single-use. */
export type SaveDocumentInput = {
  readonly relPath: DocumentId;
  readonly content: string;
  readonly fileKey?: string;
  /** Explicit overwrite never waives the provider's object check. */
  readonly providerIdentity?: string;
} & (
  | { readonly expectedMtimeMs: number; readonly expectedHash: string }
  | {
      readonly expectedMtimeMs: null;
      readonly expectedHash: null;
      /** Needed to distinguish this document's own draft when recreating a missing path. */
      readonly baseline: DocumentVersion;
    }
);

export interface StoredRecovery {
  readonly token: string;
  readonly draft: DocumentRecovery;
  readonly baseline: DocumentVersion;
}

export interface RecoveryRecords {
  readonly records: readonly StoredRecovery[];
  readonly warnings: readonly string[];
}

/** Each successful write creates an independent record. Only its receipt can release it. */
export interface RecordRecoveryStore {
  readonly kind: "records";
  read(relPath: DocumentId): Promise<RecoveryRecords>;
  write(relPath: DocumentId, content: string, baseline: DocumentVersion): Promise<string>;
  clear(relPath: DocumentId, token: string): Promise<void>;
}

/** The draft and any pending provider operation are independent records. */
export interface CheckpointRevision {
  readonly draft: string | null;
  readonly pending: string | null;
}

export interface CheckpointSource {
  readonly relPath: DocumentId;
  readonly providerIdentity: string;
  readonly baseline: DocumentVersion;
}

/** A private checkpoint can contain a partial provider write and its original bytes. */
export interface CheckpointRecoveryStore {
  readonly kind: "checkpoint";
  read(input: CheckpointSource): Promise<{
    readonly draft: DocumentRecovery | null;
    readonly warning: string | null;
    readonly revision: CheckpointRevision;
  }>;
  write(
    input: CheckpointSource & {
      readonly content: string;
      readonly preservePrevious: boolean;
      readonly revision: CheckpointRevision;
    },
  ): Promise<CheckpointRevision>;
  clear(input: {
    readonly relPath: DocumentId;
    readonly providerIdentity: string;
    readonly revision: CheckpointRevision;
  }): Promise<boolean>;
}

export type ExternalChangeKind = "modified" | "deleted";

export interface ExternalChange {
  readonly relPath: DocumentId;
  readonly kind: ExternalChangeKind;
}

/** File access for open documents; the shell adapts `@loreapp/host` to this. */
export interface DocumentStore {
  readonly recovery?: RecordRecoveryStore | CheckpointRecoveryStore;
  open(relPath: DocumentId): Promise<StoredDocument>;
  /** Resolve only for a confirmed commit. Lost or malformed replies reject with `unconfirmed`. */
  save(input: SaveDocumentInput): Promise<DocumentSaveReceipt>;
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

/** Only after dispatch. A prior preparation failure means nothing was sent. */
export function isUnconfirmed(error: unknown): boolean {
  return (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    typeof error.code !== "string" ||
    !error.code ||
    hasCode(error, "unconfirmed") ||
    hasCode(error, "unknown") ||
    hasCode(error, "write-uncertain")
  );
}
