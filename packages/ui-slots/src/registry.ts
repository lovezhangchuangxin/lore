/**
 * Framework-agnostic typed slot core. See docs/architecture/frontend.md §4 and
 * docs/architecture/mod-system.md §4.
 */

export type SlotKind = "single" | "list" | "keyed" | "chain" | "hoc";

const SLOT_KINDS: readonly SlotKind[] = ["single", "list", "keyed", "chain", "hoc"];

/** A value that can be rendered by a UI layer (Vue component, wrapper, etc.). */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export type SlotComponent = object | ((...args: never[]) => unknown);

export interface SlotSpec {
  kind: SlotKind;
  props?: unknown;
  /** Expected type of the entry value. */
  value?: unknown;
  /** Expected metadata attached to entries; declaring it makes `meta` required. */
  meta?: unknown;
}

/**
 * Slot declarations are merged into this interface by the shell and by
 * `@loreapp/mod-api` via module augmentation.
 */
export interface SlotMap {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
}

export type SlotName = keyof SlotMap & string;

export type SlotKindOf<K extends SlotName> = SlotMap[K] extends { kind: infer T extends SlotKind }
  ? T
  : never;

type SlotValue<K extends SlotName> = SlotMap[K] extends { value: infer V } ? V : unknown;

type SlotMetaInput<K extends SlotName> = SlotMap[K] extends { meta: infer M }
  ? { readonly meta: M }
  : { readonly meta?: unknown };

export type SlotEntryInput<K extends SlotName = SlotName> = {
  readonly name: K;
  /**
   * Unique identifier within the slot. Required for list / keyed / chain / hoc
   * slots; `single` slots default to `"default"`.
   */
  readonly id?: string;
  /** Lower values come first; registration order breaks ties. */
  readonly order?: number;
  /** Mod ID or built-in feature name used for error attribution. */
  readonly owner?: string;
  /** Component, wrapper, or transform, depending on the slot kind. */
  readonly value: SlotValue<K>;
} & SlotMetaInput<K>;

export interface SlotEntry<K extends SlotName = SlotName> {
  readonly name: K;
  readonly kind: SlotKind;
  readonly id: string;
  readonly order: number;
  readonly owner: string | null;
  readonly meta: unknown;
  readonly value: unknown;
  /** Monotonic registration sequence, stable for the lifetime of an entry. */
  readonly seq: number;
}

export type SlotErrorCode =
  | "unknown-slot"
  | "slot-already-declared"
  | "invalid-kind"
  | "invalid-entry"
  | "duplicate-entry";

export class SlotError extends Error {
  readonly code: SlotErrorCode;

  constructor(code: SlotErrorCode, message: string) {
    super(message);
    this.name = "SlotError";
    this.code = code;
  }
}

const DEFAULT_SINGLE_ID = "default";

/**
 * Holds slot declarations and entries. `snapshot()` always returns a frozen
 * array of frozen entries so renderers can rely on immutable updates.
 */
export class SlotRegistry {
  private readonly declarations = new Map<string, SlotKind>();
  private readonly entries = new Map<string, SlotEntry[]>();
  private readonly listeners = new Set<() => void>();
  private seq = 0;

  declare<K extends SlotName>(name: K, kind: SlotKindOf<K>): () => void {
    if (this.declarations.has(name)) {
      throw new SlotError("slot-already-declared", `slot already declared: ${name}`);
    }
    if (!SLOT_KINDS.includes(kind)) {
      throw new SlotError("invalid-kind", `unknown slot kind for ${name}: ${String(kind)}`);
    }
    this.declarations.set(name, kind);
    this.notify();
    return () => {
      if (this.declarations.get(name) !== kind) {
        return;
      }
      this.declarations.delete(name);
      if (this.entries.delete(name)) {
        this.notify();
      }
    };
  }

  isDeclared(name: string): boolean {
    return this.declarations.has(name);
  }

  kindOf(name: string): SlotKind | undefined {
    return this.declarations.get(name);
  }

  register<K extends SlotName>(input: SlotEntryInput<K>): () => void {
    const kind = this.declarations.get(input.name);
    if (kind === undefined) {
      throw new SlotError("unknown-slot", `slot is not declared: ${input.name}`);
    }

    const rawId = input.id ?? (kind === "single" ? DEFAULT_SINGLE_ID : undefined);
    if (rawId === undefined || rawId.length === 0) {
      throw new SlotError("invalid-entry", `slot entry needs a non-empty id: ${input.name}`);
    }
    const order = input.order ?? 0;
    if (!Number.isFinite(order)) {
      throw new SlotError("invalid-entry", `slot entry order must be finite: ${input.name}`);
    }
    if (kind === "chain" && typeof input.value !== "function") {
      throw new SlotError("invalid-entry", `chain entry must be callable: ${input.name}#${rawId}`);
    }

    const list = this.entries.get(input.name) ?? [];
    if (kind === "single" && list.length > 0) {
      throw new SlotError(
        "duplicate-entry",
        `single slot entry already registered: ${input.name}#${list[0]?.id ?? ""}`,
      );
    }
    if (list.some((entry) => entry.id === rawId)) {
      throw new SlotError(
        "duplicate-entry",
        `slot entry id already registered: ${input.name}#${rawId}`,
      );
    }

    const seq = ++this.seq;
    const entry: SlotEntry = Object.freeze({
      name: input.name,
      kind,
      id: rawId,
      order,
      owner: input.owner ?? null,
      meta: input.meta ?? null,
      value: input.value,
      seq,
    });
    const next = [...list, entry].toSorted((a, b) => a.order - b.order || a.seq - b.seq);
    this.entries.set(input.name, next);
    this.notify();

    let disposed = false;
    return () => {
      if (disposed) {
        return;
      }
      disposed = true;
      const current = this.entries.get(input.name);
      if (!current) {
        return;
      }
      const remaining = current.filter((item) => item.seq !== seq);
      if (remaining.length === current.length) {
        return;
      }
      if (remaining.length === 0) {
        this.entries.delete(input.name);
      } else {
        this.entries.set(input.name, remaining);
      }
      this.notify();
    };
  }

  snapshot<K extends SlotName>(name: K): readonly SlotEntry<K>[] {
    const list = this.entries.get(name) ?? [];
    return Object.freeze([...list]) as readonly SlotEntry<K>[];
  }

  /**
   * Run the transforms registered on a `chain` slot in order. The initial value
   * is returned unchanged when the slot is empty.
   */
  applyChain(name: string, value: unknown): unknown {
    if (this.declarations.get(name) !== "chain") {
      throw new SlotError("unknown-slot", `not a declared chain slot: ${name}`);
    }
    let current = value;
    for (const entry of this.entries.get(name) ?? []) {
      if (typeof entry.value !== "function") {
        throw new SlotError("invalid-entry", `chain entry is not callable: ${name}#${entry.id}`);
      }
      try {
        current = (entry.value as (input: unknown) => unknown)(current);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new SlotError(
          "invalid-entry",
          `chain entry failed: ${name}#${entry.id} (owner=${entry.owner ?? "unknown"}): ${detail}`,
        );
      }
    }
    return current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.declarations.clear();
    this.entries.clear();
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error("[lore:ui-slots] listener failed", error);
      }
    }
  }
}
