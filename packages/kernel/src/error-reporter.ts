import type { Fiber } from "cordis";

import type { EventListenerErrorInfo } from "@loreapp/mod-api";

import type { CommandExecutionError } from "./commands-service";
import type { EditorServiceError } from "./editor-service";
import {
  formatKernelError,
  type KernelErrorReport,
  type KernelErrorStage,
  type ModLoadError,
} from "./errors";

const MAX_REPORTS = 200;

export interface KernelErrorReporterOptions {
  readonly onError?: (report: KernelErrorReport) => void;
  /** Resolve a Cordis fiber (including child fibers) to its owning Mod id. */
  readonly resolveFiberOwner: (fiber: Fiber) => string | null;
  /** Find the current fiber of a Mod id, for service error attribution. */
  readonly findFiber: (modId: string) => Fiber | null;
}

function fiberState(fiber: Fiber): string {
  return String(fiber.state);
}

function stageForFiber(fiber: Fiber): KernelErrorStage {
  const state = fiberState(fiber);
  if (state === "FAILED" || state === "LOADING" || state === "VALIDATING" || state === "PENDING") {
    return "load";
  }
  if (state === "UNLOADING" || state === "DISPOSED") {
    return "dispose";
  }
  return "runtime";
}

/**
 * Bounded kernel error log plus the reporting adapters for Cordis fibers and
 * host services. Ownership stays with the kernel via injected callbacks.
 */
export class KernelErrorReporter {
  private readonly reports: KernelErrorReport[] = [];
  private readonly onError: ((report: KernelErrorReport) => void) | undefined;
  private readonly resolveFiberOwner: (fiber: Fiber) => string | null;
  private readonly findFiber: (modId: string) => Fiber | null;

  constructor(options: KernelErrorReporterOptions) {
    this.onError = options.onError;
    this.resolveFiberOwner = options.resolveFiberOwner;
    this.findFiber = options.findFiber;
  }

  get errorReports(): readonly KernelErrorReport[] {
    return [...this.reports];
  }

  report(report: KernelErrorReport): void {
    this.reports.push(report);
    if (this.reports.length > MAX_REPORTS) {
      this.reports.splice(0, this.reports.length - MAX_REPORTS);
    }
    const line = formatKernelError(report);
    if (this.onError) {
      try {
        this.onError(report);
        return;
      } catch (callbackError) {
        console.error(line, report.error, "onError callback failed:", callbackError);
        return;
      }
    }
    console.error(line, report.error);
  }

  reportFiberError(fiber: Fiber, error: unknown): void {
    this.report({
      modId: this.resolveFiberOwner(fiber),
      fiberName: fiber.name || null,
      componentName: fiber.runtime?.name ?? null,
      stage: stageForFiber(fiber),
      error,
    });
  }

  reportLoadError(id: string, error: ModLoadError): void {
    this.report({
      modId: id,
      fiberName: null,
      componentName: null,
      stage: "load",
      error,
    });
  }

  reportListenerError(info: EventListenerErrorInfo): void {
    const fiber = info.owner.fiber;
    this.report({
      modId: this.resolveFiberOwner(fiber),
      fiberName: fiber.name || null,
      componentName: fiber.runtime?.name ?? null,
      stage: "runtime",
      error: info.error,
      event: info.event,
    });
  }

  reportCommandError(info: CommandExecutionError): void {
    const fiber = info.owner === null ? null : this.findFiber(info.owner);
    this.report({
      modId: info.owner,
      fiberName: fiber?.name || null,
      componentName: fiber?.runtime?.name ?? null,
      stage: "runtime",
      error: info.error,
      commandId: info.commandId,
    });
  }

  reportEditorError(info: EditorServiceError): void {
    const fiber = info.owner === null ? null : this.findFiber(info.owner);
    this.report({
      modId: info.owner,
      fiberName: fiber?.name || null,
      componentName: fiber?.runtime?.name ?? null,
      stage: "runtime",
      error: info.error,
      event: info.event,
    });
  }
}
