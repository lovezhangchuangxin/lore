import { describe, expect, it, vi } from "vitest";

import { createExitGate } from "../exit-gate";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createExitGate", () => {
  it("flushes once and finishes only after a successful flush", async () => {
    const events: string[] = [];
    const flush = vi.fn(async () => {
      events.push("flush");
      return { ok: true as const };
    });
    const gate = createExitGate({
      flush,
      onStart: () => events.push("start"),
      onRefused: () => events.push("refused"),
      onError: () => events.push("error"),
    });
    const finish = vi.fn(async () => {
      events.push("finish");
    });

    await expect(gate.request(finish)).resolves.toBe(true);
    expect(events).toEqual(["start", "flush", "finish"]);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it("shares one in-flight attempt across repeated triggers", async () => {
    const pendingFlush = deferred<{ ok: true }>();
    const flush = vi.fn(() => pendingFlush.promise);
    const finish = vi.fn(async () => undefined);
    const onStart = vi.fn();
    const gate = createExitGate({
      flush,
      onStart,
      onRefused: () => undefined,
      onError: () => undefined,
    });

    const first = gate.request(finish);
    const second = gate.request(finish);
    const third = gate.request(finish);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(finish).not.toHaveBeenCalled();

    pendingFlush.resolve({ ok: true });
    await expect(Promise.all([first, second, third])).resolves.toEqual([true, true, true]);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledTimes(1);

    // A later trigger is a new attempt.
    const next = gate.request(finish);
    await expect(next).resolves.toBe(true);
    expect(onStart).toHaveBeenCalledTimes(2);
    expect(finish).toHaveBeenCalledTimes(2);
  });

  it("runs only the first trigger's final action while sharing an attempt", async () => {
    const pendingFlush = deferred<{ ok: true }>();
    const gate = createExitGate({
      flush: () => pendingFlush.promise,
      onStart: () => undefined,
      onRefused: () => undefined,
      onError: () => undefined,
    });
    const close = vi.fn(async () => undefined);
    const quit = vi.fn(async () => undefined);

    const closing = gate.request(close, "关闭窗口失败");
    const quitting = gate.request(quit, "退出应用失败");
    pendingFlush.resolve({ ok: true });

    await expect(Promise.all([closing, quitting])).resolves.toEqual([true, true]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();
  });

  it("stays open and reports why when flushing is refused, then retries later", async () => {
    const flush = vi
      .fn<() => Promise<{ ok: true } | { ok: false; reason: string }>>()
      .mockResolvedValueOnce({ ok: false, reason: "有保存失败的标签" })
      .mockResolvedValueOnce({ ok: true });
    const finish = vi.fn(async () => undefined);
    const onRefused = vi.fn();
    const onError = vi.fn();
    const gate = createExitGate({
      flush,
      onStart: () => undefined,
      onRefused,
      onError,
    });

    await expect(gate.request(finish)).resolves.toBe(false);
    expect(onRefused).toHaveBeenCalledWith("有保存失败的标签");
    expect(onError).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();

    await expect(gate.request(finish)).resolves.toBe(true);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it("reports flush and finish failures without running finish after a flush failure", async () => {
    const flush = vi
      .fn<() => Promise<{ ok: true } | { ok: false; reason: string }>>()
      .mockRejectedValueOnce(new Error("disk unavailable"))
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true });
    const finish = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("window busy"))
      .mockResolvedValueOnce(undefined);
    const onError = vi.fn();
    const gate = createExitGate({
      flush,
      onStart: () => undefined,
      onRefused: () => undefined,
      onError,
    });

    await expect(gate.request(finish)).resolves.toBe(false);
    expect(onError).toHaveBeenLastCalledWith("退出前保存失败", expect.any(Error));
    expect(finish).not.toHaveBeenCalled();

    await expect(gate.request(finish, "关闭窗口失败")).resolves.toBe(false);
    expect(onError).toHaveBeenLastCalledWith("关闭窗口失败", expect.any(Error));

    await expect(gate.request(finish, "关闭窗口失败")).resolves.toBe(true);
  });

  it("freezes edits after a successful flush and unlocks only when finish fails", async () => {
    let locked = false;
    const lock = vi.fn(() => {
      locked = true;
      return () => {
        locked = false;
      };
    });
    const onError = vi.fn();
    const gate = createExitGate({
      flush: async () => ({ ok: true }),
      lock,
      onStart: () => undefined,
      onRefused: () => undefined,
      onError,
    });
    await expect(
      gate.request(async () => {
        expect(locked).toBe(true);
        throw new Error("window busy");
      }, "关闭窗口失败"),
    ).resolves.toBe(false);
    expect(locked).toBe(false);
    expect(onError).toHaveBeenLastCalledWith("关闭窗口失败", expect.any(Error));

    await expect(
      gate.request(async () => {
        expect(locked).toBe(true);
      }),
    ).resolves.toBe(true);
    expect(lock).toHaveBeenCalledTimes(2);
    expect(locked).toBe(true);
  });

  it("refuses to finish when locking before destroy is rejected", async () => {
    const finish = vi.fn(async () => undefined);
    const onError = vi.fn();
    const gate = createExitGate({
      flush: async () => ({ ok: true }),
      lock: () => {
        throw new Error("仍有未决操作");
      },
      onStart: () => undefined,
      onRefused: () => undefined,
      onError,
    });
    await expect(gate.request(finish)).resolves.toBe(false);
    expect(finish).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith("退出前锁定失败", expect.any(Error));
  });

  it("uses the default finish error and survives throwing callbacks", async () => {
    const onError = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const gate = createExitGate({
      flush: async () => ({ ok: true }),
      onStart: () => {
        throw new Error("start hook failed");
      },
      onRefused: () => undefined,
      onError,
    });

    await expect(
      gate.request(async () => {
        throw new Error("exit failed");
      }),
    ).resolves.toBe(false);
    expect(onError).toHaveBeenCalledWith("退出应用失败", expect.any(Error));
    expect(consoleError).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });
});
