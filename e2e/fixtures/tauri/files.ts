import type { SaveReceipt } from "../../../packages/host/src/index";
import type { MockArgs, MockState } from "./types";
import { SECOND_VAULT } from "./books";
import type { MockDisk } from "./disk";
import { isChapterPath, persistRecovery, recoveryKey, sameVersion, titleFromContent } from "./disk";
import type { MockRecovery } from "./recovery";

export const encoder = new TextEncoder();
export const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
const frame = async (meta: Record<string, unknown>, content: string): Promise<ArrayBuffer> => {
  const body = encoder.encode(content);
  const header = encoder.encode(
    JSON.stringify({ ...meta, bodyBytes: body.length, bodyHash: await digest(body) }),
  );
  const out = new Uint8Array(4 + header.length + body.length);
  new DataView(out.buffer).setUint32(0, header.length, true);
  out.set(header, 4);
  out.set(body, 4 + header.length);
  return out.buffer;
};

export function createFileCommands(disk: MockDisk, { openedSaf, archive }: MockRecovery) {
  const {
    state,
    tree,
    files,
    overlays,
    providerIdentity,
    vaultIdFor,
    overlayFor,
    metaFor,
    tokenFor,
    contentAt,
    updateNode,
    publish,
    replaceVersion,
  } = disk;
  const save = (saved: MockState["saved"][number], hash: string): SaveReceipt => {
    state.saved.push(saved);
    const { vaultPath, vaultId, relPath, mode, content, expectedIdentity } = saved;
    if (vaultId !== vaultIdFor(vaultPath)) throw new Error("wrong vault id");
    const meta = metaFor(vaultPath, relPath);
    const checked = "checked" in mode;
    const baseline = checked ? mode.checked : mode.overwrite;
    const key = recoveryKey(vaultPath, relPath);
    const file = openedSaf.get(key);
    const pendingKey = key + "\u0000pending";
    const previous = file && state.recovery[pendingKey];
    if (
      expectedIdentity !== providerIdentity(vaultPath, relPath) ||
      expectedIdentity !== file?.identity ||
      baseline.fileKey !== meta.fileKey
    )
      throw {
        code: "conflict",
        message: checked
          ? "文件身份已变化"
          : "原位置已是另一文件，不能覆盖。请另存或重新打开核对。",
      };
    if (file) {
      const issued =
        file.checked?.identity === file.identity && file.checked.kind === file.kind
          ? file.checked
          : undefined;
      if (
        (file.version.hash !== baseline.hash && (!issued || file.accepted !== baseline.hash)) ||
        (checked && previous && issued?.revision.pending !== tokenFor(pendingKey, previous))
      )
        throw {
          code: "conflict",
          message: "恢复记录已变化，已保留原件。请在本机恢复中心核对。",
        };
    }
    if (
      state.conflictNext ||
      (checked && (state.deleted.includes(relPath) || !sameVersion(baseline, meta)))
    ) {
      state.conflictNext = false;
      throw { code: "conflict", message: "file changed on disk" };
    }
    overlayFor(vaultPath)[relPath] = content;
    state.deleted = state.deleted.filter((path) => path !== relPath);
    const version = replaceVersion(vaultPath, relPath, hash);
    updateNode(relPath, {
      entryKey: vaultPath.startsWith("content://") ? undefined : version.fileKey,
      title: titleFromContent(relPath, content),
    });
    if (file) {
      file.version = version;
      file.accepted = version.hash;
      if (previous) {
        archive(key, previous);
        delete state.recovery[pendingKey];
        persistRecovery(state.recovery);
      }
    }
    return { version, warning: null };
  };
  return {
    async open_file(args: MockArgs) {
      const relPath = String(args.relPath);
      const vaultKey = String(args.vaultPath);
      const chapter = files[relPath];
      if (!chapter || state.deleted.includes(relPath)) {
        throw { code: "not-found", message: "chapter not found" };
      }
      // A delayed answer describes the file as it was when the request
      // came in, like a slow read that returns after a later write.
      const isChapter =
        isChapterPath(relPath) &&
        tree.books.some((book: any) => relPath.startsWith(`${book.relPath}/`));
      const meta = metaFor(vaultKey, relPath);
      const identity = providerIdentity(vaultKey, relPath);
      if (identity) {
        const key = recoveryKey(vaultKey, relPath);
        const opened = openedSaf.get(key);
        const kind = isChapter ? "chapter" : "document";
        const accepted =
          opened?.identity === identity && opened.kind === kind ? opened.accepted : meta.hash;
        openedSaf.set(key, { ...opened, kind, identity, version: meta, accepted });
      }
      const overlay = overlays[vaultKey];
      const base =
        vaultKey === SECOND_VAULT && !(overlay && relPath in overlay)
          ? chapter.content.replace("正文第一行。", "另一个书库的同一章。")
          : chapter.content;
      const content = contentAt(vaultKey, relPath, base);
      const delays = JSON.parse(localStorage.getItem("__loreMockOpenDelays") ?? "{}") as Record<
        string,
        number
      >;
      const delay = delays[relPath] ?? 0;
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      state.opened += 1;
      return frame(
        {
          requestId: args.requestId,
          relPath,
          kind: isChapter ? "chapter" : "document",
          encoding: chapter.encoding,
          newline: chapter.newline,
          bom: chapter.bom,
          lossy: false,
          ...meta,
          providerIdentity: identity,
        },
        content,
      );
    },
    async save_file(args: MockArgs) {
      const hash = await digest(encoder.encode(String(args.content).replace(/\r\n?/gu, "\n")));
      return publish<SaveReceipt>(() => save(args as unknown as MockState["saved"][number], hash));
    },
  };
}
