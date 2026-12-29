import type { SearchText } from "./generated/SearchText";
import type { SearchBatch } from "./generated/SearchBatch";
import type { SearchPage } from "./generated/SearchPage";
import type { SearchRequest } from "./generated/SearchRequest";
import type { OpenedDocument } from "./bridge";
import type { MutationReceipt } from "./generated/MutationReceipt";
import type { SaveMode } from "./generated/SaveMode";
import type { SaveReceipt } from "./generated/SaveReceipt";
import type { SourceSelection } from "./generated/SourceSelection";
import type { SourceVersion } from "./generated/SourceVersion";
import type { VaultMutation } from "./generated/VaultMutation";
import type { WriteOutcome } from "./generated/WriteOutcome";
import { exchange, requestId, textHash, type Call } from "./protocol";
import { HostError } from "./errors";
import {
  accepts,
  dispatch,
  hasWarningField,
  isRelativePath,
  isVersion,
  isCanonicalDigest,
  trimName,
  validMutation,
  validSelection,
} from "./write-outcome";
import { requirePath, validPaths, rejected } from "./storage/protocol";
import { checkpoints, validProviderVersion, type Checkpoints } from "./storage/checkpoints";
import { draftRecords, type DraftRecords } from "./storage/records";

export interface SaveFileInput {
  relPath: string;
  content: string;
  mode: SaveMode;
  providerIdentity?: string;
}

/** Bound once per attachment. Each backend supplies its own recovery protocol. */
export interface VaultStorage {
  readonly recovery: DraftRecords | Checkpoints;
  readonly search?: {
    /** Provider-only builds cannot use local paths or persistent indexes. */
    index?: (paths: string[], projected: SearchText[], retain?: string[]) => Promise<SearchBatch>;
    query(request: SearchRequest): Promise<SearchPage>;
  };
  open(relPath: string): Promise<OpenedDocument>;
  readImage(relPath: string): Promise<string>;
  /** Send the row the user actually saw, not a fresh read of the current path. */
  sourceToken(selection: SourceSelection, accepted: readonly SourceVersion[]): Promise<string>;
  save(input: SaveFileInput): Promise<SaveReceipt>;
  mutate(
    change: VaultMutation,
    openPaths: readonly string[],
  ): Promise<WriteOutcome<MutationReceipt>>;
  /** Null when the exact name will be selected by the host under the publication lock. */
  affectedPaths(change: VaultMutation): readonly string[] | null;
}

type Decode = (data: ArrayBuffer | Uint8Array | number[], requestId: string) => OpenedDocument;

const under = (parent: string | null) => (parent ? parent + "/" : "");

/** Reserve both possible leaf types until Rust resolves the source. Local
 * names outside this subset may be sanitized or truncated under the lock. */
function exactPaths(change: VaultMutation, provider: boolean): readonly string[] | null {
  if (change.kind === "delete" || change.kind === "retitle") return [change.relPath];
  if (change.kind === "rename") {
    const prefix = change.relPath.slice(0, change.relPath.lastIndexOf("/") + 1);
    const directory = trimName(change.newName);
    // SAF strips an extension before validation. Local storage trims first.
    const stem = trimName((provider ? change.newName : directory).replace(/\.md$/i, ""));
    if (
      !provider &&
      (!/^[\p{L}\p{N}_-]+$/u.test(stem) ||
        /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem) ||
        new TextEncoder().encode(stem).length > 180)
    )
      return null;
    return [change.relPath, prefix + directory, prefix + stem + ".md"];
  }
  if (!provider) return null;
  switch (change.kind) {
    case "createDirectory":
      return [under(change.parentRelPath) + trimName(change.name)];
    case "createDocument":
      return [under(change.parentRelPath) + trimName(change.title) + ".md"];
    case "saveDocumentAs":
      return [trimName(change.title) + ".md"];
    default:
      return null;
  }
}

export function bindStorage(
  call: Call,
  decode: Decode,
  vaultPath: string,
  vaultId: string,
): VaultStorage {
  const scope = { vaultPath, vaultId };
  const provider = vaultPath.startsWith("content://");
  return {
    search: {
      index: provider
        ? undefined
        : (paths, projected, retain) =>
            call("search_index", { ...scope, paths, projected, retain: retain ?? null }),
      query: (query) => call("search_query", { ...scope, query }),
    },
    recovery: provider ? checkpoints(call, scope) : draftRecords(call, scope),
    affectedPaths: (change) => exactPaths(change, provider),
    async sourceToken(selection, accepted) {
      if (!validSelection(selection))
        throw new HostError("protocol", "所选条目的身份、标题或范围无效，请刷新后重试。");
      if (
        !Array.isArray(accepted) ||
        accepted.some(
          (entry) =>
            !isRelativePath(entry?.relPath) ||
            !isVersion(entry.version) ||
            (provider
              ? !isCanonicalDigest(entry.providerIdentity) || !validProviderVersion(entry.version)
              : entry.providerIdentity !== undefined),
        ) ||
        new Set(accepted.map((entry) => entry.relPath)).size !== accepted.length
      )
        throw new HostError("protocol", "已打开文档的来源版本不完整或重复。");
      const token = await call("source_token", { ...scope, selection, accepted });
      if (!isCanonicalDigest(token))
        throw new HostError("protocol", "未能核实来源，请重新选择文件。");
      return token;
    },
    async readImage(relPath) {
      requirePath(relPath);
      const match = /\.(png|jpe?g|gif|webp)$/i.exec(relPath);
      if (!match || relPath.includes(":"))
        throw new HostError("unsupported-format", "不支持的图片格式。");
      const format = match[1]!.toLowerCase().replace(/^jpg$/, "jpeg");
      const reply = await call<ArrayBuffer | Uint8Array | number[]>("read_document_image", {
        vaultPath,
        relPath,
      });
      const bytes = reply instanceof ArrayBuffer ? reply : new Uint8Array(reply).buffer;
      if (bytes.byteLength === 0 || bytes.byteLength > 8 * 1024 * 1024)
        throw new HostError("unsupported-format", "图片为空或超过 8 MiB。");
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => resolve(String(reader.result)));
        reader.addEventListener("error", () => reject(reader.error));
        reader.readAsDataURL(new Blob([bytes], { type: "image/" + format }));
      });
    },
    async open(relPath) {
      requirePath(relPath);
      const id = requestId();
      const document = decode(await call("open_file", { vaultPath, relPath, requestId: id }), id);
      if (document.meta.relPath !== relPath || !isVersion(document.meta))
        throw new HostError("protocol", "返回的文档路径或版本无效，已停止打开。");
      if (
        provider &&
        (!isCanonicalDigest(document.meta.providerIdentity) || !validProviderVersion(document.meta))
      )
        throw new HostError("protocol", "文件缺少提供方身份，已停止打开。");
      return document;
    },
    async save({ relPath, content, mode: request, providerIdentity }) {
      requirePath(relPath);
      if (typeof content !== "string") throw new HostError("protocol", "保存正文无效。");
      if (provider && !isCanonicalDigest(providerIdentity))
        throw new HostError("conflict", "无法确认原文件身份，已停止写入。");
      const mode = { ...request };
      const baseline =
        Object.keys(mode).length === 1
          ? "checked" in mode
            ? { ...mode.checked }
            : { ...mode.overwrite }
          : undefined;
      if (!isVersion(baseline) || (provider && !validProviderVersion(baseline)))
        throw new HostError("protocol", "保存基线不完整，已停止写入。");
      const submitted = textHash(content);
      const expected = content.includes("\r")
        ? textHash(content.replace(/\r\n?/gu, "\n"))
        : submitted;
      const result = await dispatch<SaveReceipt>(
        () =>
          exchange<WriteOutcome<SaveReceipt>>(
            call,
            "save_file",
            {
              ...scope,
              relPath,
              content,
              mode: "checked" in mode ? { checked: baseline } : { overwrite: baseline },
              ...(provider ? { expectedIdentity: providerIdentity } : {}),
            },
            submitted,
          ),
        (receipt) =>
          hasWarningField(receipt) &&
          isVersion(receipt.version) &&
          receipt.version.hash === expected &&
          (!provider || validProviderVersion(receipt.version)) &&
          (baseline.fileKey === undefined || receipt.version.fileKey !== undefined),
      );
      if (result.status === "committed") return result.value;
      throw new HostError(
        result.status === "rejected" ? result.code : "unconfirmed",
        result.message,
      );
    },
    async mutate(request, openPaths) {
      // Late replies must be checked against the submitted values even when
      // callers keep editing the same form or document metadata object.
      const change =
        request?.kind === "retitle"
          ? { ...request, expected: { ...request.expected } }
          : { ...request };
      if (!validMutation(change) || !validPaths(openPaths))
        return rejected("操作参数或版本不完整，已停止写入。");
      const exact = exactPaths(change, provider);
      // A rename reservation includes the source, which cannot attest the
      // provider returned the requested destination.
      const targets = change.kind === "rename" ? exact?.slice(1) : exact;
      const contentHash = change.kind === "saveDocumentAs" ? textHash(change.content) : null;
      return dispatch<MutationReceipt>(
        () =>
          exchange<WriteOutcome<MutationReceipt>>(
            call,
            "mutate_vault",
            {
              ...scope,
              change,
              openPaths,
            },
            contentHash,
          ),
        (receipt) => accepts(change, receipt) && (!targets || targets.includes(receipt.relPath)),
      );
    },
  };
}
