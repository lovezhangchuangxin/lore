import { describe, expect, it } from "vitest";

import type { DocumentsSnapshot } from "@loreapp/mod-api";

import { createSessionStore } from "../sessions";

type Status = DocumentsSnapshot["tabs"][number];

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string): string | null => data.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      data.set(key, value);
    },
  };
}

function snapshot(
  tabs: string[],
  activeId: string | null = tabs.at(-1) ?? null,
): DocumentsSnapshot {
  return {
    tabs: tabs.map((id) => ({ id }) as unknown as Status),
    activeId,
    revision: 0,
  };
}

describe("createSessionStore", () => {
  it("stores the open tabs per vault and reads them back", () => {
    const storage = memoryStorage();
    const sessions = createSessionStore(storage);
    sessions.persist("/a", snapshot(["a/1.md", "a/2.md"], "a/1.md"));
    sessions.persist("/b", snapshot(["b/1.md"]));
    expect(sessions.get("/a")).toEqual({ tabs: ["a/1.md", "a/2.md"], activeId: "a/1.md" });
    expect(sessions.get("/b")).toEqual({ tabs: ["b/1.md"], activeId: "b/1.md" });
    expect(sessions.get("/c")).toBeUndefined();
    // A new store reads what was persisted, as after restarting the app.
    expect(createSessionStore(storage).get("/a")).toEqual({
      tabs: ["a/1.md", "a/2.md"],
      activeId: "a/1.md",
    });
  });

  it("keeps the session of the vault being left", () => {
    // Switching vaults: the kernel drops every document while no vault is attached.
    const sessions = createSessionStore(memoryStorage());
    sessions.persist("/a", snapshot(["a/1.md"]));
    sessions.persist(null, snapshot([]));
    expect(sessions.get("/a")).toEqual({ tabs: ["a/1.md"], activeId: "a/1.md" });
  });

  it("clears a session only when its last tab closes", () => {
    const sessions = createSessionStore(memoryStorage());
    sessions.persist("/a", snapshot(["a/1.md"]));
    sessions.persist("/a", snapshot([]));
    expect(sessions.get("/a")).toBeUndefined();
  });

  it("writes only when the tab set or the active tab changes", () => {
    const storage = memoryStorage();
    const writes: string[] = [];
    const setItem = storage.setItem;
    storage.setItem = (key, value) => {
      writes.push(value);
      setItem(key, value);
    };
    const sessions = createSessionStore(storage);
    sessions.persist("/a", snapshot(["a/1.md"]));
    // Status syncs publish new snapshots many times a second while typing.
    sessions.persist("/a", { ...snapshot(["a/1.md"]), revision: 7 });
    sessions.persist("/a", snapshot(["a/1.md", "a/2.md"]));
    sessions.persist("/a", snapshot(["a/1.md", "a/2.md"], "a/1.md"));
    expect(writes).toHaveLength(3);
  });

  it("ignores stored data that is not a map of sessions", () => {
    const corrupt = [
      "null",
      "42",
      '"x"',
      "[1,2]",
      "{",
      JSON.stringify({ "/a": null }),
      ...[
        { tabs: [42], activeId: null },
        { tabs: ["../other.md"], activeId: null },
        { tabs: ["doc.md"], activeId: "other.md" },
        { tabs: ["doc.md"], activeId: null, future: 1 },
        { tabs: ["doc.md", "doc.md"], activeId: null },
      ].map((value) => JSON.stringify({ "/a": value })),
    ];
    for (const raw of corrupt) {
      const storage = memoryStorage();
      storage.setItem("lore.sessions", raw);
      const sessions = createSessionStore(storage);
      expect(sessions.get("/a")).toBeUndefined();
      expect(() => sessions.persist("/a", snapshot(["a/1.md"]))).not.toThrow();
      expect(sessions.get("/a")).toEqual({ tabs: ["a/1.md"], activeId: "a/1.md" });
      expect(storage.getItem("lore.sessions")).toBe(raw);
    }
  });

  it("rechecks the on-disk cache and preserves other writers and unknown records", () => {
    const storage = memoryStorage();
    const first = createSessionStore(storage);
    const second = createSessionStore(storage);
    first.persist("/a", snapshot(["a.md"]));
    second.persist("/b", snapshot(["b.md"]));
    expect(createSessionStore(storage).get("/a")?.tabs).toEqual(["a.md"]);
    storage.setItem("lore.sessions", "broken");
    first.persist("/a", snapshot(["c.md"]));
    expect(storage.getItem("lore.sessions")).toBe("broken");
  });

  it("keeps working when the storage rejects writes", () => {
    const sessions = createSessionStore({
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    expect(() => sessions.persist("/a", snapshot(["a/1.md"]))).not.toThrow();
    expect(sessions.get("/a")).toEqual({ tabs: ["a/1.md"], activeId: "a/1.md" });
  });
});
