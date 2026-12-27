import type { PendingRename, VaultTree } from "@loreapp/host";
import type { DocumentsService, DocumentsSession } from "@loreapp/kernel";
import type { DocumentsSnapshot } from "@loreapp/mod-api";

import { pathAffected, titleLookup } from "../tree";

const VAULT_STORAGE_KEY = "lore.vaultPath";
const SESSIONS_STORAGE_KEY = "lore.sessions";

export type StoredSession = DocumentsSession;

/** Open tabs per vault, so switching between vaults restores each one's session. */
type StoredSessions = Record<string, StoredSession>;

type SessionStorage = Pick<Storage, "getItem" | "setItem">;

export interface SessionStore {
  /** The stored session of a vault, or `undefined`. */
  get(vaultPath: string): StoredSession | undefined;
  /**
   * Record the session of `vaultPath` from an open-document snapshot, or clear
   * it when no tab is left. Does nothing without a vault: while switching
   * vaults the kernel publishes an empty snapshot that belongs to no vault,
   * and it must not erase the session of the vault just left.
   */
  persist(vaultPath: string | null, snapshot: DocumentsSnapshot): void;
}

function isSession(value: unknown): value is StoredSession {
  if (!value || typeof value !== "object" || !("tabs" in value) || !("activeId" in value))
    return false;
  const { tabs, activeId } = value;
  return (
    Object.keys(value).length === 2 &&
    Array.isArray(tabs) &&
    tabs.every(
      (id: unknown) =>
        typeof id === "string" &&
        id
          .split("/")
          .every(
            (part) =>
              !!part && !part.startsWith(".") && !part.includes("\\") && !/\p{Cc}/u.test(part),
          ),
    ) &&
    new Set(tabs).size === tabs.length &&
    (activeId === null || tabs.includes(activeId))
  );
}

function readSessions(
  storage: SessionStorage | undefined,
  report: () => void,
): StoredSessions | null {
  let raw: string | null;
  try {
    raw = (storage ?? localStorage).getItem(SESSIONS_STORAGE_KEY);
  } catch {
    return null;
  }
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Object.entries(parsed).every(([key, value]) => key.length > 0 && isSession(value))
    ) {
      return parsed as StoredSessions;
    }
  } catch {
    // A parse failure must not turn a damaged cache into an empty writable one.
  }
  report();
  return null;
}

function entryOf(snapshot: DocumentsSnapshot): StoredSession | undefined {
  if (snapshot.tabs.length === 0) {
    return undefined;
  }
  return { tabs: snapshot.tabs.map((tab) => tab.id), activeId: snapshot.activeId };
}

/** Keeps the open tabs of every vault in `localStorage`, keyed by vault path. */
export function createSessionStore(storage?: SessionStorage, onInvalid?: () => void): SessionStore {
  let reported = false;
  const invalid = () => {
    if (!reported) onInvalid?.();
    reported = true;
  };
  const initial = readSessions(storage, invalid);
  const sessions = new Map(Object.entries(initial ?? {}));
  return {
    get(vaultPath) {
      return sessions.get(vaultPath);
    },
    persist(vaultPath, snapshot) {
      if (vaultPath === null) {
        return;
      }
      const entry = entryOf(snapshot);
      // Snapshots arrive many times a second while typing; the session only
      // changes when the tab set or the active tab does.
      if (JSON.stringify(entry) === JSON.stringify(sessions.get(vaultPath))) {
        return;
      }
      if (entry === undefined) sessions.delete(vaultPath);
      else sessions.set(vaultPath, entry);
      if (!initial || reported) return;
      // Another window may have saved a different vault since the last tab
      // change. Merge only this vault, after checking the current format.
      const current = readSessions(storage, invalid);
      if (!current) return;
      const next = { ...current, [vaultPath]: entry };
      try {
        (storage ?? localStorage).setItem(SESSIONS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore quota and privacy-mode failures.
      }
    },
  };
}

/** Persist only complete tab sets. The kernel owns tab order and activation. */
export function createWorkbenchSessions(documents: DocumentsService, onInvalid?: () => void) {
  // Read the cache only after the previous runtime has finished releasing it.
  let storage: SessionStore | undefined;
  let suspended = 0;
  let disposed = false;

  function record(snapshot: DocumentsSnapshot): void {
    const path = documents.getVaultPath();
    if (disposed || suspended > 0 || path === null) return;
    (storage ??= createSessionStore(undefined, onInvalid)).persist(path, snapshot);
  }

  async function deferPersistence<T>(action: () => Promise<T>): Promise<T> {
    suspended++;
    try {
      return await action();
    } finally {
      suspended--;
      record(documents.snapshot());
    }
  }

  async function restore(tree: VaultTree, plan?: PendingRename | null): Promise<void> {
    const path = documents.getVaultPath();
    if (path === null || disposed) return;
    const stored = (storage ??= createSessionStore(undefined, onInvalid)).get(path);
    if (stored?.tabs.length) {
      const titles = titleLookup(tree);
      // Reopening either side would itself prevent the pending plan from
      // being reconciled. Unrelated tabs are safe to restore.
      const affected = [plan?.from, plan?.to]
        .filter((p): p is string => !!p)
        .map((p) => p.normalize().toLowerCase());
      await deferPersistence(() =>
        documents.restoreSession(stored, (id) =>
          affected.some((p) => pathAffected(id.normalize().toLowerCase(), p))
            ? undefined
            : titles.get(id),
        ),
      );
    }
    if (disposed || documents.getVaultPath() !== path) return;
    try {
      localStorage.setItem(VAULT_STORAGE_KEY, path);
    } catch {
      // The vault can still be used without a remembered path.
    }
  }

  return {
    lastVaultPath(): string | null {
      try {
        return localStorage.getItem(VAULT_STORAGE_KEY);
      } catch {
        return null;
      }
    },
    record,
    restore,
    deferPersistence,
    dispose() {
      disposed = true;
    },
  };
}

export type WorkbenchSessions = ReturnType<typeof createWorkbenchSessions>;
