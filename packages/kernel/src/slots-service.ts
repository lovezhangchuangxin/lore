import { Service, type Context } from "cordis";

import type { SlotsApi } from "@loreapp/mod-api";
import {
  SlotRegistry,
  type SlotEntry,
  type SlotEntryInput,
  type SlotKindOf,
  type SlotName,
} from "@loreapp/ui-slots";

export type SlotOwnerResolver = (ctx: Context) => string | null;

/**
 * Cordis service wrapper around the framework-agnostic SlotRegistry. All
 * registrations are effects on the caller's fiber so disabling or reloading a
 * Mod removes its entries automatically.
 */
export class SlotsService extends Service implements SlotsApi {
  private readonly registry = new SlotRegistry();
  private readonly resolveOwner: SlotOwnerResolver;

  constructor(ctx: Context, resolveOwner: SlotOwnerResolver = () => null) {
    super(ctx, "slots");
    this.resolveOwner = resolveOwner;
  }

  declare<K extends SlotName>(name: K, kind: SlotKindOf<K>): () => void {
    return this.ctx.effect(() => this.registry.declare(name, kind), `slots.declare(${name})`);
  }

  register<K extends SlotName>(input: SlotEntryInput<K>): () => void {
    const owner = this.resolveOwner(this.ctx) ?? input.owner;
    const entry: SlotEntryInput<K> = owner === undefined ? input : { ...input, owner };
    return this.ctx.effect(
      () => this.registry.register(entry),
      `slots.register(${input.name}#${input.id ?? "default"})`,
    );
  }

  snapshot<K extends SlotName>(name: K): readonly SlotEntry<K>[] {
    return this.registry.snapshot(name);
  }

  subscribe(listener: () => void): () => void {
    return this.registry.subscribe(listener);
  }

  applyChain(name: string, value: unknown): unknown {
    return this.registry.applyChain(name, value);
  }

  /** Underlying registry for renderers (e.g. the Vue slot renderer). */
  getRegistry(): SlotRegistry {
    return this.registry;
  }
}
