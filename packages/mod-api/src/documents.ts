import type { EditorViewKind } from "./editor";
import type { EventsEmitter } from "./events";

/** Vault-relative path of an open document; doubles as its tab id. */
export type DocumentId = string;

export type DocumentNewline = "lf" | "crlf" | "cr";

export type DocumentSaveState = "saved" | "dirty" | "saving" | "error";

/** Decision the shell must collect from the user before the document can continue. */
export type DocumentPending = "normalize" | "discard";

/** Encoding and line-ending facts probed when the file was opened or last saved. */
export interface DocumentEncoding {
  readonly encoding: string;
  readonly newline: DocumentNewline;
  readonly bom: boolean;
  /** The file contained bytes that could not be decoded reliably. */
  readonly lossy: boolean;
}

/** One recovery record awaiting a decision. */
export interface DocumentRecovery {
  readonly content: string;
  readonly savedAtMs: number;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly fromOtherDevice: boolean;
  /** Written earlier than the current on-disk file (same or other device). */
  readonly stale: boolean;
}

/** Immutable status of one open document, published in {@link DocumentsSnapshot}. */
export interface DocumentStatus extends DocumentEncoding {
  readonly id: DocumentId;
  readonly title: string;
  /** Editor configuration selected for this file (path-classified by the vault). */
  readonly kind: EditorViewKind;
  readonly saveState: DocumentSaveState;
  /** The editor text is not on disk: edits, a write in flight, or a file that changed or vanished. */
  readonly hasUnsaved: boolean;
  /** Non-whitespace characters; replaced by the Rust count once the index lands. */
  readonly wordCount: number;
  /** Saving converts the file to UTF-8 / LF and the user has not accepted yet. */
  readonly needsNormalization: boolean;
  /**
   * Why the text is not saved: the last save's error, or the external change
   * or deletion that blocks a plain save.
   */
  readonly saveError: string | null;
  /**
   * The last accepted version changed, was deleted or can no longer be confirmed.
   * Local edits are preserved until the conflict is resolved.
   */
  readonly conflict: boolean;
  /** A dispatched write has no verified outcome. Only explicit review can resume saving. */
  readonly unconfirmed: boolean;
  readonly pending: DocumentPending | null;
  /** The next undecided draft. Hidden while the editor has unsaved changes. */
  readonly recovery: DocumentRecovery | null;
  /** Recovery-log warnings, including cleanup failures after a confirmed save. */
  readonly recoveryError: string | null;
}

export interface DocumentsSnapshot {
  readonly tabs: readonly DocumentStatus[];
  readonly activeId: DocumentId | null;
  /** Increases with every published snapshot. */
  readonly revision: number;
}

export interface DocumentsEvents {
  open(id: DocumentId): void;
  /** The active tab changed; `null` when no document is active. */
  activate(id: DocumentId | null): void;
  /**
   * Status sync for one document. Syncs driven by edits are throttled to
   * 150 ms; saves and reloads emit immediately.
   */
  change(id: DocumentId, status: DocumentStatus): void;
  save(id: DocumentId, result: "saved" | "failed"): void;
  /** Content was replaced from disk; editors must reload it. */
  reload(id: DocumentId): void;
  close(id: DocumentId): void;
}

export interface OpenDocumentOptions {
  readonly title?: string;
  /** `false` opens the document as a background tab instead of bringing it to the front. */
  readonly activate?: boolean;
}

export interface SaveDocumentOptions {
  /** Skip the on-disk change check and overwrite the file. */
  readonly overwrite?: boolean;
}

/**
 * Open documents, exposed as `ctx.documents`. State lives in the kernel; the
 * shell only binds {@link DocumentsApi.snapshot} to its views.
 */
export interface DocumentsApi {
  readonly events: EventsEmitter<DocumentsEvents>;
  snapshot(): DocumentsSnapshot;
  /** Current text of an open document, or `""` when it is not open. */
  getText(id: DocumentId): string;
  /** View kind of an open document, or `null` when it is not open. */
  getKind(id: DocumentId): EditorViewKind | null;
  getActiveId(): DocumentId | null;
  /**
   * Open a vault-relative path as a tab and make it active. Concurrent calls
   * each open their own tab, arranged in request order; whichever call asked
   * for activation last decides the active tab. Resolves once the file is read.
   */
  open(relPath: DocumentId, options?: OpenDocumentOptions): Promise<void>;
  activate(id: DocumentId): Promise<void>;
  /**
   * Close a tab. Unsaved edits are saved first; when a user decision is needed
   * the document reports it through `pending` and the tab stays open.
   */
  close(id: DocumentId): Promise<void>;
  /**
   * Save now. Resolves `false` when the save was blocked (pending decision) or
   * failed; the document status carries the reason.
   */
  save(id: DocumentId, options?: SaveDocumentOptions): Promise<boolean>;
  /** Restore a verified candidate. A provider checkpoint may still need explicit review. */
  restoreRecovery(id: DocumentId): void;
  /** Delete the recovery log and keep the text from disk. */
  discardRecovery(id: DocumentId): void;
  /** Hide the prompt for now without deleting the recovery log. */
  dismissRecovery(id: DocumentId): void;
}

declare module "cordis" {
  interface Context {
    documents: DocumentsApi;
  }
}
