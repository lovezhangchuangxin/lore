import type { DocumentId, DocumentsSnapshot } from "@loreapp/mod-api";

const SESSIONS_STORAGE_KEY = "lore.sessions";

/** Open tabs of one vault. */
export interface StoredSession {
  readonly tabs: readonly DocumentId[];
  readonly activeId: DocumentId | null;
}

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

function readSessions(storage: SessionStorage): StoredSessions {
  try {
    const raw = storage.getItem(SESSIONS_STORAGE_KEY);
    const parsed: unknown = raw === null ? {} : JSON.parse(raw);
    // Corrupt or foreign data is ignored instead of failing every publish.
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as StoredSessions)
      : {};
  } catch {
    return {};
  }
}

function entryOf(snapshot: DocumentsSnapshot): StoredSession | undefined {
  if (snapshot.tabs.length === 0) {
    return undefined;
  }
  return { tabs: snapshot.tabs.map((tab) => tab.id), activeId: snapshot.activeId };
}

/** Keeps the open tabs of every vault in `localStorage`, keyed by vault path. */
export function createSessionStore(storage: SessionStorage = localStorage): SessionStore {
  const sessions = readSessions(storage);
  return {
    get(vaultPath) {
      const stored = sessions[vaultPath];
      return stored !== undefined && stored !== null && Array.isArray(stored.tabs)
        ? stored
        : undefined;
    },
    persist(vaultPath, snapshot) {
      if (vaultPath === null) {
        return;
      }
      const entry = entryOf(snapshot);
      // Snapshots arrive many times a second while typing; the session only
      // changes when the tab set or the active tab does.
      if (JSON.stringify(entry) === JSON.stringify(sessions[vaultPath])) {
        return;
      }
      if (entry === undefined) {
        delete sessions[vaultPath];
      } else {
        sessions[vaultPath] = entry;
      }
      // Persisting the session is best-effort.
      try {
        storage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
      } catch {
        // Ignore quota and privacy-mode failures.
      }
    },
  };
}
