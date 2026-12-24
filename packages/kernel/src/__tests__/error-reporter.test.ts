import { describe, expect, it, vi } from "vitest";

import type { Fiber } from "cordis";

import { KernelErrorReporter } from "../error-reporter";
import { ModLoadError, type KernelErrorReport } from "../errors";

function report(modId: string): KernelErrorReport {
  return {
    modId,
    fiberName: null,
    componentName: null,
    stage: "runtime",
    error: new Error(modId),
  };
}

function fakeFiber(state: string): Fiber {
  return {
    id: 1,
    name: "mod-fiber",
    state,
    runtime: { name: "ModComponent" },
  } as unknown as Fiber;
}

describe("KernelErrorReporter", () => {
  it("keeps only the latest 200 reports", () => {
    const handedToHost: KernelErrorReport[] = [];
    const reporter = new KernelErrorReporter({
      onError: (entry) => handedToHost.push(entry),
      resolveFiberOwner: () => null,
      findFiber: () => null,
    });

    for (let index = 0; index < 205; index += 1) {
      reporter.report(report(String(index)));
    }

    expect(handedToHost).toHaveLength(205);
    expect(reporter.errorReports).toHaveLength(200);
    expect(reporter.errorReports[0]?.modId).toBe("5");
    expect(reporter.errorReports.at(-1)?.modId).toBe("204");
  });

  it("falls back to console.error when the onError callback throws", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reporter = new KernelErrorReporter({
      onError: () => {
        throw new Error("callback boom");
      },
      resolveFiberOwner: () => null,
      findFiber: () => null,
    });
    try {
      reporter.report(report("mod-bad"));
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(reporter.errorReports).toHaveLength(1);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("attributes fiber, listener, command, editor and load errors", () => {
    const fiber = fakeFiber("PENDING");
    const reporter = new KernelErrorReporter({
      onError: () => undefined,
      resolveFiberOwner: (candidate) => (candidate === fiber ? "mod-a" : null),
      findFiber: (id) => (id === "mod-a" ? fiber : null),
    });
    const error = new Error("failed");

    reporter.reportFiberError(fiber, error);
    reporter.reportListenerError({
      event: "change",
      owner: { fiber } as never,
      error,
    });
    reporter.reportCommandError({ commandId: "cmd", owner: "mod-a", error });
    reporter.reportEditorError({
      owner: "mod-a",
      documentId: "doc",
      event: "editor.decoration",
      error,
    });
    reporter.reportLoadError("bad-mod", new ModLoadError("load-failed", "bad-mod", "failed"));

    expect(reporter.errorReports).toMatchObject([
      {
        modId: "mod-a",
        fiberName: "mod-fiber",
        componentName: "ModComponent",
        stage: "load",
        error,
      },
      {
        modId: "mod-a",
        fiberName: "mod-fiber",
        componentName: "ModComponent",
        stage: "runtime",
        event: "change",
        error,
      },
      {
        modId: "mod-a",
        fiberName: "mod-fiber",
        componentName: "ModComponent",
        stage: "runtime",
        commandId: "cmd",
        error,
      },
      {
        modId: "mod-a",
        fiberName: "mod-fiber",
        componentName: "ModComponent",
        stage: "runtime",
        event: "editor.decoration",
        error,
      },
      {
        modId: "bad-mod",
        fiberName: null,
        componentName: null,
        stage: "load",
      },
    ]);
  });
});
