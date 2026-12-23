import { Context } from "cordis";
import { describe, expect, it, vi } from "vitest";

import {
  defineEvents,
  defineMod,
  type EventContext,
  type EventListenerErrorInfo,
  type EventsEmitter,
} from "../index";

type TestContext = InstanceType<typeof Context>;

type TestEvents = {
  ping: (value: number) => void;
  asyncPing: (value: number) => Promise<void>;
  find: (key: string) => string | undefined;
  "save/before": (value: number, next: () => number) => number;
  "async/save": (value: number, next: () => Promise<number>) => Promise<number>;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createEvents(
  ctx: EventContext,
  errors: EventListenerErrorInfo[] = [],
): EventsEmitter<TestEvents> {
  return defineEvents<TestEvents>(ctx, {
    label: "test",
    onListenerError: (info) => errors.push(info),
  });
}

describe("defineEvents", () => {
  it("registers, prepends, runs once and disposes listeners", () => {
    const ctx = new Context() as TestContext;
    const events = createEvents(ctx);
    const calls: string[] = [];

    const off = events.on("ping", (value) => calls.push(`a${value}`));
    events.once("ping", (value) => calls.push(`once${value}`));
    events.on("ping", (value) => calls.push(`b${value}`), { prepend: true });

    events.emit("ping", 1);
    expect(calls).toEqual(["b1", "a1", "once1"]);

    events.emit("ping", 2);
    expect(calls).toEqual(["b1", "a1", "once1", "b2", "a2"]);

    off();
    events.emit("ping", 3);
    expect(calls).toEqual(["b1", "a1", "once1", "b2", "a2", "b3"]);

    events.dispose();
    events.emit("ping", 4);
    expect(calls).toEqual(["b1", "a1", "once1", "b2", "a2", "b3"]);
  });

  it("removes listeners registered inside a fiber when that fiber disposes", async () => {
    const ctx = new Context() as TestContext;
    const calls: string[] = [];
    let events: EventsEmitter<TestEvents> | undefined;

    const fiber = ctx.use({
      name: "consumer",
      apply(childCtx) {
        events = createEvents(childCtx);
        events.on("ping", (value) => calls.push(`v${value}`));
      },
    });
    await fiber.settle();

    events?.emit("ping", 1);
    expect(calls).toEqual(["v1"]);

    await fiber.dispose();
    events?.emit("ping", 2);
    expect(calls).toEqual(["v1"]);
  });

  it("isolates throwing and rejecting listeners in emit", async () => {
    const ctx = new Context() as TestContext;
    const errors: EventListenerErrorInfo[] = [];
    const events = createEvents(ctx, errors);
    const calls: string[] = [];

    events.on("ping", () => {
      calls.push("throws");
      throw new Error("sync boom");
    });
    events.on("ping", (value) => {
      calls.push(`good${value}`);
    });
    events.on("ping", (() => Promise.reject(new Error("async boom"))) as (value: number) => void);

    expect(() => events.emit("ping", 1)).not.toThrow();
    expect(calls).toEqual(["throws", "good1"]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(errors.map((info) => [info.event, (info.error as Error).message])).toEqual([
      ["ping", "sync boom"],
      ["ping", "async boom"],
    ]);
    expect(errors.every((info) => info.owner === ctx)).toBe(true);
  });

  it("isolates listener failures in emitAsync and waits for all listeners", async () => {
    const ctx = new Context() as TestContext;
    const errors: EventListenerErrorInfo[] = [];
    const events = createEvents(ctx, errors);
    const calls: string[] = [];

    events.on("asyncPing", async () => {
      calls.push("throw-sync");
      throw new Error("sync boom");
    });
    events.on("asyncPing", async () => {
      await Promise.resolve();
      calls.push("reject");
      throw new Error("async boom");
    });
    events.on("asyncPing", async () => {
      await Promise.resolve();
      calls.push("good");
    });

    await expect(events.emitAsync("asyncPing", 1)).resolves.toBeUndefined();
    expect(calls.toSorted()).toEqual(["good", "reject", "throw-sync"]);
    expect(errors.map((info) => (info.error as Error).message).toSorted()).toEqual([
      "async boom",
      "sync boom",
    ]);
  });

  it("skips failing listeners in bail and bailAsync", async () => {
    const ctx = new Context() as TestContext;
    const errors: EventListenerErrorInfo[] = [];
    const events = createEvents(ctx, errors);

    events.on("find", () => {
      throw new Error("bail boom");
    });
    events.on("find", () => undefined);
    events.on("find", () => "found");
    events.on("find", () => "later");

    expect(events.bail("find", "key")).toBe("found");
    expect(errors.map((info) => (info.error as Error).message)).toEqual(["bail boom"]);

    events.on("asyncPing", async () => {
      throw new Error("async bail boom");
    });
    events.on("asyncPing", async () => undefined);
    events.on("asyncPing", async () => undefined);
    await expect(events.bailAsync("asyncPing", 1)).resolves.toBeUndefined();
    expect(errors.map((info) => (info.error as Error).message)).toEqual([
      "bail boom",
      "async bail boom",
    ]);
  });

  it("runs cascade listeners onion-style with a terminal callback", () => {
    const ctx = new Context() as TestContext;
    const events = createEvents(ctx);
    const order: string[] = [];

    events.on("save/before", (value, next) => {
      order.push("a:in");
      const result = next() + 1;
      order.push("a:out");
      return result + value;
    });
    events.on("save/before", (value, next) => {
      order.push("b:in");
      const result = next() * 2;
      order.push("b:out");
      return result + value;
    });

    const result = events.cascade("save/before", 0, () => {
      order.push("terminal");
      return 1;
    });
    expect(order).toEqual(["a:in", "b:in", "terminal", "b:out", "a:out"]);
    expect(result).toBe(3);
  });

  it("short-circuits cascade when a listener does not call next", () => {
    const ctx = new Context() as TestContext;
    const events = createEvents(ctx);
    const order: string[] = [];

    events.on("save/before", () => {
      order.push("short");
      return 42;
    });
    events.on("save/before", (value, next) => {
      order.push("unreachable");
      return next();
    });

    const result = events.cascade("save/before", 0, () => {
      order.push("terminal");
      return 1;
    });
    expect(result).toBe(42);
    expect(order).toEqual(["short"]);
  });

  it("isolates cascade listener errors and still runs the host terminal", () => {
    const ctx = new Context() as TestContext;
    const errors: EventListenerErrorInfo[] = [];
    const events = createEvents(ctx, errors);
    const order: string[] = [];

    events.on("save/before", () => {
      order.push("throws");
      throw new Error("cascade boom");
    });
    events.on("save/before", (_value, next) => {
      order.push("good");
      return next() + 2;
    });

    const result = events.cascade("save/before", 0, () => {
      order.push("terminal");
      return 5;
    });
    expect(result).toBe(7);
    expect(order).toEqual(["throws", "good", "terminal"]);
    expect(errors).toHaveLength(1);
    expect(errorMessage(errors[0]?.error)).toBe("cascade boom");
  });

  it("isolates async cascade rejections before next and async cascades work", async () => {
    const ctx = new Context() as TestContext;
    const errors: EventListenerErrorInfo[] = [];
    const events = createEvents(ctx, errors);

    events.on("async/save", async () => {
      await Promise.resolve();
      throw new Error("async cascade boom");
    });
    events.on("async/save", async (_value, next) => (await next()) + 2);

    const result = await events.cascade("async/save", 0, async () => 5);
    expect(result).toBe(7);
    expect(errors).toHaveLength(1);
    expect(errorMessage(errors[0]?.error)).toBe("async cascade boom");
  });

  it("isolates duplicate next() calls in cascade", async () => {
    const ctx = new Context() as TestContext;
    const errors: EventListenerErrorInfo[] = [];
    const events = createEvents(ctx, errors);

    events.on("save/before", (_value, next) => {
      next();
      return next();
    });
    expect(events.cascade("save/before", 0, () => 5)).toBe(5);
    expect(errorMessage(errors[0]?.error)).toBe("next() called multiple times");

    events.on("async/save", async (_value, next) => {
      await next();
      return next();
    });
    await expect(events.cascade("async/save", 0, async () => 7)).resolves.toBe(7);
    expect(errors).toHaveLength(2);
    expect(errorMessage(errors[1]?.error)).toBe("next() called multiple times");
  });

  it("reports listener errors thrown after next and keeps the downstream result", async () => {
    const ctx = new Context() as TestContext;
    const errors: EventListenerErrorInfo[] = [];
    const events = createEvents(ctx, errors);

    events.on("save/before", (_value, next) => {
      next();
      throw new Error("after next");
    });
    expect(events.cascade("save/before", 0, () => 9)).toBe(9);
    expect(errorMessage(errors[0]?.error)).toBe("after next");

    events.on("async/save", async (_value, next) => {
      await next();
      throw new Error("after async next");
    });
    await expect(events.cascade("async/save", 0, async () => 11)).resolves.toBe(11);
    expect(errors).toHaveLength(2);
    expect(errorMessage(errors[1]?.error)).toBe("after async next");
  });

  it("propagates host errors even when the listener catches and wraps them", async () => {
    const ctx = new Context() as TestContext;
    const errors: EventListenerErrorInfo[] = [];
    const events = createEvents(ctx, errors);

    events.on("save/before", (_value, next) => {
      try {
        return next();
      } catch (error) {
        throw new Error(`wrapped: ${(error as Error).message}`, { cause: error });
      }
    });
    expect(() =>
      events.cascade("save/before", 0, () => {
        throw new Error("host disk error");
      }),
    ).toThrow("host disk error");
    expect(errors.map((info) => (info.error as Error).message)).toEqual([
      "wrapped: host disk error",
    ]);

    events.on("async/save", async (_value, next) => {
      try {
        return await next();
      } catch (error) {
        throw new Error(`wrapped: ${(error as Error).message}`, { cause: error });
      }
    });
    await expect(
      events.cascade("async/save", 0, async () => {
        throw new Error("host async error");
      }),
    ).rejects.toThrow("host async error");
    expect(errors[errors.length - 1]?.error).toMatchObject({
      message: "wrapped: host async error",
    });
  });

  it("logs listener errors to console.error when no reporter is provided", () => {
    const ctx = new Context() as TestContext;
    const events = defineEvents<TestEvents>(ctx);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      events.on("ping", () => {
        throw new Error("silent boom");
      });
      expect(() => events.emit("ping", 1)).not.toThrow();
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("propagates errors from next/downstream without blaming the listener", () => {
    const ctx = new Context() as TestContext;
    const errors: EventListenerErrorInfo[] = [];
    const events = createEvents(ctx, errors);

    events.on("save/before", (_value, next) => next());
    expect(() =>
      events.cascade("save/before", 0, () => {
        throw new Error("host boom");
      }),
    ).toThrow("host boom");
    expect(errors).toHaveLength(0);

    events.on("async/save", async (_value, next) => next());
    return expect(
      events.cascade("async/save", 0, async () => {
        throw new Error("host async boom");
      }),
    ).rejects.toThrow("host async boom");
  });
});

interface InterfaceEvents {
  ping(value: string): Promise<void>;
}

function typeChecks(): void {
  const ctx = new Context() as TestContext;
  const events = createEvents(ctx);

  // @ts-expect-error unknown event name
  events.on("missing", () => undefined);

  // @ts-expect-error cascade requires the terminal callback in the listener signature
  events.cascade("save/before", 0);

  const interfaceEvents = defineEvents<InterfaceEvents>(ctx);
  interfaceEvents.on("ping", async (value) => {
    expect(value).toBeTypeOf("string");
  });

  const terminalResult = events.cascade("save/before", 0, (value: number) => value + 1);
  void terminalResult;

  const modWithEvents = defineMod({
    name: "events-mod",
    inject: ["commands"],
    apply(modCtx) {
      const localEvents = defineEvents<TestEvents>(modCtx);
      localEvents.on("ping", (value) => {
        expect(value).toBeTypeOf("number");
      });
    },
  });
  void modWithEvents;
}
void typeChecks;
