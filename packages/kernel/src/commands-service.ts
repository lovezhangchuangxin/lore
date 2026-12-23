import { Service, type Context } from "cordis";

import {
  CommandError,
  LocalizedTextSchema,
  type CommandEntry,
  type CommandHandler,
  type CommandInput,
  type CommandsApi,
} from "@loreapp/mod-api";

export type CommandOwnerResolver = (ctx: Context) => string | null;

export interface CommandExecutionError {
  readonly commandId: string;
  readonly owner: string | null;
  readonly error: unknown;
}

export type CommandErrorReporter = (info: CommandExecutionError) => void;

interface StoredCommand {
  readonly id: string;
  readonly title: CommandEntry["title"];
  readonly description: CommandEntry["description"];
  readonly owner: string | null;
  readonly handler: CommandHandler;
  readonly seq: number;
}

function validateCommand(command: CommandInput): void {
  if (typeof command !== "object" || command === null) {
    throw new CommandError("invalid-command", "", "command definition must be an object");
  }
  if (typeof command.id !== "string" || command.id.length === 0) {
    throw new CommandError("invalid-command", "", "command id must be a non-empty string");
  }
  if (typeof command.run !== "function") {
    throw new CommandError(
      "invalid-command",
      command.id,
      `command run must be a function: ${command.id}`,
    );
  }
  for (const field of ["title", "description"] as const) {
    const value = command[field];
    if (value !== undefined && !LocalizedTextSchema.safeParse(value).success) {
      throw new CommandError(
        "invalid-command",
        command.id,
        `command ${field} must be localized text: ${command.id}`,
      );
    }
  }
}

/**
 * Cordis command registry. Registrations are effects on the caller's fiber, so
 * Mod unload / reload / vanilla suspension removes commands automatically.
 */
export class CommandsService extends Service implements CommandsApi {
  private readonly entries = new Map<string, StoredCommand>();
  private readonly resolveOwner: CommandOwnerResolver;
  private readonly reportError: CommandErrorReporter;
  private seq = 0;

  constructor(
    ctx: Context,
    resolveOwner: CommandOwnerResolver = () => null,
    reportError: CommandErrorReporter = () => undefined,
  ) {
    super(ctx, "commands");
    this.resolveOwner = resolveOwner;
    this.reportError = reportError;
  }

  register(command: CommandInput): () => void {
    validateCommand(command);
    const owner = this.resolveOwner(this.ctx) ?? command.owner ?? null;
    return this.ctx.effect(() => {
      if (this.entries.has(command.id)) {
        throw new CommandError(
          "duplicate-command",
          command.id,
          `command id already registered: ${command.id}`,
        );
      }
      const entry: StoredCommand = {
        id: command.id,
        title: command.title ?? null,
        description: command.description ?? null,
        owner,
        handler: command.run,
        seq: ++this.seq,
      };
      this.entries.set(command.id, entry);
      return () => {
        if (this.entries.get(command.id) === entry) {
          this.entries.delete(command.id);
        }
      };
    }, `commands.register(${command.id})`);
  }

  unregister(id: string): boolean {
    return this.entries.delete(id);
  }

  get(id: string): CommandEntry | undefined {
    const entry = this.entries.get(id);
    return entry === undefined ? undefined : this.publicEntry(entry);
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  list(): readonly CommandEntry[] {
    return Object.freeze([...this.entries.values()].map((entry) => this.publicEntry(entry)));
  }

  async execute<T = unknown>(id: string, ...args: unknown[]): Promise<T> {
    const entry = this.entries.get(id);
    if (entry === undefined) {
      throw new CommandError("unknown-command", id, `command is not registered: ${id}`);
    }
    try {
      return (await entry.handler(...args)) as T;
    } catch (error) {
      try {
        this.reportError({ commandId: id, owner: entry.owner, error });
      } catch (reportError) {
        console.error("[lore:commands] command error reporter failed", reportError);
      }
      throw error;
    }
  }

  async run<T = unknown>(id: string, ...args: unknown[]): Promise<T> {
    return this.execute<T>(id, ...args);
  }

  /** Clear the registry; used when the kernel disposes. */
  disposeRegistry(): void {
    this.entries.clear();
  }

  private publicEntry(entry: StoredCommand): CommandEntry {
    return Object.freeze({
      id: entry.id,
      title: entry.title,
      description: entry.description,
      owner: entry.owner,
      seq: entry.seq,
    });
  }
}
