import type { VaultTree } from "@loreapp/host";
import type { DocumentsService, DocumentsSession } from "@loreapp/kernel";
import type { DocumentsSnapshot } from "@loreapp/mod-api";

import { titleLookup } from "./tree";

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

function readSessions(storage?: SessionStorage): StoredSessions {
  try {
    // Accessing the WebView's localStorage property can itself throw.
    const raw = (storage ?? localStorage).getItem(SESSIONS_STORAGE_KEY);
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
export function createSessionStore(storage?: SessionStorage): SessionStore {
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
        (storage ?? localStorage).setItem(SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
      } catch {
        // Ignore quota and privacy-mode failures.
      }
    },
  };
}

/** Persist only complete tab sets. The kernel owns tab order and activation. */
export function createWorkbenchSessions(documents: DocumentsService) {
  // Read the cache only after the previous runtime has finished releasing it.
  let storage: SessionStore | undefined;
  let suspended = 0;
  let disposed = false;

  function record(snapshot: DocumentsSnapshot): void {
    const path = documents.getVaultPath();
    if (disposed || suspended > 0 || path === null) return;
    (storage ??= createSessionStore()).persist(path, snapshot);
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

  async function restore(tree: VaultTree): Promise<void> {
    const path = documents.getVaultPath();
    if (path === null || disposed) return;
    const stored = (storage ??= createSessionStore()).get(path);
    if (stored?.tabs.length) {
      const titles = titleLookup(tree);
      await deferPersistence(() => documents.restoreSession(stored, (id) => titles.get(id)));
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
