import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentWindow: vi.fn(),
  onCloseRequested: vi.fn(),
  destroy: vi.fn(),
  show: vi.fn(),
  setFocus: vi.fn(),
  onBackButtonPress: vi.fn(),
  exitApp: vi.fn(),
  listen: vi.fn(),
  open: vi.fn(),
  invoke: vi.fn(),
  isTauri: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: mocks.getCurrentWindow,
}));
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: mocks.onBackButtonPress,
  exit: mocks.exitApp,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, isTauri: mocks.isTauri }));

import { createHostBridge } from "../bridge";

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("createHostBridge window close and quit", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getCurrentWindow.mockImplementation(() => ({
      onCloseRequested: mocks.onCloseRequested,
      destroy: mocks.destroy,
      show: mocks.show,
      setFocus: mocks.setFocus,
    }));
  });

  it("prevents the window from closing and forwards close requests until disposed", async () => {
    const unlisten = vi.fn();
    let registered: ((event: { preventDefault(): void }) => void) | undefined;
    mocks.onCloseRequested.mockImplementation(
      async (handler: (event: { preventDefault(): void }) => void) => {
        registered = handler;
        return unlisten;
      },
    );
    const handler = vi.fn();
    const bridge = createHostBridge();

    const dispose = bridge.onCloseRequested(handler);
    await flushMicrotasks();
    expect(registered).toBeTypeOf("function");

    const event = { preventDefault: vi.fn() };
    registered?.(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(mocks.destroy).not.toHaveBeenCalled();

    dispose();
    expect(unlisten).toHaveBeenCalledTimes(1);
    const lateEvent = { preventDefault: vi.fn() };
    registered?.(lateEvent);
    expect(lateEvent.preventDefault).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("unregisters a close listener that was disposed before registration settled", async () => {
    let resolveRegistration!: (unlisten: () => void) => void;
    mocks.onCloseRequested.mockReturnValue(
      new Promise<() => void>((resolve) => {
        resolveRegistration = resolve;
      }),
    );
    const bridge = createHostBridge();
    const dispose = bridge.onCloseRequested(vi.fn());
    dispose();

    const unlisten = vi.fn();
    resolveRegistration(unlisten);
    await flushMicrotasks();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("closes the window through Tauri only when explicitly asked", async () => {
    mocks.destroy.mockResolvedValue(undefined);
    const bridge = createHostBridge();
    await bridge.destroyWindow();
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("warns instead of throwing when the Tauri window API is unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.getCurrentWindow.mockImplementation(() => {
      throw new TypeError("window.__TAURI_INTERNALS__ is undefined");
    });
    const bridge = createHostBridge();
    const handler = vi.fn();

    let dispose: (() => void) | undefined;
    expect(() => {
      dispose = bridge.onCloseRequested(handler);
    }).not.toThrow();
    await flushMicrotasks();
    expect(warn).toHaveBeenCalledWith(
      "[lore:host] close-requested listener unavailable",
      expect.any(TypeError),
    );
    expect(handler).not.toHaveBeenCalled();
    expect(() => dispose?.()).not.toThrow();
    warn.mockRestore();
  });

  it("listens for the desktop quit request and cleans the listener up", async () => {
    const unlisten = vi.fn();
    let registered: (() => void) | undefined;
    mocks.listen.mockImplementation(async (event: string, handler: () => void) => {
      expect(event).toBe("lore://quit-requested");
      registered = handler;
      return unlisten;
    });
    const handler = vi.fn();
    const bridge = createHostBridge();

    const dispose = bridge.onQuitRequested(handler);
    await flushMicrotasks();
    expect(registered).toBeTypeOf("function");

    registered?.();
    expect(handler).toHaveBeenCalledTimes(1);

    dispose();
    expect(unlisten).toHaveBeenCalledTimes(1);
    registered?.();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("unregisters a quit listener that was disposed before registration settled", async () => {
    let resolveRegistration!: (unlisten: () => void) => void;
    mocks.listen.mockReturnValue(
      new Promise<() => void>((resolve) => {
        resolveRegistration = resolve;
      }),
    );
    const bridge = createHostBridge();
    const dispose = bridge.onQuitRequested(vi.fn());
    dispose();

    const unlisten = vi.fn();
    resolveRegistration(unlisten);
    await flushMicrotasks();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("listens for vault changes, ignores malformed payloads and cleans up", async () => {
    const unlisten = vi.fn();
    let registered: ((event: { payload: unknown }) => void) | undefined;
    mocks.listen.mockImplementation(
      async (event: string, handler: (event: { payload: unknown }) => void) => {
        expect(event).toBe("lore://vault-changed");
        registered = handler;
        return unlisten;
      },
    );
    const handler = vi.fn();
    const bridge = createHostBridge();
    const dispose = await bridge.onVaultChanged(handler);
    expect(registered).toBeTypeOf("function");

    const payload = {
      vaultPath: "/vault",
      changes: [{ relPath: "示例书/正文/第1章 初入.md", kind: "modified" }],
    };
    registered?.({ payload });
    expect(handler).toHaveBeenCalledWith(payload);
    registered?.({ payload: { vaultPath: "/vault", changes: "bad" } });
    registered?.({
      payload: { vaultPath: "/vault", changes: [{ relPath: "a.md", kind: "renamed" }] },
    });
    registered?.({
      payload: { vaultPath: "/vault", changes: [{ relPath: 1, kind: "modified" }] },
    });
    registered?.({ payload: { vaultPath: "/vault", changes: [null] } });
    expect(handler).toHaveBeenCalledTimes(1);

    dispose();
    expect(unlisten).toHaveBeenCalledTimes(1);
    registered?.({ payload });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("reports a failed vault subscription to the watcher owner", async () => {
    mocks.listen.mockRejectedValueOnce(new Error("subscription failed"));
    await expect(createHostBridge().onVaultChanged(vi.fn())).rejects.toThrow("subscription failed");
  });

  it("warns without throwing when listener registration fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.onCloseRequested.mockRejectedValue(new Error("close ipc failed"));
    mocks.listen.mockRejectedValue(new Error("quit ipc failed"));
    mocks.onBackButtonPress.mockRejectedValue(new Error("back ipc failed"));
    const bridge = createHostBridge();

    expect(() => {
      bridge.onCloseRequested(vi.fn());
      bridge.onQuitRequested(vi.fn());
      bridge.onBackButtonPress(vi.fn());
    }).not.toThrow();
    await flushMicrotasks();
    await flushMicrotasks();
    expect(warn).toHaveBeenCalledWith(
      "[lore:host] close-requested listener unavailable",
      expect.any(Error),
    );
    expect(warn).toHaveBeenCalledWith(
      "[lore:host] quit-requested listener unavailable",
      expect.any(Error),
    );
    expect(warn).toHaveBeenCalledWith(
      "[lore:host] back button listener unavailable",
      expect.any(Error),
    );
    warn.mockRestore();
  });

  it("handles a rejecting listener disposer without an unhandled rejection", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unlisten = vi.fn().mockRejectedValue(new Error("cleanup failed"));
    mocks.onCloseRequested.mockResolvedValue(unlisten);
    const bridge = createHostBridge();

    const dispose = bridge.onCloseRequested(vi.fn());
    await flushMicrotasks();
    dispose();
    await flushMicrotasks();
    expect(unlisten).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[lore:host] listener cleanup failed", expect.any(Error));
    warn.mockRestore();
  });

  it("exits the app through Tauri", async () => {
    mocks.exitApp.mockResolvedValue(undefined);
    const bridge = createHostBridge();
    await bridge.exitApp();
    expect(mocks.exitApp).toHaveBeenCalledWith(0);
  });
});

describe("native vault directory selection", () => {
  it("only exposes local recovery when the native plugin advertises it", async () => {
    expect(createHostBridge().localRecovery).toBeUndefined();
    vi.stubGlobal("__LORE_SAF_RECOVERY__", true);
    try {
      const recovery = createHostBridge().localRecovery;
      expect(recovery).toBeDefined();
      mocks.invoke
        .mockResolvedValueOnce({ entries: [], unreadable: 1 })
        .mockResolvedValueOnce({ version: "draft" })
        .mockResolvedValueOnce(null);
      expect(await recovery?.list(30, "稿")).toEqual({ entries: [], unreadable: 1 });
      expect(await recovery?.inspect("record", "draft")).toEqual({ version: "draft" });
      expect(await recovery?.exportCopy("record", "before")).toBeNull();
      expect(mocks.invoke).toHaveBeenCalledWith("list_local_recovery", { offset: 30, query: "稿" });
      expect(mocks.invoke).toHaveBeenCalledWith("inspect_local_recovery", {
        id: "record",
        version: "draft",
      });
      const checkpoint = createHostBridge().bindVault("content://tree", "vault").recovery;
      if (checkpoint.kind !== "checkpoint") throw new Error("Expected a provider checkpoint");
      const input = {
        relPath: "章.md",
        content: "新",
        preservePrevious: true,
        revision: { draft: null, pending: null },
        providerIdentity: "4".repeat(64),
        baseline: { mtimeMs: 0, hash: "2".repeat(64) },
      };
      mocks.invoke.mockImplementationOnce(async (_cmd, { request, relPath }) => ({
        requestId: request.id,
        relPath,
        result: { draft: "1".repeat(64), pending: null },
      }));
      await checkpoint.write(input);
      expect(mocks.invoke).toHaveBeenCalledWith("write_recovery", {
        request: {
          id: expect.stringMatching(/^[a-f0-9]{32}$/),
          contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        vaultPath: "content://tree",
        vaultId: "vault",
        ...input,
      });
      expect(mocks.invoke).toHaveBeenCalledWith("export_local_recovery", {
        id: "record",
        version: "before",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("only clears a native candidate in the macOS host", () => {
    vi.stubGlobal("navigator", { userAgent: "Macintosh; Intel Mac OS X" });
    try {
      expect(createHostBridge().discardMarkedText).toBeUndefined();
      mocks.isTauri.mockReturnValue(true);
      createHostBridge().discardMarkedText?.();
      expect(mocks.invoke).toHaveBeenCalledWith("discard_marked_text", undefined);
      for (const userAgent of ["Android", "Windows NT", "Macintosh Mobile/15E148"]) {
        vi.stubGlobal("navigator", { userAgent });
        expect(createHostBridge().discardMarkedText).toBeUndefined();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("passes the opaque Android tree URI through and does not replace a cancellation", async () => {
    vi.stubGlobal("navigator", { userAgent: "Android 14" });
    try {
      const uri = "content://provider/tree/primary%3Abooks%2Fdemo";
      mocks.invoke.mockResolvedValueOnce(uri).mockResolvedValueOnce(null);
      const bridge = createHostBridge();
      expect(await bridge.pickVaultFolder()).toBe(uri);
      expect(await bridge.pickVaultFolder()).toBeNull();
      expect(mocks.invoke).toHaveBeenCalledWith("pick_mobile_vault", undefined);
      expect(mocks.open).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("keeps the desktop folder dialog", async () => {
    mocks.open.mockResolvedValueOnce("/vault");
    expect(await createHostBridge().pickVaultFolder()).toBe("/vault");
    expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
  });
});
