import { runInThisContext } from "node:vm";

import { Service, type Component } from "cordis";
import { describe, expect, it } from "vitest";

import { CommandError, type EventsEmitter } from "@loreapp/mod-api";

import { Kernel, formatKernelError, type KernelErrorReport, type KernelOptions } from "../index";

type TestEvents = {
  ping: (label: string) => void;
  asyncPing: (label: string) => Promise<void>;
  "number/before": (value: number, next: () => number) => number;
};

class TestEventsService extends Service {
  readonly events: EventsEmitter<TestEvents>;

  constructor(ctx: ConstructorParameters<typeof Service>[0], kernel: Kernel) {
    super(ctx, "testEvents");
    this.events = kernel.createEvents<TestEvents>(ctx, { label: "testEvents" });
  }
}

declare module "cordis" {
  interface Context {
    testEvents: TestEventsService;
  }
}

function setupKernel(options: Omit<KernelOptions, "onError"> = {}) {
  const reports: KernelErrorReport[] = [];
  const kernel = new Kernel({ ...options, onError: (report) => reports.push(report) });
  const testEvents = new TestEventsService(kernel.ctx, kernel);
  return { kernel, reports, testEvents };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function commandMod(name: string, result: string): Component {
  return makeMod(name, ["commands"], (ctx) => {
    ctx.commands.register({ id: `cmd.${name}`, run: () => result });
  });
}

function makeMod(name: string, inject: readonly string[], apply: Component["apply"]): Component {
  return { name, inject, apply };
}

describe("Kernel event integration", () => {
  it("isolates Mod listener failures, keeps other listeners running, and reports ownership", async () => {
    const { kernel, reports } = setupKernel();
    const calls: string[] = [];
    await kernel.loadMod(
      makeMod("bad-listener-mod", ["testEvents"], (ctx) => {
        ctx.testEvents.events.on("ping", () => {
          calls.push("bad");
          throw new Error("listener boom");
        });
      }),
    );
    await kernel.loadMod(
      makeMod("good-listener-mod", ["testEvents"], (ctx) => {
        ctx.testEvents.events.on("ping", (label) => {
          calls.push(`good:${label}`);
        });
      }),
    );

    expect(() => kernel.ctx.testEvents.events.emit("ping", "x")).not.toThrow();
    expect(calls).toEqual(["bad", "good:x"]);

    const report = reports.find(
      (item) => item.modId === "bad-listener-mod" && item.event === "ping",
    );
    expect(report).toMatchObject({ stage: "runtime", event: "ping" });
    expect(errorMessage(report?.error)).toBe("listener boom");
    await kernel.dispose();
  });

  it("isolates emitAsync rejections and cascade listener errors while preserving host flow", async () => {
    const { kernel, reports } = setupKernel();
    const calls: string[] = [];
    let terminalCalled = false;

    await kernel.loadMod(
      makeMod("bad-listener-mod", ["testEvents"], (ctx) => {
        ctx.testEvents.events.on("asyncPing", async () => {
          throw new Error("async listener boom");
        });
        ctx.testEvents.events.on("number/before", () => {
          throw new Error("cascade listener boom");
        });
      }),
    );
    await kernel.loadMod(
      makeMod("good-listener-mod", ["testEvents"], (ctx) => {
        ctx.testEvents.events.on("asyncPing", async (label) => {
          calls.push(`good:${label}`);
        });
        ctx.testEvents.events.on("number/before", (value, next) => next() + value);
      }),
    );

    await expect(kernel.ctx.testEvents.events.emitAsync("asyncPing", "x")).resolves.toBeUndefined();
    expect(calls).toEqual(["good:x"]);

    const result = kernel.ctx.testEvents.events.cascade("number/before", 10, () => {
      terminalCalled = true;
      return 1;
    });
    expect(result).toBe(11);
    expect(terminalCalled).toBe(true);

    const messages = reports.map((report) => [
      report.modId,
      report.event,
      (report.error as Error).message,
    ]);
    expect(messages).toContainEqual(["bad-listener-mod", "asyncPing", "async listener boom"]);
    expect(messages).toContainEqual(["bad-listener-mod", "number/before", "cascade listener boom"]);
    await kernel.dispose();
  });

  it("keeps Mod attribution for listener errors arriving after the Mod unloaded", async () => {
    const { kernel, reports } = setupKernel();
    let rejectListener!: (error: Error) => void;
    await kernel.loadMod(
      makeMod("late-mod", ["testEvents"], (ctx) => {
        ctx.testEvents.events.on("ping", () => {
          return new Promise<void>((_resolve, reject) => {
            rejectListener = reject;
          });
        });
      }),
    );
    kernel.ctx.testEvents.events.emit("ping", "x");
    await kernel.unloadMod("late-mod");
    rejectListener(new Error("late listener boom"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const report = reports.find((item) => item.modId === "late-mod" && item.event === "ping");
    expect(report).toMatchObject({ modId: "late-mod", stage: "runtime", event: "ping" });
    expect(errorMessage(report?.error)).toBe("late listener boom");
    await kernel.dispose();
  });

  it("suspends community event listeners in vanilla mode and restores them afterwards", async () => {
    const { kernel } = setupKernel();
    const calls: string[] = [];
    const listenerMod = (name: string): Component =>
      makeMod(name, ["testEvents"], (ctx) => {
        ctx.testEvents.events.on("ping", () => calls.push(name));
      });
    await kernel.loadMod(listenerMod("official"), { official: true });
    await kernel.loadMod(listenerMod("community"));

    await kernel.setVanilla(true);
    kernel.ctx.testEvents.events.emit("ping", "x");
    expect(calls).toEqual(["official"]);

    await kernel.setVanilla(false);
    kernel.ctx.testEvents.events.emit("ping", "x");
    expect(calls).toEqual(["official", "official", "community"]);
    await kernel.dispose();
  });

  it("removes event listeners on unload and hot reload without stale listeners", async () => {
    const { kernel } = setupKernel();
    const seen: string[] = [];
    await kernel.loadMod(
      makeMod("event-mod", ["testEvents"], (ctx) => {
        ctx.testEvents.events.on("ping", (label) => seen.push(`v1:${label}`));
      }),
    );
    kernel.ctx.testEvents.events.emit("ping", "a");
    await kernel.unloadMod("event-mod");
    kernel.ctx.testEvents.events.emit("ping", "b");
    expect(seen).toEqual(["v1:a"]);
    await kernel.dispose();

    const scriptSeen: string[] = [];
    const globalStore = globalThis as { __loreEventTestLog?: string[] };
    globalStore.__loreEventTestLog = scriptSeen;
    const scriptKernel = new Kernel({
      onError: () => undefined,
      executeModScript: async (script) => {
        runInThisContext(script);
      },
    });
    const scriptTestEvents = new TestEventsService(scriptKernel.ctx, scriptKernel);
    void scriptTestEvents;
    let mounts = 0;
    const source = {
      read: async () => {
        mounts += 1;
        const version = mounts;
        return `globalThis.__LORE_MOD_LOADER__.register({
          id: "hot-events",
          factory: () => ({
            name: "hot-events",
            inject: ["testEvents"],
            apply(ctx) {
              ctx.testEvents.events.on("ping", (label) => {
                globalThis.__loreEventTestLog.push("v${version}:" + label);
              });
            },
          }),
        });`;
      },
    };
    await scriptKernel.loadModFromScript("hot-events", source, { revision: 1 });
    scriptKernel.ctx.testEvents.events.emit("ping", "a");
    await scriptKernel.reloadMod("hot-events");
    expect(mounts).toBe(2);
    scriptKernel.ctx.testEvents.events.emit("ping", "b");
    expect(scriptSeen).toEqual(["v1:a", "v2:b"]);
    await scriptKernel.dispose();
    delete globalStore.__loreEventTestLog;
  });
});

describe("Kernel commands service", () => {
  it("registers, queries and executes Mod commands with Mod ownership", async () => {
    const { kernel } = setupKernel();
    await kernel.loadMod(
      makeMod("command-mod", ["commands"], (ctx) => {
        ctx.commands.register({
          id: "cmd.greet",
          title: { "zh-CN": "问候" },
          description: { "zh-CN": "打招呼" },
          owner: "spoofed-owner",
          run: (name: string) => `hello ${name}`,
        });
      }),
    );

    expect(kernel.ctx.commands.has("cmd.greet")).toBe(true);
    expect(kernel.ctx.commands.get("cmd.greet")).toMatchObject({
      id: "cmd.greet",
      title: { "zh-CN": "问候" },
      description: { "zh-CN": "打招呼" },
      owner: "command-mod",
    });
    expect(kernel.ctx.commands.list().map((entry) => [entry.id, entry.owner])).toEqual([
      ["cmd.greet", "command-mod"],
    ]);
    await expect(kernel.ctx.commands.execute("cmd.greet", "lore")).resolves.toBe("hello lore");
    await expect(kernel.ctx.commands.run("cmd.greet", "world")).resolves.toBe("hello world");

    await kernel.dispose();
    expect(kernel.commands.list()).toHaveLength(0);
  });

  it("rejects duplicate ids, invalid definitions and unknown commands without replacing existing commands", async () => {
    const { kernel, reports } = setupKernel();
    await kernel.loadMod(
      makeMod("first-mod", ["commands"], (ctx) => {
        ctx.commands.register({ id: "dup", run: () => "first" });
      }),
    );

    expect(() => kernel.ctx.commands.register({ id: "dup", run: () => "second" })).toThrow(
      CommandError,
    );
    try {
      kernel.ctx.commands.register({ id: "dup", run: () => "second" });
    } catch (error) {
      expect(error).toMatchObject({ code: "duplicate-command", commandId: "dup" });
    }
    await expect(kernel.ctx.commands.execute("dup")).resolves.toBe("first");

    let invalidId: unknown;
    try {
      kernel.ctx.commands.register({ id: "", run: () => undefined });
    } catch (error) {
      invalidId = error;
    }
    expect(invalidId).toMatchObject({ code: "invalid-command" });
    let invalidRun: unknown;
    try {
      kernel.ctx.commands.register({ id: "bad-run", run: 42 as unknown as () => void });
    } catch (error) {
      invalidRun = error;
    }
    expect(invalidRun).toMatchObject({ code: "invalid-command" });
    let invalidTitle: unknown;
    try {
      kernel.ctx.commands.register({
        id: "bad-title",
        title: "not-localized" as never,
        run: () => undefined,
      });
    } catch (error) {
      invalidTitle = error;
    }
    expect(invalidTitle).toMatchObject({ code: "invalid-command" });
    let invalidDescription: unknown;
    try {
      kernel.ctx.commands.register({
        id: "bad-description",
        description: [] as never,
        run: () => undefined,
      });
    } catch (error) {
      invalidDescription = error;
    }
    expect(invalidDescription).toMatchObject({ code: "invalid-command" });
    await expect(kernel.ctx.commands.execute("missing")).rejects.toMatchObject({
      code: "unknown-command",
      commandId: "missing",
    });

    await expect(
      kernel.loadMod(
        makeMod("second-mod", ["commands"], (ctx) => {
          ctx.commands.register({ id: "dup", run: () => "second" });
        }),
      ),
    ).rejects.toMatchObject({ code: "load-failed" });
    expect(kernel.ctx.commands.list().map((entry) => [entry.id, entry.owner])).toEqual([
      ["dup", "first-mod"],
    ]);
    await expect(kernel.ctx.commands.execute("dup")).resolves.toBe("first");
    expect(reports.some((report) => report.modId === "second-mod" && report.stage === "load")).toBe(
      true,
    );
    await kernel.dispose();
  });

  it("supports explicit register disposal and unregister", () => {
    const { kernel } = setupKernel();
    const dispose = kernel.ctx.commands.register({ id: "manual", run: () => "v1" });
    expect(kernel.ctx.commands.has("manual")).toBe(true);
    dispose();
    expect(kernel.ctx.commands.has("manual")).toBe(false);
    kernel.ctx.commands.register({ id: "manual", run: () => "v2" });
    expect(kernel.ctx.commands.unregister("manual")).toBe(true);
    expect(kernel.ctx.commands.unregister("manual")).toBe(false);
  });

  it("reports command handler failures with Mod ownership and rethrows", async () => {
    const { kernel, reports } = setupKernel();
    await kernel.loadMod(
      makeMod("failing-command-mod", ["commands"], (ctx) => {
        ctx.commands.register({
          id: "cmd.sync-fail",
          run: () => {
            throw new Error("sync command boom");
          },
        });
        ctx.commands.register({
          id: "cmd.async-fail",
          run: async () => {
            await Promise.resolve();
            throw new Error("async command boom");
          },
        });
        ctx.commands.register({ id: "cmd.ok", run: () => "ok" });
      }),
    );

    await expect(kernel.ctx.commands.execute("cmd.sync-fail")).rejects.toThrow("sync command boom");
    await expect(kernel.ctx.commands.execute("cmd.async-fail")).rejects.toThrow(
      "async command boom",
    );
    await expect(kernel.ctx.commands.execute("cmd.ok")).resolves.toBe("ok");

    const syncReport = reports.find(
      (report) => report.modId === "failing-command-mod" && report.commandId === "cmd.sync-fail",
    );
    expect(syncReport).toMatchObject({ stage: "runtime", commandId: "cmd.sync-fail" });
    expect(errorMessage(syncReport?.error)).toBe("sync command boom");
    const asyncReport = reports.find(
      (report) => report.modId === "failing-command-mod" && report.commandId === "cmd.async-fail",
    );
    expect(asyncReport).toMatchObject({ stage: "runtime", commandId: "cmd.async-fail" });
    expect(errorMessage(asyncReport?.error)).toBe("async command boom");
    await kernel.dispose();
  });

  it("cleans up commands on unload and hot reload without residual entries", async () => {
    const { kernel } = setupKernel();
    await kernel.loadMod(
      makeMod("unload-mod", ["commands"], (ctx) => {
        ctx.commands.register({ id: "cmd.unload", run: () => "x" });
      }),
    );
    expect(kernel.ctx.commands.has("cmd.unload")).toBe(true);
    await kernel.unloadMod("unload-mod");
    expect(kernel.ctx.commands.has("cmd.unload")).toBe(false);
    await expect(kernel.ctx.commands.execute("cmd.unload")).rejects.toMatchObject({
      code: "unknown-command",
    });
    await kernel.dispose();

    const scriptKernel = new Kernel({
      onError: () => undefined,
      executeModScript: async (script) => {
        runInThisContext(script);
      },
    });
    let reads = 0;
    const source = {
      read: async () => {
        reads += 1;
        const version = reads;
        return `globalThis.__LORE_MOD_LOADER__.register({
          id: "hot-cmd",
          factory: () => ({
            name: "hot-cmd",
            inject: ["commands"],
            apply(ctx) {
              ctx.commands.register({ id: "cmd.hot", run: () => "v${version}" });
            },
          }),
        });`;
      },
    };
    await scriptKernel.loadModFromScript("hot-cmd", source, { revision: 1 });
    expect(scriptKernel.ctx.commands.list().map((entry) => [entry.id, entry.owner])).toEqual([
      ["cmd.hot", "hot-cmd"],
    ]);
    await expect(scriptKernel.ctx.commands.execute("cmd.hot")).resolves.toBe("v1");
    await scriptKernel.reloadMod("hot-cmd");
    expect(reads).toBe(2);
    expect(scriptKernel.ctx.commands.list().map((entry) => [entry.id, entry.owner])).toEqual([
      ["cmd.hot", "hot-cmd"],
    ]);
    await expect(scriptKernel.ctx.commands.execute("cmd.hot")).resolves.toBe("v2");
    await scriptKernel.dispose();
  });

  it("includes event and command identifiers in formatted kernel errors", () => {
    const base = {
      modId: "mod-a",
      fiberName: "mod-a",
      componentName: "ModA",
      stage: "runtime" as const,
      error: new Error("boom"),
    };
    expect(formatKernelError({ ...base, event: "ping" })).toBe(
      "[lore:kernel] mod-a failed during runtime (event: ping): boom",
    );
    expect(formatKernelError({ ...base, commandId: "cmd.id" })).toBe(
      "[lore:kernel] mod-a failed during runtime (command: cmd.id): boom",
    );
  });

  it("keeps official commands and suspends community commands in vanilla mode", async () => {
    const { kernel } = setupKernel();
    await kernel.loadMod(commandMod("official", "official-result"), { official: true });
    await kernel.loadMod(commandMod("community", "community-result"));
    expect(
      kernel.ctx.commands
        .list()
        .map((entry) => entry.id)
        .toSorted(),
    ).toEqual(["cmd.community", "cmd.official"]);

    await kernel.setVanilla(true);
    expect(kernel.ctx.commands.list().map((entry) => [entry.id, entry.owner])).toEqual([
      ["cmd.official", "official"],
    ]);
    await expect(kernel.ctx.commands.execute("cmd.official")).resolves.toBe("official-result");
    await expect(kernel.ctx.commands.execute("cmd.community")).rejects.toMatchObject({
      code: "unknown-command",
    });

    await kernel.setVanilla(false);
    expect(
      kernel.ctx.commands
        .list()
        .map((entry) => entry.id)
        .toSorted(),
    ).toEqual(["cmd.community", "cmd.official"]);
    await expect(kernel.ctx.commands.execute("cmd.community")).resolves.toBe("community-result");
    await kernel.dispose();
  });
});
