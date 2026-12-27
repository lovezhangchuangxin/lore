import {
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { VaultMutation } from "@loreapp/host";

import {
  chapter,
  draft,
  dropReply,
  fixedTime,
  injectCleanupWarning,
  original,
  replaceAtFixedTime,
  snapshot,
  sourceText,
  start,
  warning,
  writeDraft,
} from "./workbench-ipc";

type Fixture = Awaited<ReturnType<typeof start>>;

interface Change {
  name: string;
  open?: string;
  target: string;
  content?: string;
  action: (fixture: Fixture) => Promise<boolean>;
}

// Manuscript structural writes share this acceptance matrix. Draft discard
// requires a changed/orphan draft and is covered by draft-persistence tests.
const scenarios: Record<Exclude<VaultMutation["kind"], "discardDraft">, Omit<Change, "name">> = {
  createBook: { target: "新书", action: ({ store }) => store.createBook("新书") },
  createVolume: {
    target: "样书/正文/新卷",
    action: ({ store }) => store.createVolume("样书", "新卷"),
  },
  createChapter: {
    target: "样书/正文/新章.md",
    content: "# 新章\n",
    action: ({ store }) => store.createChapter("样书", "新章", null),
  },
  createDirectory: {
    target: "设定",
    action: ({ store }) => store.createDirectory(null, "设定"),
  },
  createDocument: {
    target: "笔记.md",
    content: "",
    action: ({ store }) => store.createDocument(null, "笔记"),
  },
  importBook: {
    target: "新书",
    action: ({ store, source }) => store.importBook(source, "新书"),
  },
  importDocument: {
    target: "来稿.md",
    content: "第1章 来信\n第二段。",
    action: ({ store, source }) => store.importDocument(source, null, null),
  },
  rename: {
    open: original,
    target: "新稿.md",
    content: "第一份正文。",
    action: async ({ store }) => {
      const prepared = await store.prepareEntry(original, "rename");
      return prepared ? prepared.apply("新稿") : false;
    },
  },
  retitle: {
    open: chapter,
    target: chapter,
    content: "# 新标题\n正文。\n",
    action: async ({ store }) => {
      const prepared = await store.prepareEntry(chapter, "retitle");
      return prepared ? prepared.apply("新标题") : false;
    },
  },
  delete: {
    open: original,
    target: original,
    action: async ({ store }) => {
      const prepared = await store.prepareEntry(original, "delete");
      return prepared ? prepared.apply() : false;
    },
  },
  saveDraftAs: {
    target: "抢救稿.md",
    content: draft,
    action: async ({ store }) => {
      const { entries } = await store.listDrafts();
      expect(entries).toMatchObject([{ relPath: original, state: "matching" }]);
      return store.saveDraftAs(entries[0]!.id, "抢救稿");
    },
  },
  saveDocumentAs: {
    target: "独立副本.md",
    content: "第一份正文。",
    action: ({ store }) => store.saveAsTab(original, "独立副本"),
  },
};
const changes = Object.entries(scenarios).map(([name, spec]) => ({ name, ...spec }));

async function prepare(change: Change) {
  let fixture: Fixture;
  if (change.name === "saveDraftAs") {
    const prior = await writeDraft(original);
    vi.useRealTimers();
    fixture = { ...prior, ...(await prior.attach()) };
    fixture.store.dismissRecovery(original);
    await fixture.docs.close(original);
  } else fixture = await start();
  if (change.open || change.name === "saveDocumentAs")
    expect(await fixture.store.openEntry(change.open ?? original, change.open ?? original)).toBe(
      true,
    );
  fixture.trace.length = 0;
  return fixture;
}

function checkDisk(change: Change, { root, source, read }: Fixture) {
  const target = join(root, change.target);
  expect(readFileSync(source)).toEqual(Buffer.from(sourceText));
  if (change.name === "delete" || change.name === "rename") {
    expect(existsSync(join(root, original))).toBe(false);
  }
  if (change.name === "delete") return;
  if (change.content !== undefined) expect(read(change.target)).toBe(change.content);
  else expect(statSync(target).isDirectory()).toBe(true);
  if (change.target === "新书") {
    expect(JSON.parse(read("新书/.lore/book.json"))).toMatchObject({ title: "新书" });
    expect(statSync(join(target, "正文")).isDirectory()).toBe(true);
  }
  if (change.name === "importBook")
    expect(read("新书/正文/第1章 来信.md")).toBe("# 第1章 来信\n第二段。\n");
}

async function rescanOnly({ store, root, data, writes, trace }: Fixture) {
  const before = snapshot(root);
  const oldRecords = snapshot(data);
  const tree = store.tree.value;
  const scans = trace.filter((cmd) => cmd === "scan_vault").length;
  store.rescanVault();
  await vi.waitFor(() => expect(store.tree.value).not.toBe(tree));
  expect(trace.filter((cmd) => cmd === "scan_vault")).toHaveLength(scans + 1);
  expect(writes()).toEqual(["mutate_vault"]);
  expect(snapshot(root)).toEqual(before);
  expect(snapshot(data)).toEqual(oldRecords);
}

// Trigger a real scan failure independently of platform and user privileges.
function failScan({ root, hooks }: Fixture) {
  hooks.set("scan_vault", (run) => {
    renameSync(root, root + "-offline");
    try {
      return run();
    } finally {
      renameSync(root + "-offline", root);
    }
  });
}

describe.each(changes)("workbench → Rust · $name", (change) => {
  it("leaves the original bytes alone on a refused write and never asks for a refresh", async () => {
    const fixture = await prepare(change);
    const { root, store, data, source, trace, writes } = fixture;
    const target = join(root, change.target);
    if (change.name === "delete") {
      // Relocate the entry after the confirmation captured its source proof.
      fixture.hooks.set("mutate_vault", (run) => {
        const elsewhere = join(root, "外部已移走.md");
        renameSync(target, elsewhere);
        try {
          return run();
        } finally {
          renameSync(elsewhere, target);
        }
      });
    } else writeFileSync(target, "要保留的外部原件。\r\n");
    const before = snapshot(root);
    const previous = snapshot(data);
    // Explicit names must fail on collision. Automatic import is tested separately.
    const ok =
      change.name === "importDocument"
        ? await store.importDocument(source, null, "来稿")
        : await change.action(fixture);
    expect(ok).toBe(false);
    expect(store.operationUncertain.value).toBe(false);
    expect(store.errorMessage.value).toMatch(/失败|核对/);
    // A retitle cannot even prepare after the reviewed chapter changed.
    expect(writes()).toEqual(change.name === "retitle" ? [] : ["mutate_vault"]);
    expect(trace).not.toContain("scan_vault");
    expect(snapshot(root)).toEqual(before);
    expect(snapshot(data)).toEqual(previous);
    expect(readFileSync(source)).toEqual(Buffer.from(sourceText));
  });

  it.each([false, true])(
    "keeps the commit and report (root unavailable on refresh: %s)",
    async (unavailable) => {
      const fixture = await prepare(change);
      const { store, trace, writes } = fixture;
      if (unavailable) failScan(fixture);
      expect(await change.action(fixture)).toBe(true);
      expect(store.operationUncertain.value).toBe(false);
      expect(writes()).toEqual(["mutate_vault"]);
      expect(trace.filter((cmd) => cmd === "scan_vault")).toHaveLength(1);
      if (unavailable) expect(store.errorMessage.value).toMatch(/已完成.*刷新/);
      else expect(store.errorMessage.value).toBeNull();
      checkDisk(change, fixture);
      if (change.name.startsWith("import")) {
        expect(store.importReport.value).toMatchObject({
          sourceNewline: "crlf",
          chapters: 1,
          isBook: change.name === "importBook",
        });
      }
      if (change.content !== undefined) {
        expect(store.activeId.value).toBe(change.target);
        expect(store.docFor(change.target)).toBe(change.content);
      }
      if (change.name === "rename" || change.name === "delete")
        expect(store.pathChange.value).toEqual({
          from: original,
          to: change.name === "rename" ? change.target : null,
        });
      if (unavailable) await rescanOnly(fixture);
    },
  );

  it("does not guess a path or replay after losing a successful receipt", async () => {
    const fixture = await prepare(change);
    const { store, hooks, trace, writes } = fixture;
    hooks.set("mutate_vault", dropReply);
    expect(await change.action(fixture)).toBe(false);
    checkDisk(change, fixture);
    expect(writes()).toEqual(["mutate_vault"]);
    expect(store.operationUncertain.value).toBe(true);
    expect(store.errorMessage.value).toContain("核对");
    if (change.name === "saveDocumentAs") expect(store.needsReview.value).toContain("另存为文档");
    expect(store.lastCreatedPath.value).toBeNull();
    expect(store.pathChange.value).toBeNull();
    expect(store.tabs.value.map((tab) => tab.id)).toEqual(
      change.name === "saveDocumentAs" ? [original] : [],
    );
    expect(trace).not.toContain("open_file");
    expect(await change.action(fixture)).toBe(false);
    expect(writes()).toEqual(["mutate_vault"]);
    expect(store.operationUncertain.value).toBe(true);
    await rescanOnly(fixture);
  });
});

it.each([
  { situation: "a missing effect", value: { relPath: "来稿.md", warning: null } },
  {
    situation: "an effect for a different operation",
    value: { relPath: "来稿.md", effect: { kind: "created" }, warning: null },
  },
])("does not accept a committed import with $situation", async ({ value }) => {
  const { store, source, hooks, writes, read, trace } = await start();
  hooks.set("mutate_vault", (run) => {
    const response = run() as object;
    return { ...response, result: { status: "committed", value } };
  });
  expect(await store.importDocument(source, null, null)).toBe(false);
  expect(store.operationUncertain.value).toBe(true);
  expect(store.lastCreatedPath.value).toBeNull();
  expect(store.importReport.value).toBeNull();
  expect(trace).not.toContain("open_file");
  expect(writes()).toEqual(["mutate_vault"]);
  expect(read("来稿.md")).toBe("第1章 来信\n第二段。");
});

it("keeps the import even if the new tab can no longer be opened", async () => {
  const fixture = await start();
  const { store, hooks, root, source, read } = fixture;
  hooks.set("open_file", (run) => {
    renameSync(join(root, "来稿.md"), join(root, "外部已移走.md"));
    return run();
  });
  expect(await store.importDocument(source, null, null)).toBe(true);
  expect(store.operationUncertain.value).toBe(false);
  expect(store.errorMessage.value).toContain("打开");
  expect(store.lastCreatedPath.value).toBe("来稿.md");
  expect(store.importReport.value?.isBook).toBe(false);
  expect(read("外部已移走.md")).toBe("第1章 来信\n第二段。");
  await rescanOnly(fixture);
});

it("reports both cleanup and scan faults after a confirmed delete", async () => {
  const fixture = await start();
  const { store, hooks, root } = fixture;
  hooks.set("mutate_vault", injectCleanupWarning);
  failScan(fixture);
  const prepared = await store.prepareEntry(original, "delete");
  expect(prepared).not.toBeNull();
  expect(await prepared!.apply()).toBe(true);
  expect(store.errorMessage.value).toContain(warning);
  expect(store.errorMessage.value).toContain("刷新");
  expect(store.operationUncertain.value).toBe(false);
  expect(existsSync(join(root, original))).toBe(false);
  await rescanOnly(fixture);
});

it("does not reissue a pending import or apply a late result to the next workbench", async () => {
  const { store, source, root, other, holdReply, writes, close, attach } = await start();
  const gate = holdReply("mutate_vault");
  const pending = store.importDocument(source, null, null);
  await gate.ready;
  expect(await store.importDocument(source, null, null)).toBe(false);
  await close();
  const next = await attach(other);
  gate.resume();
  expect(await pending).toBe(false);
  expect(writes()).toEqual(["mutate_vault"]);
  expect(existsSync(join(root, "来稿.md"))).toBe(true);
  expect(next.store.tree.value?.documents.map((doc) => doc.relPath)).toEqual([original]);
  expect(next.store.lastCreatedPath.value).toBeNull();
  expect(next.store.importReport.value).toBeNull();
  expect(next.store.errorMessage.value).toBeNull();
});

it.each(["open", "loading"])(
  "keeps a deleted %s tab reserved while the host chooses a name",
  async (phase) => {
    const { store, source, root, holdReply, read } = await start();
    const rel = "来稿.md";
    writeFileSync(join(root, rel), "最初打开的正文。");
    const gate = holdReply("open_file");
    const opening = store.openEntry(rel, rel);
    await gate.ready;
    if (phase === "open") {
      gate.resume();
      expect(await opening).toBe(true);
    }
    unlinkSync(join(root, rel));
    expect(await store.createDocument(null, " 来稿 ")).toBe(false);
    expect(await store.importDocument(source, null, "来稿")).toBe(false);
    const prepared = await store.prepareEntry(original, "rename");
    expect(prepared).not.toBeNull();
    expect(await prepared!.apply("来稿.md")).toBe(false);
    expect(await store.importDocument(source, null, null)).toBe(true);
    gate.resume();
    expect(await opening).toBe(true);
    expect(store.docFor(rel)).toBe("最初打开的正文。");
    expect(store.activeId.value).toBe("来稿 (2).md");
    expect(store.docFor("来稿 (2).md")).toBe("第1章 来信\n第二段。");
    expect(read(original)).toBe("第一份正文。");
    expect(existsSync(join(root, rel))).toBe(false);
  },
);

it("forbids attaching an editor between name selection and the receipt", async () => {
  const { store, source, holdReply, trace, writes, read } = await start();
  const gate = holdReply("mutate_vault");
  const pending = store.importDocument(source, null, null);
  await gate.ready;
  expect(read("来稿.md")).toBe("第1章 来信\n第二段。");
  expect(await store.openEntry("来稿.md", "提前打开")).toBe(false);
  expect(trace).not.toContain("open_file");
  gate.resume();
  expect(await pending).toBe(true);
  expect(store.activeId.value).toBe("来稿.md");
  expect(trace.filter((command) => command === "open_file")).toHaveLength(1);
  expect(writes()).toEqual(["mutate_vault"]);
});

it("retains a lost import across restart and a failed review without replaying it", async () => {
  const fixture = await start();
  const { store, hooks, source, close, attach, root, read, other, writes } = fixture;
  hooks.set("mutate_vault", dropReply);
  expect(await store.importDocument(source, null, null)).toBe(false);
  expect(store.operationUncertain.value).toBe(true);
  await close();
  const fresh = await attach(other);
  expect(fresh.store.operationUncertain.value).toBe(false);
  await fresh.close();
  const next = await attach();
  expect(next.store.operationUncertain.value).toBe(true);
  expect(next.store.needsReview.value).toContain("导入文档");
  const before = snapshot(root);
  expect(await next.store.importDocument(source, null, null)).toBe(false);
  failScan(fixture);
  expect(await next.store.acknowledgeUncertain()).toBe(false);
  expect(next.store.operationUncertain.value).toBe(true);
  expect(await next.store.importDocument(source, null, null)).toBe(false);
  expect(await next.store.acknowledgeUncertain()).toBe(true);
  expect(next.store.operationUncertain.value).toBe(false);
  await next.close();
  expect((await attach()).store.operationUncertain.value).toBe(false);
  expect(read("来稿.md")).toBe("第1章 来信\n第二段。");
  expect(snapshot(root)).toEqual(before);
  expect(writes()).toEqual(["mutate_vault"]);
});

it("does not consume an unknown reminder or turn it into write permission", async () => {
  const { store, bridge, root, close, attach, writes } = await start();
  expect(store.operationUncertain.value).toBe(false);
  const { vaultId } = await bridge.registerVault(root);
  await close();
  const key = "lore.write-review." + vaultId;
  const unknown = "999:未知格式";
  localStorage.setItem(key, unknown);
  const next = await attach();
  expect(next.store.needsReview.value).toContain("无法识别");
  expect(await next.store.acknowledgeUncertain()).toBe(false);
  expect(await next.store.prepareEntry(original, "delete")).toBeNull();
  expect(next.store.operationUncertain.value).toBe(true);
  expect(localStorage.getItem(key)).toBe(unknown);
  expect(writes()).toEqual([]);
});

it("does not acknowledge a newer operation that replaced the one under review", async () => {
  const { store, hooks, bridge, root, holdReply, writes } = await start();
  const { vaultId } = await bridge.registerVault(root);
  const key = "lore.write-review." + vaultId;
  hooks.set("mutate_vault", dropReply);
  expect(await store.createDirectory(null, "设定")).toBe(false);
  expect(localStorage.getItem(key)).toContain("新建目录");
  const gate = holdReply("scan_vault");
  const pending = store.acknowledgeUncertain();
  await gate.ready;
  const later = "1:" + "a".repeat(32) + ":删除";
  localStorage.setItem(key, later);
  gate.resume();
  expect(await pending).toBe(false);
  expect(localStorage.getItem(key)).toBe(later);
  expect(store.operationUncertain.value).toBe(true);
  expect(store.needsReview.value).toContain("删除");
  expect(await store.prepareEntry(original, "delete")).toBeNull();
  expect(writes()).toEqual(["mutate_vault"]);
});

describe.each(["rename", "delete", "retitle"] as const)("preparing %s", (action) => {
  const rel = action === "retitle" ? chapter : original;
  const edit = "# 原章\n确认前刚刚提交的汉字。\n";

  it("saves input before capturing evidence, even during status debounce, and consumes it once", async () => {
    const { store, docs, read, trace, writes } = await start();
    vi.useFakeTimers();
    expect(await store.openEntry(rel, rel)).toBe(true);
    docs.updateContent(rel, edit);
    const prepared = await store.prepareEntry(rel, action);
    expect(prepared).not.toBeNull();
    expect(read(rel)).toBe(edit);
    expect(writes()).toEqual(["save_file"]);
    if (action !== "retitle")
      expect(trace.indexOf("source_token")).toBeGreaterThan(trace.indexOf("save_file"));
    expect(await prepared!.apply("新名")).toBe(true);
    expect(await prepared!.apply("再提交")).toBe(false);
    expect(writes()).toEqual(["save_file", "mutate_vault"]);
    if (action === "retitle") expect(read(rel)).toBe(edit.replace("原章", "新名"));
    if (action === "rename") expect(read("新名.md")).toBe(edit);
  });

  it("preserves edits made while the confirmation was pending", async () => {
    const { store, docs, read, root } = await start();
    vi.useFakeTimers();
    expect(await store.openEntry(rel, rel)).toBe(true);
    const prepared = await store.prepareEntry(rel, action);
    expect(prepared).not.toBeNull();
    docs.updateContent(rel, edit);
    await vi.advanceTimersByTimeAsync(200);
    expect(await prepared!.apply("新名")).toBe(false);
    expect(read(rel)).toBe(edit);
    expect(store.docFor(rel)).toBe(edit);
    expect(store.pathChange.value).toBeNull();
    expect(existsSync(join(root, "新名.md"))).toBe(false);
    expect(store.errorMessage.value).toBeTruthy();
  });
});

it("binds a retitle to the reviewed chapter while the editor is closed", async () => {
  const { store, root, read, trace } = await start();
  const prepared = await store.prepareEntry(chapter, "retitle");
  expect(prepared).not.toBeNull();
  const revised = "# 新的标题\n外部修改。\n";
  writeFileSync(join(root, chapter), revised);
  expect(await prepared!.apply("改标题")).toBe(false);
  expect(await prepared!.apply("再试一次")).toBe(false);
  expect(trace.filter((cmd) => cmd === "open_file")).toHaveLength(1);
  expect(read(chapter)).toBe(revised);
  expect(store.errorMessage.value).toBeTruthy();
});

describe.each(["rename", "delete"] as const)("confirmed %s source", (action) => {
  it("waits for draft cleanup before taking the source snapshot", async () => {
    const { store, docs, holdDispatch, trace, writes } = await start();
    vi.useFakeTimers();
    expect(await store.openEntry(original, original)).toBe(true);
    docs.updateContent(original, draft);
    await vi.advanceTimersByTimeAsync(500);
    expect(trace).toContain("write_recovery");
    const gate = holdDispatch("clear_recovery");
    const pending = store.prepareEntry(original, action);
    await gate.ready;
    await vi.advanceTimersByTimeAsync(0);
    const beforeClear = trace.slice();
    gate.resume();
    const prepared = await pending;
    expect(prepared).not.toBeNull();
    expect(beforeClear).not.toContain("source_token");
    expect(await prepared!.apply("新名")).toBe(true);
    expect(writes()).toEqual(["save_file", "mutate_vault"]);
    expect((await store.listDrafts()).entries).toEqual([]);
  });

  it.each([original, "样书"])(
    "protects a replacement of a still-open editor under %s before preparing",
    async (source) => {
      const { store, root, read } = await start();
      const rel = source === original ? original : chapter;
      const body = read(rel);
      expect(await store.openEntry(rel, rel)).toBe(true);
      const replaced = "替代的其他人稿件。";
      writeFileSync(join(root, rel), replaced);
      expect(store.docFor(rel)).toBe(body);
      const before = snapshot(root);
      const prepared = await store.prepareEntry(source, action);
      if (prepared) await prepared.apply("改名");
      expect(snapshot(root)).toEqual(before);
      expect(store.errorMessage.value).toBeTruthy();
      expect(store.pathChange.value).toBeNull();
    },
  );

  it("does not recapture a modified draft when the user retries the confirmation", async () => {
    const { attach, file, bytes, root, data, trace } = await writeDraft(original);
    const { store } = await attach();
    store.dismissRecovery(original);
    const prepared = await store.prepareEntry(original, action);
    expect(prepared).not.toBeNull();
    const changed = { ...JSON.parse(bytes.toString()), content: "另一台设备写入的内容。" };
    writeFileSync(file, JSON.stringify(changed));
    const before = snapshot(root);
    const previous = snapshot(data);
    for (const name of ["改名", "再改名"]) {
      expect(await prepared!.apply(name)).toBe(false);
      expect(store.errorMessage.value).toContain("核对");
      expect(store.pathChange.value).toBeNull();
      expect(snapshot(root)).toEqual(before);
      expect(snapshot(data)).toEqual(previous);
    }
    expect(trace.filter((cmd) => cmd === "source_token")).toHaveLength(1);
    expect(trace).not.toContain("clear_recovery");
  });

  it.each([original, "样书"])(
    "rejects replacing a file in %s even when the name and mtime match",
    async (source) => {
      const { store, root, data, trace, read } = await start();
      const rel = source === original ? original : chapter;
      utimesSync(join(root, rel), fixedTime, fixedTime);
      const prepared = await store.prepareEntry(source, action);
      expect(prepared).not.toBeNull();
      expect(trace).toContain("source_token");
      const external = replaceAtFixedTime(root, rel);
      const before = snapshot(root);
      const oldRecords = snapshot(data);
      expect(await prepared!.apply("改名")).toBe(false);
      expect(store.operationUncertain.value).toBe(false);
      expect(store.errorMessage.value).toBeTruthy();
      expect(store.pathChange.value).toBeNull();
      expect(snapshot(root)).toEqual(before);
      expect(snapshot(data)).toEqual(oldRecords);
      expect(read(rel)).toBe(external);
      expect(trace).not.toContain("clear_recovery");
    },
  );

  it("does not apply an earlier confirmation to another attachment with the same path", async () => {
    const { store, root, other, bridge, writes } = await start();
    const prepared = await store.prepareEntry(original, action);
    expect(prepared).not.toBeNull();
    const before = snapshot(root);
    const second = snapshot(other);
    for (const path of [other, root]) {
      bridge.pickVaultFolder = async () => path;
      await store.chooseVault();
      expect(store.vaultPath.value).toBe(path);
    }
    expect(await prepared!.apply("改名")).toBe(false);
    expect(snapshot(root)).toEqual(before);
    expect(snapshot(other)).toEqual(second);
    expect(writes()).toEqual([]);
  });
});

it("restores a lost save-as review hint and keeps the source tab and draft intact", async () => {
  const { store, docs, hooks, root, read, close, attach, writes, trace } = await start();
  expect(await store.openEntry(original, original)).toBe(true);
  docs.updateContent(original, "冲突中的本地正文");
  trace.length = 0;
  hooks.set("mutate_vault", dropReply);
  expect(await store.saveAsTab(original, "独立副本")).toBe(false);
  expect(store.operationUncertain.value).toBe(true);
  expect(store.needsReview.value).toContain("另存为文档");
  expect(store.activeId.value).toBe(original);
  expect(store.docFor(original)).toBe("冲突中的本地正文");
  expect(read("独立副本.md")).toBe("冲突中的本地正文");
  expect(trace).not.toContain("open_file");
  await vi.waitFor(async () => {
    expect((await store.listDrafts()).entries.length).toBeGreaterThan(0);
  });
  await close();
  const next = await attach();
  expect(next.store.operationUncertain.value).toBe(true);
  expect(next.store.needsReview.value).toContain("另存为文档");
  const prepared = await next.store.prepareEntry(original, "delete");
  expect(prepared).toBeNull();
  expect(next.store.errorMessage.value).toContain("上次另存为文档");
  expect(await next.store.createDocument(null, "核对前")).toBe(false);
  expect(await next.store.acknowledgeUncertain()).toBe(true);
  expect(next.store.operationUncertain.value).toBe(false);
  expect(await next.store.createDocument(null, "核对后")).toBe(true);
  expect(read("核对后.md")).toBe("");
  expect(read("独立副本.md")).toBe("冲突中的本地正文");
  expect(existsSync(join(root, original))).toBe(true);
  expect(writes().filter((cmd) => cmd === "mutate_vault")).toHaveLength(2);
});
