import type { LocalizedText } from "./schemas";

export type CommandHandler<T = unknown> = (...args: any[]) => T | Promise<T>;

/** Registration input for the `commands` service. */
export interface CommandInput {
  /** Unique command id, e.g. `"@loreapp/mod-word-count/refresh"`. */
  readonly id: string;
  /** Optional localized label for menus and command palettes. */
  readonly title?: LocalizedText;
  readonly description?: LocalizedText;
  /** Command implementation. Arguments are forwarded from `execute()`. */
  readonly run: CommandHandler;
  /** Owner fallback for host registrations; Mod registrations are attributed by the kernel. */
  readonly owner?: string;
}

/** Read-only command descriptor returned by queries. */
export interface CommandEntry {
  readonly id: string;
  readonly title: LocalizedText | null;
  readonly description: LocalizedText | null;
  readonly owner: string | null;
  /** Monotonic registration sequence. */
  readonly seq: number;
}

export type CommandErrorCode = "invalid-command" | "duplicate-command" | "unknown-command";

export class CommandError extends Error {
  readonly code: CommandErrorCode;
  readonly commandId: string;

  constructor(code: CommandErrorCode, commandId: string, message: string) {
    super(message);
    this.name = "CommandError";
    this.code = code;
    this.commandId = commandId;
  }
}

/**
 * Command registry exposed to Mods through `ctx.commands`.
 * Registrations are effects on the caller's fiber and disappear on unload,
 * hot reload or vanilla suspension.
 */
export interface CommandsApi {
  register(command: CommandInput): () => void;
  /** Remove a registered command explicitly; the registration disposer becomes a no-op. */
  unregister(id: string): boolean;
  get(id: string): CommandEntry | undefined;
  has(id: string): boolean;
  /** Snapshot of registered commands in registration order. */
  list(): readonly CommandEntry[];
  execute<T = unknown>(id: string, ...args: unknown[]): Promise<T>;
  /** Alias for {@link execute}. */
  run<T = unknown>(id: string, ...args: unknown[]): Promise<T>;
}

declare module "cordis" {
  interface Context {
    commands: CommandsApi;
  }
}
