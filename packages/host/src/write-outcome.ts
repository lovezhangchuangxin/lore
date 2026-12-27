import type { ImportReport } from "./generated/ImportReport";
import type { MutationReceipt } from "./generated/MutationReceipt";
import type { SaveResult } from "./generated/SaveResult";
import type { SourceSelection } from "./generated/SourceSelection";
import type { VaultMutation } from "./generated/VaultMutation";
import type { WriteOutcome } from "./generated/WriteOutcome";

export function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f\d]{64}$/i.test(value);
}

export function isCanonicalDigest(value: unknown): value is string {
  return isDigest(value) && value === value.toLowerCase();
}

// Rust str::trim uses Unicode White_Space, which differs from JS trim for
// U+FEFF and U+0085. Reservations and receipt checks must agree on the leaf.
export function trimName(name: string): string {
  return name.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
}

export function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isVersion(version: SaveResult | undefined): version is SaveResult {
  return (
    !!version &&
    Number.isSafeInteger(version.mtimeMs) &&
    version.mtimeMs >= 0 &&
    isDigest(version.hash) &&
    (version.fileKey === undefined || isDigest(version.fileKey))
  );
}

export function isRelativePath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path
      .split("/")
      .every(
        (part) =>
          !!part &&
          !part.startsWith(".") &&
          !part.endsWith(".") &&
          !part.endsWith(" ") &&
          !part.includes("\\") &&
          !/\p{Cc}/u.test(part),
      )
  );
}

export function hasWarningField(receipt: { warning: string | null }): boolean {
  return !!receipt && (receipt.warning === null || typeof receipt.warning === "string");
}

function validReport(report: ImportReport, isBook: boolean): boolean {
  return (
    !!report &&
    report.isBook === isBook &&
    nonempty(report.sourceEncoding) &&
    ["lf", "crlf", "cr"].includes(report.sourceNewline) &&
    typeof report.sourceBom === "boolean" &&
    typeof report.lossy === "boolean" &&
    typeof report.usedFallback === "boolean" &&
    Number.isSafeInteger(report.chapters) &&
    report.chapters >= 0 &&
    Number.isSafeInteger(report.volumes) &&
    report.volumes >= 0 &&
    Array.isArray(report.warnings) &&
    report.warnings.every((item) => typeof item === "string")
  );
}

/** The visible row and every manuscript it covers. Rust rechecks this whole
 * observation under the write lock, so an external replacement before the
 * dialog cannot inherit the previous confirmation. */
export function validSelection(selection: SourceSelection): boolean {
  if (!selection || typeof selection !== "object") return false;
  const { kind, relPath, entryKey, title, files } = selection;
  if (
    !["book", "volume", "chapter", "directory", "document"].includes(kind) ||
    !isRelativePath(relPath) ||
    !isCanonicalDigest(entryKey) ||
    typeof title !== "string" ||
    !Array.isArray(files)
  )
    return false;
  if ((kind === "chapter" || kind === "document") && files.length !== 0) return false;
  const seen = new Set<string>();
  return files.every((entry) => {
    if (!Array.isArray(entry) || entry.length !== 2) return false;
    const [path, key] = entry as unknown[];
    if (!isRelativePath(path) || !isCanonicalDigest(key) || seen.has(path)) return false;
    if (path !== relPath && !path.startsWith(relPath + "/")) return false;
    seen.add(path);
    return true;
  });
}

/** Names and normalization are decided in Rust. Check only the typed scope,
 * operation and evidence before crossing IPC, especially for destructive writes. */
export function validMutation(change: VaultMutation): boolean {
  switch (change?.kind) {
    case "createBook":
      return nonempty(change.name);
    case "createVolume":
      return isRelativePath(change.bookRelPath) && nonempty(change.name);
    case "createChapter":
      return (
        isRelativePath(change.bookRelPath) &&
        nonempty(change.title) &&
        (change.volume === null || nonempty(change.volume))
      );
    case "createDirectory":
      return (
        (change.parentRelPath === null || isRelativePath(change.parentRelPath)) &&
        nonempty(change.name)
      );
    case "createDocument":
      return (
        (change.parentRelPath === null || isRelativePath(change.parentRelPath)) &&
        nonempty(change.title)
      );
    case "importDocument":
      return (
        (change.parentRelPath === null || isRelativePath(change.parentRelPath)) &&
        nonempty(change.sourcePath) &&
        (change.name === null || typeof change.name === "string")
      );
    case "importBook":
      return nonempty(change.name) && nonempty(change.sourcePath);
    case "rename":
    case "delete":
      return (
        isRelativePath(change.relPath) &&
        (change.kind !== "rename" || nonempty(change.newName)) &&
        isCanonicalDigest(change.expected)
      );
    case "retitle":
      return (
        isRelativePath(change.relPath) &&
        nonempty(change.title) &&
        isVersion(change.expected) &&
        isCanonicalDigest(change.sourceToken)
      );
    case "saveDraftAs":
      return nonempty(change.id) && nonempty(change.title);
    case "discardDraft":
      return nonempty(change.id) && isRelativePath(change.draftRelPath);
    case "saveDocumentAs":
      return nonempty(change.title) && typeof change.content === "string";
    default:
      return false;
  }
}

const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Check the effect and its scope. The actual sanitized or suffixed leaf is the host's decision. */
export function accepts(change: VaultMutation, receipt: MutationReceipt): boolean {
  if (!hasWarningField(receipt) || !receipt.effect || !isRelativePath(receipt.relPath))
    return false;
  const { effect, relPath } = receipt;
  const directory = parent(relPath);
  const markdown = relPath.toLowerCase().endsWith(".md");
  switch (change.kind) {
    case "createBook":
      return effect.kind === "created" && !directory && relPath === trimName(change.name);
    case "createVolume":
      return (
        effect.kind === "created" &&
        relPath === change.bookRelPath + "/正文/" + trimName(change.name)
      );
    case "createChapter":
      return (
        effect.kind === "created" &&
        markdown &&
        directory ===
          [change.bookRelPath, "正文", change.volume && trimName(change.volume)]
            .filter(Boolean)
            .join("/")
      );
    case "createDirectory":
      return (
        effect.kind === "created" &&
        relPath === [change.parentRelPath, trimName(change.name)].filter(Boolean).join("/")
      );
    case "createDocument":
      return effect.kind === "created" && markdown && directory === (change.parentRelPath ?? "");
    case "importDocument":
      return (
        effect.kind === "imported" &&
        validReport(effect.report, false) &&
        markdown &&
        directory === (change.parentRelPath ?? "")
      );
    case "importBook":
      return (
        effect.kind === "imported" &&
        validReport(effect.report, true) &&
        !directory &&
        relPath === trimName(change.name)
      );
    case "rename":
      return effect.kind === "renamed" && directory === parent(change.relPath);
    case "retitle":
      return (
        effect.kind === "retitled" &&
        relPath === change.relPath &&
        isVersion(effect.version) &&
        (change.expected.fileKey === undefined || effect.version.fileKey !== undefined)
      );
    case "delete":
      return effect.kind === "deleted" && relPath === change.relPath;
    case "saveDraftAs":
      return effect.kind === "exported" && markdown && !directory;
    case "discardDraft":
      return effect.kind === "discarded" && markdown && relPath === change.draftRelPath;
    case "saveDocumentAs":
      return effect.kind === "exported" && markdown && !directory;
  }
}

/** Only a well-formed rejection attests that the host did not commit. A
 * transport error, even one with a familiar I/O code, is not that evidence. */
export async function dispatch<T>(
  send: () => Promise<WriteOutcome<T>>,
  valid: (value: T) => boolean,
): Promise<WriteOutcome<T>> {
  try {
    const reply = await send();
    if (reply?.status === "committed" && valid(reply.value)) return reply;
    if (
      reply?.status !== "committed" &&
      typeof reply?.message === "string" &&
      reply.message.trim()
    ) {
      if (reply.status === "unconfirmed") return reply;
      if (
        reply.status === "rejected" &&
        typeof reply.code === "string" &&
        reply.code.trim() &&
        !["unknown", "unconfirmed", "write-uncertain", "operation-uncertain"].includes(reply.code)
      )
        return reply;
    }
  } catch (cause) {
    return {
      status: "unconfirmed",
      message: "未收到写入回执，请核对后再操作。" + (cause instanceof Error ? cause.message : ""),
    };
  }
  return { status: "unconfirmed", message: "写入回执不完整或不匹配，请先核对实际文件。" };
}
