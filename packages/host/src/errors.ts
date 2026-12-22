export class HostError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "HostError";
    this.code = code;
  }
}

export function toHostError(error: unknown): HostError {
  if (error instanceof HostError) {
    return error;
  }
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const code = typeof record.code === "string" ? record.code : "unknown";
    const message = typeof record.message === "string" ? record.message : JSON.stringify(error);
    return new HostError(code, message);
  }
  return new HostError("unknown", String(error));
}
