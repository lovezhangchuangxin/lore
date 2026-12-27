import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { VaultTree } from "@loreapp/host";

import { setup, gate, withDocuments } from "./fixtures/setup";
import { TREE, createBridge, flushMicrotasks } from "./fixtures/workbench";

describe("workbench watcher lifecycle", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("watches the first scan and replays notifications received before attachment", async () => {
    const { host, store } = setup();
    const latest = withDocuments("外部");
    const scan = vi
      .spyOn(host.bridge, "scanVault")
      .mockResolvedValue(latest)
      .mockImplementationOnce(async () => {
        if (host.calls.started.includes("/a")) {
          host.emitVaultChanged({
            vaultPath: "/a",
            changes: [{ relPath: "外部.md", kind: "modified" }],
          });
        }
        return TREE;
      });
    await store.chooseVault();
    await vi.waitFor(() => expect(store.tree.value).toEqual(latest));
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it("does not start watching before subscription, and releases a late subscription on disposal", async () => {
    const { host, store } = setup();
    const subscription = gate();
    const unsubscribe = vi.fn();
    const listen = vi.spyOn(host.bridge, "onVaultChanged").mockImplementationOnce(async () => {
      await subscription.promise;
      return unsubscribe;
    });
    const opening = store.chooseVault();
    await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce());
    const disposing = store.dispose();
    subscription.release();
    await Promise.all([opening, disposing]);
    expect(host.calls.started).toEqual([]);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(store.tree.value).toBeNull();
  });

  it("stops the watcher after an initial scan error and drops that attachment's batches", async () => {
    const { host, store } = setup();
    vi.spyOn(host.bridge, "scanVault").mockImplementationOnce(async () => {
      host.emitVaultChanged({ vaultPath: "/a", changes: [] });
      throw new Error("scan failed");
    });
    await store.chooseVault();
    expect(store.errorMessage.value).toContain("scan failed");
    expect(host.calls.stopped).toBe(1);
    expect(host.calls.registrations).toEqual([]);
    await store.chooseVault();
    await flushMicrotasks();
    expect(host.calls.scans).toEqual(["/a"]);
    expect(host.calls.started).toEqual(["/a", "/a"]);
  });

  it("rechecks the candidate under the new watcher before restoring its session", async () => {
    const { host, store } = setup();
    localStorage.setItem(
      "lore.sessions",
      JSON.stringify({ "/b": { tabs: ["新文档.md"], activeId: "新文档.md" } }),
    );
    await store.chooseVault();
    expect(host.calls.scans).toEqual(["/a"]);
    host.setPicker("/b");
    const latest = withDocuments("新文档");
    vi.spyOn(host.bridge, "scanVault").mockImplementation(async () =>
      host.calls.started.includes("/b") ? latest : TREE,
    );
    await store.chooseVault();
    expect(store.tree.value).toEqual(latest);
    expect(store.activeId.value).toBe("新文档.md");
  });

  it("releases subscriptions and ignores a vault scan completing after disposal", async () => {
    let release!: () => void;
    const scan = new Promise<VaultTree>((resolve) => {
      release = () => resolve(TREE);
    });
    const host = createBridge({ scan: () => scan });
    host.setPicker("/old");
    const { store, documents } = setup({ host });
    const choosing = store.chooseVault();
    await vi.waitFor(() => expect(host.calls.scans).toEqual(["/old"]));
    expect(host.calls.started).toEqual(["/old"]);
    await Promise.all([store.dispose(), store.dispose()]);
    release();
    await choosing;
    expect(documents.getVaultPath()).toBeNull();
    expect(host.calls.registrations).toEqual([]);
    expect(host.calls.stopped).toBe(1);
    expect(host.calls.activeListeners).toBe(0);
    expect(localStorage.getItem("lore.vaultPath")).toBeNull();
    expect(store.contentRevision.value).toBe(0);
  });

  it("waits for the active file watcher to stop during async disposal", async () => {
    let releaseStop!: () => void;
    let stopStarted!: () => void;
    const stopReady = new Promise<void>((resolve) => {
      stopStarted = resolve;
    });
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    const context = createBridge();
    context.bridge.stopWatching = async () => {
      context.calls.stopped += 1;
      stopStarted();
      await stopGate;
    };
    localStorage.setItem("lore.vaultPath", "/vault");
    const { store } = setup({ host: context });
    store.initialize();
    await vi.waitFor(() => expect(context.calls.started).toEqual(["/vault"]));

    const disposing = store.dispose();
    await stopReady;
    let finished = false;
    void disposing.then(() => {
      finished = true;
    });
    await flushMicrotasks();
    expect(finished).toBe(false);
    releaseStop();
    await disposing;
    expect(context.calls.stopped).toBe(1);
  });

  it("stops a watcher after an in-flight start completes during disposal", async () => {
    let releaseStart!: () => void;
    let startStarted!: () => void;
    const startReady = new Promise<void>((resolve) => {
      startStarted = resolve;
    });
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const order: string[] = [];
    const context = createBridge();
    context.bridge.startWatching = async () => {
      order.push("start");
      startStarted();
      await startGate;
      order.push("started");
    };
    context.bridge.stopWatching = async () => {
      order.push("stop");
    };
    localStorage.setItem("lore.vaultPath", "/vault");
    const { store } = setup({ host: context });
    store.initialize();
    await vi.waitFor(() => expect(order).toContain("start"));
    await startReady;

    const disposing = store.dispose();
    releaseStart();
    await disposing;
    expect(order).toEqual(["start", "started", "stop"]);
  });

  it("retries cleanup on disposal if stopping and replacing the desktop watcher both failed", async () => {
    const { host, store } = setup();
    await store.chooseVault();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const stop = vi
      .spyOn(host.bridge, "stopWatching")
      .mockRejectedValueOnce(new Error("stop failed"));
    vi.spyOn(host.bridge, "startWatching").mockRejectedValueOnce(new Error("start failed"));
    host.setPicker("/b");
    await store.chooseVault();
    expect(store.vaultPath.value).toBe("/b");
    expect(store.errorMessage.value).toContain("stop failed");
    expect(store.errorMessage.value).toContain("start failed");
    await store.dispose();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(host.calls.activeListeners).toBe(0);
  });
});
