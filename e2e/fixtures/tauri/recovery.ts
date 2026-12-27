import type {
  CheckpointRead,
  CheckpointRevision,
  DraftEntry,
  SaveResult,
} from "../../../packages/host/src/index";
import type { MockArgs, MockRecoveryLog } from "./types";
import type { MockDisk } from "./disk";
import {
  belongs,
  draftKey,
  isChapterPath,
  persistRecovery,
  recoveryKey,
  sameVersion,
} from "./disk";

// Opening a replacement updates the provider view. Only the next
// successful checkpoint read transfers the private draft authority.
type OpenSafFile = {
  identity: string;
  kind: string;
  version: SaveResult;
  accepted: string;
  checked?: {
    identity: string;
    kind: string;
    revision: CheckpointRevision;
    baseline: SaveResult;
  };
};

export function createRecovery(disk: MockDisk) {
  const { state, files, metaFor, tokenFor, vaultIdFor } = disk;
  const draftsFor = (vault: string) =>
    Object.entries(state.recovery)
      .filter(([key, log]) => belongs(key, vault, log.relPath))
      .map(([key, log]) => {
        const { relPath, savedAtMs, deviceName } = log;
        const id = tokenFor(key, log);
        const unknown = log.version !== 4;
        const entry: DraftEntry = {
          id,
          relPath,
          savedAtMs: unknown ? null : savedAtMs,
          deviceName: unknown ? null : deviceName,
          location: vault + "/.lore/recovery/" + key.split("\u0000").at(-1) + ".json",
          state: unknown
            ? "unknown"
            : !files[relPath] || state.deleted.includes(relPath)
              ? "orphan"
              : sameVersion(log.baseline, metaFor(vault, relPath))
                ? "matching"
                : "changed",
        };
        return { entry, content: unknown ? null : log.content };
      })
      .toSorted((a, b) => (b.entry.savedAtMs ?? 0) - (a.entry.savedAtMs ?? 0));
  const selectDraft = (vault: string, id: string) => {
    const draft = draftsFor(vault).find(({ entry }) => entry.id === id);
    if (!draft) throw { code: "conflict", message: "恢复记录已变化或不可读，请重新核对。" };
    return draft;
  };
  const openedSaf = new Map<string, OpenSafFile>();
  const archive = (key: string, log: MockRecoveryLog) => {
    state.recovery[key + "\u0000archive-" + crypto.randomUUID()] = log;
  };
  const checkpoint = (
    cmd: "read_recovery" | "write_recovery" | "clear_recovery",
    args: Record<string, unknown>,
  ): CheckpointRead | CheckpointRevision | boolean => {
    const vault = String(args.vaultPath);
    const relPath = String(args.relPath);
    const key = recoveryKey(vault, relPath);
    const pendingKey = key + "\u0000pending";
    const file = openedSaf.get(key);
    const conflict = {
      code: "conflict",
      message: "恢复记录已变化，已保留原件。请在本机恢复中心核对。",
    };
    if (!file || args.vaultId !== vaultIdFor(vault)) throw conflict;
    const draft = state.recovery[key];
    const pending = state.recovery[pendingKey];
    const current: CheckpointRevision = {
      draft: draft ? tokenFor(key, draft) : null,
      pending: pending ? tokenFor(pendingKey, pending) : null,
    };
    const matches = (log: MockRecoveryLog, baseline: SaveResult, kind = file.kind) =>
      log.version === 1 &&
      log.providerIdentity === args.providerIdentity &&
      log.kind === kind &&
      sameVersion(log.baseline, baseline);
    const baseline = args.baseline as SaveResult;
    if (cmd === "read_recovery") {
      if (file.identity !== args.providerIdentity || !sameVersion(file.version, baseline))
        throw conflict;
      const records = [draft, pending].filter((log): log is MockRecoveryLog => !!log);
      const log = records.find((item) => matches(item, baseline));
      file.accepted = baseline.hash;
      file.checked = {
        identity: file.identity,
        kind: file.kind,
        revision: { ...current },
        baseline,
      };
      return {
        info: log ? { log, fromOtherDevice: log.deviceId !== state.deviceId, stale: false } : null,
        warning: records.some((item) => !matches(item, baseline))
          ? "存在与当前正文不匹配的草稿，已保留原件。请在本机恢复中心核对并另存。"
          : null,
        revision: current,
      };
    }
    const expected = args.revision as CheckpointRevision;
    const checked = file.checked;
    if (
      !checked ||
      checked.identity !== args.providerIdentity ||
      checked.revision.draft !== expected?.draft ||
      checked.revision.pending !== expected.pending
    )
      throw conflict;
    const sameObject = file.identity === checked.identity && file.kind === checked.kind;
    if (cmd === "write_recovery") {
      if (
        expected.draft !== current.draft ||
        typeof args.preservePrevious !== "boolean" ||
        (!sameVersion(checked.baseline, baseline) &&
          (!sameObject || !sameVersion(file.version, baseline)))
      )
        throw conflict;
      if (draft && (args.preservePrevious || !matches(draft, baseline, checked.kind)))
        archive(key, draft);
      const log: MockRecoveryLog = {
        version: 1,
        relPath,
        baseline,
        providerIdentity: checked.identity,
        kind: checked.kind,
        content: String(args.content),
        savedAtMs: Date.now(),
        deviceId: state.deviceId,
        deviceName: state.deviceName,
      };
      state.recovery[key] = log;
      persistRecovery(state.recovery);
      const revision = { draft: tokenFor(key, log), pending: expected.pending };
      if (sameObject && sameVersion(file.version, baseline)) file.accepted = baseline.hash;
      file.checked = { ...checked, revision: { ...revision }, baseline };
      return revision;
    }
    if (
      !sameObject ||
      (draft && (expected.draft !== current.draft || !matches(draft, checked.baseline))) ||
      (pending && (expected.pending !== current.pending || !matches(pending, checked.baseline)))
    )
      throw conflict;
    if (pending) archive(key, pending);
    delete state.recovery[key];
    delete state.recovery[pendingKey];
    persistRecovery(state.recovery);
    file.accepted = file.version.hash;
    file.checked = {
      ...checked,
      revision: { draft: null, pending: null },
      baseline: file.version,
    };
    return !!draft || !!pending;
  };

  const commands = {
    list_local_recovery(args: MockArgs) {
      const offset = Number(args.offset);
      const query = String(args.query).toLowerCase();
      const matches = Object.entries(state.recovery).filter(([id, log]) =>
        [id, log.relPath, log.deviceName].some((value) => value.toLowerCase().includes(query)),
      );
      return {
        totalEntries: matches.length,
        operations: [],
        importedBytes: 0,
        damagedBytes: 0,
        entries: matches.slice(offset, offset + 30).map(([id, log]) => ({
          id,
          tree: id.split("\u0000")[0],
          relPath: log.relPath,
          savedAtMs: log.savedAtMs,
          source: "draft",
          versions: ["draft"],
          integrity: "structure",
          deviceName: log.deviceName,
          byteCount: new TextEncoder().encode(log.content).length,
        })),
        unreadable: 0,
        totalBytes: Object.values(state.recovery).reduce(
          (size, log) => size + new TextEncoder().encode(log.content).length,
          0,
        ),
        archiveBytes: 0,
      };
    },
    inspect_local_recovery(args: MockArgs) {
      const log = state.recovery[String(args.id)];
      if (!log || args.version !== "draft") throw { code: "stale", message: "记录已变化" };
      return {
        version: "draft",
        truncated: false,
        content: log.content,
        byteCount: new TextEncoder().encode(log.content).length,
        encoding: "UTF-8",
        newline: "LF",
        bom: false,
        lossy: false,
      };
    },
    export_local_recovery(args: MockArgs) {
      if (!state.recovery[String(args.id)] || args.version !== "draft") {
        throw { code: "stale", message: "记录已变化" };
      }
      return "草稿副本.md";
    },
    list_drafts(args: MockArgs) {
      return {
        entries: draftsFor(String(args.vaultPath)).map(({ entry }) => entry),
        warnings: [],
      };
    },
    inspect_draft(args: MockArgs) {
      const { entry, content } = selectDraft(String(args.vaultPath), String(args.id));
      if (content === null) return { entry, content, truncated: false };
      const text = Array.from(content);
      return {
        entry,
        content: text.slice(0, 8192).join(""),
        truncated: text.length > 8192,
      };
    },
    read_recovery(args: MockArgs) {
      if (String(args.vaultPath).startsWith("content://")) return checkpoint("read_recovery", args);
      const vaultPath = String(args.vaultPath);
      const relPath = String(args.relPath);
      const diskMtime = metaFor(vaultPath, relPath).mtimeMs;
      const records = Object.entries(state.recovery)
        .filter(([key, log]) => belongs(key, vaultPath, relPath) && log.version === 4)
        .map(([key, log]) => ({
          token: JSON.stringify([key, log]),
          baseline: log.baseline,
          verified: args.vaultId === vaultIdFor(vaultPath),
          info: {
            log,
            fromOtherDevice: log.deviceId !== state.deviceId,
            stale: log.savedAtMs <= diskMtime,
          },
        }))
        .toSorted((a, b) => b.info.log.savedAtMs - a.info.log.savedAtMs);
      const unknown = Object.entries(state.recovery).some(
        ([key, log]) => belongs(key, vaultPath, relPath) && log.version !== 4,
      );
      return {
        records,
        warnings: unknown ? ["恢复日志无法识别，原件已保留，请前往书库恢复核对。"] : [],
      };
    },
    write_recovery(args: MockArgs) {
      if (String(args.vaultPath).startsWith("content://"))
        return checkpoint("write_recovery", args);
      const vaultPath = String(args.vaultPath);
      const relPath = String(args.relPath);
      const baseline = args.baseline as SaveResult;
      if (args.vaultId !== vaultIdFor(vaultPath) || !baseline?.hash)
        throw new Error("missing draft identity");
      const log: MockRecoveryLog = {
        baseline,
        version: 4,
        relPath,
        kind: isChapterPath(relPath) ? "chapter" : "document",
        content: String(args.content),
        savedAtMs: Date.now(),
        deviceId: state.deviceId,
        deviceName: state.deviceName,
      };
      const key = draftKey(vaultPath, relPath);
      state.recovery[key] = log;
      persistRecovery(state.recovery);
      return JSON.stringify([key, log]);
    },
    clear_recovery(args: MockArgs) {
      if (String(args.vaultPath).startsWith("content://"))
        return checkpoint("clear_recovery", args);
      const vault = String(args.vaultPath);
      const path = String(args.relPath);
      const key = JSON.parse(String(args.token))[0];
      if (
        !belongs(key, vault, path) ||
        (key in state.recovery && JSON.stringify([key, state.recovery[key]]) !== args.token)
      ) {
        throw { code: "conflict", message: "恢复日志已被替换" };
      }
      const existed = key in state.recovery;
      delete state.recovery[key];
      persistRecovery(state.recovery);
      return existed;
    },
  };
  return { commands, selectDraft, openedSaf, archive };
}
export type MockRecovery = ReturnType<typeof createRecovery>;
