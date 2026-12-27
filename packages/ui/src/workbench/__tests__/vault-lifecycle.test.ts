import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fallbackVaultId } from "../vault/document-store";
import { setup, gate, remember } from "./fixtures/setup";
import { CHAPTER_A, CHAPTER_B, createBridge, flushMicrotasks } from "./fixtures/workbench";

describe("workbench vault lifecycle", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("waits for the previous runtime even for a manual pick and reads the final session once", async () => {
    const previous = gate();
    const { host, store } = setup({ beforeInitialize: previous.promise });
    const opening = store.chooseVault();
    store.initialize();
    await store.chooseVault();
    expect(host.calls.listenerCount).toBe(0);
    expect(host.calls.scans).toEqual([]);
    remember("/a");
    previous.release();
    await opening;
    store.initialize();
    expect(host.calls.listenerCount).toBe(1);
    expect(host.calls.started).toEqual(["/a"]);
    expect(store.activeId.value).toBe(CHAPTER_A);
    expect(store.tabs.value.map(({ id }) => id)).toEqual([CHAPTER_A, CHAPTER_B]);
  });

  it("does not initialize or subscribe after disposal while waiting for the previous runtime", async () => {
    const previous = gate();
    const { host, store } = setup({ beforeInitialize: previous.promise });
    const opening = store.chooseVault();
    const disposing = store.dispose();
    expect(store.dispose()).toBe(disposing);
    previous.release();
    await Promise.all([disposing, opening]);
    store.initialize();
    expect(host.calls.scans).toEqual([]);
    expect(host.calls.listenerCount).toBe(0);
  });

  it("degrades when vault registration fails and still reports watcher failures", async () => {
    localStorage.setItem("lore.vaultPath", "/vault");
    const host = createBridge({
      registerError: new Error("config is read-only"),
      startWatchingError: new Error("watcher denied"),
    });
    const { store, documents } = setup({ host });
    const { calls } = host;
    store.initialize();
    await vi.waitFor(() => {
      expect(store.vaultPath.value).toBe("/vault");
      expect(store.loading.value).toBe(false);
    });
    expect(calls.registrations).toEqual(["/vault"]);
    expect(calls.started).toEqual(["/vault"]);
    expect(store.errorMessage.value).toContain("书库注册失败");
    expect(store.errorMessage.value).toContain("已使用本地标识继续打开");
    expect(store.errorMessage.value).toContain("草稿写入、清理和重命名暂停");
    expect(store.errorMessage.value).toContain("启动文件监听失败");
    expect(store.tree.value?.books[0]?.name).toBe("示例书");
    expect(await store.openEntry(CHAPTER_A, "第1章 初入")).toBe(true);
    expect(store.activeTab.value?.id).toBe(CHAPTER_A);
    documents.updateContent(CHAPTER_A, "本地修改");
    await vi.waitFor(() => {
      expect(calls.recoveryWrites).toHaveLength(1);
      expect(store.activeTab.value?.recoveryError).toContain("config is read-only");
    });
    expect(calls.recoveryWrites[0]).toMatchObject({
      vaultPath: "/vault",
      vaultId: fallbackVaultId("/vault"),
      relPath: CHAPTER_A,
    });
  });

  it("derives a stable isolated fallback vault id", () => {
    const first = fallbackVaultId("/mock/vault-a");
    expect(first).toBe(fallbackVaultId("/mock/vault-a"));
    expect(first).not.toBe(fallbackVaultId("/mock/vault-b"));
    expect(first).toMatch(/^local-[0-9a-f]+-[0-9a-f]+$/);
  });

  it("still opens and watches the vault when access to local storage is blocked", async () => {
    const { host, store } = setup();
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("Storage denied", "SecurityError");
    });
    await store.chooseVault();
    expect(store.errorMessage.value).toBeNull();
    expect(host.calls.started).toEqual(["/a"]);
    await expect(store.openEntry(CHAPTER_A, "甲")).resolves.toBe(true);
    expect(store.activeId.value).toBe(CHAPTER_A);
  });

  it("keeps the old vault live if the candidate scan fails", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    host.setPicker("/b");
    vi.spyOn(host.bridge, "scanVault").mockRejectedValueOnce(new Error("offline"));
    await store.chooseVault();
    expect(store.errorMessage.value).toContain("offline");
    expect(store.vaultPath.value).toBe("/a");
    expect(host.calls.stopped).toBe(0);
    expect(host.calls.registrations).toEqual(["/a"]);
    host.files.set(CHAPTER_A, "旧库仍会刷新");
    host.emitVaultChanged({ vaultPath: "/a", changes: [{ relPath: CHAPTER_A, kind: "modified" }] });
    await vi.waitFor(() => expect(store.docFor(CHAPTER_A)).toBe("旧库仍会刷新"));
  });

  it("clears a refresh error raised by the old vault while the picker was open", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    const picker = gate();
    vi.spyOn(host.bridge, "pickVaultFolder").mockImplementationOnce(async () => {
      await picker.promise;
      return "/b";
    });
    const switching = store.chooseVault();
    vi.spyOn(host.bridge, "scanVault").mockRejectedValueOnce(new Error("/a offline"));
    host.emitVaultChanged({ vaultPath: "/a", changes: [] });
    await vi.waitFor(() => expect(store.errorMessage.value).toContain("/a offline"));
    picker.release();
    await switching;
    expect(store.vaultPath.value).toBe("/b");
    expect(store.errorMessage.value).toBeNull();
  });

  it("stops the old desktop watcher before starting the next vault", async () => {
    localStorage.setItem("lore.vaultPath", "/vault-a");
    const context = createBridge();
    const { store } = setup({ host: context });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.vaultPath.value).toBe("/vault-a");
      expect(store.loading.value).toBe(false);
    });
    expect(context.calls.started).toEqual(["/vault-a"]);
    expect(context.calls.stopped).toBe(0);
    expect(context.calls.listenerCount).toBe(1);

    context.setPicker("/vault-b");
    await store.chooseVault();
    expect(context.calls.started).toEqual(["/vault-a", "/vault-b"]);
    expect(context.calls.stopped).toBe(1);
    expect(context.calls.registrations).toEqual(["/vault-a", "/vault-b"]);
    expect(store.vaultPath.value).toBe("/vault-b");
  });

  it("stops the old watcher before starting the next vault and reports stop failures", async () => {
    localStorage.setItem("lore.vaultPath", "/vault-a");
    const context = createBridge({ stopWatchingError: new Error("stop denied") });
    const { store } = setup({ host: context });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.vaultPath.value).toBe("/vault-a");
      expect(store.loading.value).toBe(false);
    });
    context.setPicker("/vault-b");
    await store.chooseVault();
    expect(context.calls.stopped).toBe(1);
    expect(context.calls.started).toEqual(["/vault-a", "/vault-b"]);
    expect(store.vaultPath.value).toBe("/vault-b");
    expect(store.errorMessage.value).toContain("停止文件监听失败");
  });

  it("takes the old vault offline before awaiting registration during a switch", async () => {
    localStorage.setItem("lore.vaultPath", "/vault-a");
    const context = createBridge();
    let releaseRegistration!: () => void;
    const registrationGate = new Promise<void>((resolve) => {
      releaseRegistration = resolve;
    });
    let registrationStarted!: () => void;
    const startedRegistration = new Promise<void>((resolve) => {
      registrationStarted = resolve;
    });
    const originalRegister = context.bridge.registerVault.bind(context.bridge);
    context.bridge.registerVault = async (vaultPath: string) => {
      if (vaultPath === "/vault-b") {
        registrationStarted();
        await registrationGate;
      }
      return originalRegister(vaultPath);
    };
    const { store, documents } = setup({ host: context });
    store.initialize();
    await vi.waitFor(() => {
      expect(store.vaultPath.value).toBe("/vault-a");
      expect(store.loading.value).toBe(false);
    });
    expect(await store.openEntry(CHAPTER_A, "第1章 初入")).toBe(true);
    documents.updateContent(CHAPTER_A, "切换前必须保存");
    expect(store.tabs.value).toHaveLength(1);

    context.setPicker("/vault-b");
    const switching = store.chooseVault();
    await startedRegistration;
    // The old tab was flushed and detached; no typing can land in it while
    // registration is still pending.
    expect(context.files.get(CHAPTER_A)).toBe("切换前必须保存");
    expect(store.tabs.value).toHaveLength(0);
    expect(store.vaultPath.value).toBeNull();
    releaseRegistration();
    await switching;
    expect(store.vaultPath.value).toBe("/vault-b");
    expect(context.calls.started).toEqual(["/vault-a", "/vault-b"]);
  });

  it("rescans once after a refused switch, including changes missed during flush", async () => {
    const { host, store, documents } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    await store.openEntry(CHAPTER_B, "乙");
    documents.updateContent(CHAPTER_B, "本地草稿");
    const save = gate();
    const saving = vi.spyOn(host.storage, "save").mockImplementationOnce(async () => {
      await save.promise;
      throw new Error("disk full");
    });
    host.setPicker("/b");
    const switching = store.chooseVault();
    await vi.waitFor(() => expect(saving).toHaveBeenCalledOnce());
    host.files.set(CHAPTER_A, "外部更新");
    host.emitVaultChanged({ vaultPath: "/a", changes: [{ relPath: CHAPTER_A, kind: "modified" }] });
    save.release();
    await switching;
    await vi.waitFor(() => expect(store.docFor(CHAPTER_A)).toBe("外部更新"));
    expect(store.docFor(CHAPTER_B)).toBe("本地草稿");
    expect(store.errorMessage.value).toContain("已取消切换书库");
    expect(host.calls.scans).toEqual(["/a", "/b", "/a"]);
    expect(host.calls.stopped).toBe(0);
    expect(host.calls.registrations).toEqual(["/a"]);
    expect(localStorage.getItem("lore.vaultPath")).toBe("/a");
  });

  it("drains a running refresh and invalidates queued events before reattaching the same path", async () => {
    const { host, store, documents } = setup();
    await store.chooseVault();
    await store.openEntry(CHAPTER_A, "甲");
    const applying = vi.spyOn(documents, "applyExternalChanges");
    const refresh = gate();
    const scans = vi.spyOn(host.bridge, "scanVault").mockImplementationOnce(async () => {
      await refresh.promise;
      throw new Error("stale");
    });
    const changes = [{ relPath: CHAPTER_A, kind: "deleted" as const }];
    host.emitVaultChanged({ vaultPath: "/other", changes });
    host.emitVaultChanged({ vaultPath: "/a", changes });
    host.emitVaultChanged({ vaultPath: "/a", changes });
    await flushMicrotasks();
    expect(scans).toHaveBeenCalledTimes(1);
    const reopening = store.chooseVault();
    await vi.waitFor(() => expect(scans).toHaveBeenCalledTimes(2));
    expect(host.calls.stopped).toBe(0);
    refresh.release();
    await reopening;
    // The third scan is the new attachment's baseline under its own watcher.
    expect(scans).toHaveBeenCalledTimes(3);
    expect(applying).not.toHaveBeenCalled();
    expect(store.errorMessage.value).toBeNull();
    expect(store.activeTab.value).toMatchObject({ id: CHAPTER_A, conflict: false });
    expect(host.calls.started).toEqual(["/a", "/a"]);
  });

  it("does not let a late open navigate to another instance of the same document", async () => {
    const { host, store, documents } = setup();
    await store.chooseVault();
    const read = gate();
    const open = host.storage.open;
    vi.spyOn(host.storage, "open").mockImplementationOnce(async (...args) => {
      await read.promise;
      return open(...args);
    });
    const first = store.openEntry(CHAPTER_A, "甲");
    const waiting = vi.spyOn(documents, "waitForPendingOpens");
    host.emitVaultChanged({ vaultPath: "/a", changes: [{ relPath: CHAPTER_A, kind: "deleted" }] });
    await vi.waitFor(() => expect(waiting).toHaveBeenCalledOnce());
    // A pending open can be cancelled by detach. A refresh waiting on that
    // open must not keep the switch from reaching detach in the first place.
    const switching = store.chooseVault();
    await vi.waitFor(() => expect(store.loading.value).toBe(false));
    await switching;
    await expect(store.openEntry(CHAPTER_A, "新甲")).resolves.toBe(true);
    read.release();
    await expect(first).resolves.toBe(false);
    expect(store.activeTab.value?.title).toBe("新甲");
    expect(store.activeTab.value?.conflict).toBe(false);
  });
});
