export type KernelErrorStage = "load" | "runtime" | "dispose";

/** Structured error report emitted by the kernel for load, runtime and cleanup failures. */
export interface KernelErrorReport {
  readonly modId: string | null;
  readonly fiberName: string | null;
  readonly componentName: string | null;
  readonly stage: KernelErrorStage;
  readonly error: unknown;
  readonly missing?: readonly string[];
  /** Event name for isolated listener failures. */
  readonly event?: string;
  /** Command id for command handler failures. */
  readonly commandId?: string;
}

export type ModLoadErrorCode =
  | "already-loaded"
  | "unknown-mod"
  | "missing-dependencies"
  | "missing-shared-module"
  | "load-failed"
  | "invalid-module"
  | "disposed";

export class ModLoadError extends Error {
  readonly code: ModLoadErrorCode;
  readonly modId: string;
  readonly missing?: readonly string[];

  constructor(
    code: ModLoadErrorCode,
    modId: string,
    message: string,
    options: { cause?: unknown; missing?: readonly string[] } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ModLoadError";
    this.code = code;
    this.modId = modId;
    if (options.missing !== undefined) {
      this.missing = options.missing;
    }
  }
}

export function formatKernelError(report: KernelErrorReport): string {
  const target = report.modId ?? report.fiberName ?? "kernel";
  const detail = report.error instanceof Error ? report.error.message : String(report.error);
  const context =
    report.commandId !== undefined
      ? ` (command: ${report.commandId})`
      : report.event !== undefined
        ? ` (event: ${report.event})`
        : "";
  const missing =
    report.missing && report.missing.length > 0 ? ` (missing: ${report.missing.join(", ")})` : "";
  return `[lore:kernel] ${target} failed during ${report.stage}${context}${missing}: ${detail}`;
}
