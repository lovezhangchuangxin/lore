import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BookSummary, VaultTree } from "@loreapp/host";

import { createVaultState } from "../vault/state";
import { setup, gate } from "./fixtures/setup";
import { TREE, createBridge, committed, flushMicrotasks } from "./fixtures/workbench";

function treeChapter(volume: string, index: number) {
  const name = `第${index + 1}章 故事`;
  return {
    entryKey: (index + 10).toString(16).padStart(64, "0"),
    title: name,
    relPath: `示例书/正文/${volume}/${name}.md`,
    fileName: `${name}.md`,
  };
}

function treeVolume(book: BookSummary, index: number) {
  const found = book.volumes[index];
  if (!found) {
    throw new Error("卷不存在");
  }
  return found;
}

/** A book whose `count` chapters are spread evenly over two volumes. */
function treeWithVolumes(count: number): VaultTree {
  const half = count / 2;
  const volume = (name: string) => ({
    entryKey: "f".repeat(64),
    name,
    relPath: `示例书/正文/${name}`,
    chapters: Array.from({ length: half }, (_, index) => treeChapter(name, index)),
  });
  return {
    ...TREE,
    books: [
      {
        ...TREE.books[0],
        chapters: [],
        volumes: [volume("第一卷 起势"), volume("第二卷 风起")],
      },
    ],
  } as unknown as VaultTree;
}

/** The same book with one more chapter at the end of `volume`. */
function treeWithNewChapter(base: VaultTree, volume: string, title: string): VaultTree {
  const book = base.books[0];
  if (!book) {
    throw new Error("书不存在");
  }
  const created = {
    entryKey: "e".repeat(64),
    title,
    relPath: `示例书/正文/${volume}/${title}.md`,
    fileName: `${title}.md`,
  };
  return {
    ...base,
    books: [
      {
        ...book,
        volumes: book.volumes.map((entry) =>
          entry.name === volume ? { ...entry, chapters: [...entry.chapters, created] } : entry,
        ),
      },
    ],
  } as unknown as VaultTree;
}

describe("workbench tree and import navigation", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("expands only the file's ancestors and moves their state on rename", () => {
    const state = createVaultState();
    const book = TREE.books[0]!;
    function withFolder(name: string): VaultTree {
      const folder = (relPath: string) => ({
        entryKey: "a".repeat(64),
        name,
        relPath,
        directories: [],
        documents: [],
      });
      return {
        ...TREE,
        directories: [folder(name)],
        books: [
          {
            ...book,
            directories: [
              { ...folder("示例书/" + name), directories: [folder("示例书/" + name + "/人物")] },
            ],
          },
        ],
      };
    }
    state.applyTree(withFolder("设定"));
    state.toggleBranch("示例书/正文");
    state.revealAncestors("示例书/设定/人物/林照.md");
    expect(state.isExpanded("设定")).toBe(false);
    expect(state.isExpanded("示例书/正文")).toBe(false);
    expect(state.isExpanded("示例书/设定/人物")).toBe(true);
    state.applyPathChange({ from: "示例书/设定", to: "示例书/新设定" });
    state.applyTree(withFolder("新设定"));
    expect(state.isExpanded("示例书/设定")).toBe(false);
    expect(state.isExpanded("示例书/新设定")).toBe(true);
    expect(state.isExpanded("示例书/新设定/人物")).toBe(true);
    state.applyTree(TREE);
    state.applyTree(withFolder("新设定"));
    expect(state.isExpanded("示例书/新设定")).toBe(false);
    state.revealAncestors("示例书/新设定/人物/林照.md");
    state.applyPathChange({ from: "示例书/新设定", to: null });
    expect(state.isExpanded("示例书/新设定/人物")).toBe(false);
  });

  it("opens the volumes of small books, closes those of large ones and keeps toggles", async () => {
    const context = createBridge({
      scan: async (path) => (path === "/vault" ? treeWithVolumes(120) : treeWithVolumes(4)),
    });
    localStorage.setItem("lore.vaultPath", "/vault");
    const { store } = setup({ host: context });
    store.initialize();
    const onlyBook = () => {
      const book = store.tree.value?.books[0];
      if (!book) {
        throw new Error("书还没有出现在树里");
      }
      return book;
    };
    const isOpen = (index: number) => store.isExpanded(treeVolume(onlyBook(), index).relPath);
    await vi.waitFor(() => {
      expect(onlyBook().volumes).toHaveLength(2);
      expect(store.loading.value).toBe(false);
    });

    // A large book is closed, and so are its volumes.
    expect(store.isExpanded(onlyBook().relPath)).toBe(false);
    expect(isOpen(0)).toBe(false);
    expect(isOpen(1)).toBe(false);
    store.toggleBranch(treeVolume(onlyBook(), 0).relPath);
    expect(isOpen(0)).toBe(true);
    expect(isOpen(1)).toBe(false);

    // A rescan keeps what the user opened.
    context.emitVaultChanged({
      vaultPath: "/vault",
      changes: [{ relPath: "示例书/正文/第一卷 起势/第1章 故事.md", kind: "modified" }],
    });
    await vi.waitFor(() => {
      expect(context.calls.scans.length).toBeGreaterThanOrEqual(2);
    });
    expect(isOpen(0)).toBe(true);
    expect(isOpen(1)).toBe(false);

    // Another vault starts from the defaults: a small book shows its volumes open.
    context.setPicker("/small");
    await store.chooseVault();
    await vi.waitFor(() => {
      expect(store.vaultPath.value).toBe("/small");
      expect(onlyBook().name).toBe("示例书");
      expect(store.loading.value).toBe(false);
    });
    expect(store.isExpanded(onlyBook().relPath)).toBe(true);
    // Both volumes are open: nothing carried over from the other vault, where the
    // second volume was still closed.
    expect(isOpen(0)).toBe(true);
    expect(isOpen(1)).toBe(true);

    // A volume the user closed stays closed when the tree is read again.
    store.toggleBranch(treeVolume(onlyBook(), 0).relPath);
    expect(isOpen(0)).toBe(false);
    const scansBefore = context.calls.scans.length;
    context.emitVaultChanged({
      vaultPath: "/small",
      changes: [{ relPath: "示例书/正文/第二卷 风起/第1章 故事.md", kind: "modified" }],
    });
    await vi.waitFor(() => {
      expect(context.calls.scans.length).toBeGreaterThan(scansBefore);
    });
    expect(isOpen(0)).toBe(false);
    expect(isOpen(1)).toBe(true);
  });

  it("opens the volume a new chapter is created in", async () => {
    // A large book starts with its volumes closed.
    let tree = treeWithVolumes(120);
    const context = createBridge({
      scan: async () => tree,
      createChapter: async (_bookRelPath, title, volume) => {
        if (volume === null) {
          throw new Error("这一步应当指定卷");
        }
        tree = treeWithNewChapter(tree, volume, title);
        return { tree, relPath: `示例书/正文/${volume}/${title}.md` };
      },
    });
    localStorage.setItem("lore.vaultPath", "/vault");
    const { store } = setup({ host: context });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.tree.value?.books[0]?.volumes).toHaveLength(2);
      expect(store.loading.value).toBe(false);
    });
    const book = store.tree.value?.books[0];
    if (!book) {
      throw new Error("书还没有出现在树里");
    }
    expect(store.isExpanded(treeVolume(book, 0).relPath)).toBe(false);

    await expect(store.createChapter("示例书", "第61章 新篇", "第一卷 起势")).resolves.toBe(true);

    const updated = store.tree.value?.books[0];
    if (!updated) {
      throw new Error("书不在树里");
    }
    expect(treeVolume(updated, 0).chapters.map((chapter) => chapter.title)).toContain(
      "第61章 新篇",
    );
    // The volume with the new chapter is open so that its row is in view; the
    // other one is left as it was.
    expect(store.isExpanded(treeVolume(updated, 0).relPath)).toBe(true);
    expect(store.isExpanded(treeVolume(updated, 1).relPath)).toBe(false);
  });

  it("leaves typed text alone when the batch for a chapter it just created arrives", async () => {
    const created = "示例书/正文/新章.md";
    let tree = TREE;
    const context = createBridge({
      scan: async () => tree,
      createChapter: async (_bookRelPath, title, _volume) => {
        context.files.set(created, `# ${title}\n`);
        const book = TREE.books[0];
        if (!book) {
          throw new Error("书不在树里");
        }
        tree = {
          ...TREE,
          books: [
            {
              ...book,
              chapters: [...book.chapters, { title, relPath: created, fileName: `${title}.md` }],
            },
          ],
        } as unknown as VaultTree;
        return { tree, relPath: created };
      },
    });
    localStorage.setItem("lore.vaultPath", "/vault");
    const { store, documents } = setup({ host: context });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.loading.value).toBe(false);
    });

    await store.createChapter("示例书", "新章", null);
    expect(store.activeTab.value?.id).toBe(created);
    // Typing begins before the watcher's report has been through the second scan.
    documents.updateContent(created, "# 新章\n刚打的字");
    // What the watcher reports for a chapter the app created: the file and the
    // directory it landed in.
    context.emitVaultChanged({
      vaultPath: "/vault",
      changes: [
        { relPath: "示例书/正文", kind: "modified" },
        { relPath: created, kind: "modified" },
      ],
    });
    await vi.waitFor(() => {
      expect(context.calls.scans.length).toBe(3);
    });
    await flushMicrotasks();

    // The disk still holds what the tab opened with, so nothing is reloaded and
    // no conflict is raised.
    expect(store.docFor(created)).toBe("# 新章\n刚打的字");
    expect(store.activeTab.value).toMatchObject({ id: created, conflict: false, saveError: null });
  });

  it("does not publish a report while an import is opening or after disposal", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    host.storage.mutate = async () =>
      committed("设定.md", {
        kind: "imported",
        report: {
          sourceEncoding: "UTF-8",
          sourceNewline: "lf",
          sourceBom: false,
          lossy: false,
          chapters: 0,
          volumes: 0,
          isBook: false,
          usedFallback: false,
          warnings: [],
        },
      });
    const read = gate();
    const open = host.storage.open;
    const opening = vi.spyOn(host.storage, "open").mockImplementationOnce(async (...args) => {
      await read.promise;
      return open(...args);
    });
    const importing = store.importDocument("/source/设定.md", null, null);
    await vi.waitFor(() => expect(opening).toHaveBeenCalledOnce());
    expect(store.importReport.value).toBeNull();
    await store.dispose();
    read.release();
    await expect(importing).resolves.toBe(false);
    expect(store.importReport.value).toBeNull();
  });
});
