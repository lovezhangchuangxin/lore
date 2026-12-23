import type { SlotEntry, SlotEntryInput, SlotKindOf, SlotName } from "@loreapp/ui-slots";

/**
 * Slot service surface exposed to Mods. `@loreapp/kernel` provides the
 * implementation; declaring it here lets Mods stay typed without depending on
 * the kernel package.
 */
export interface SlotsApi {
  declare<K extends SlotName>(name: K, kind: SlotKindOf<K>): () => void;
  register<K extends SlotName>(input: SlotEntryInput<K>): () => void;
  snapshot<K extends SlotName>(name: K): readonly SlotEntry<K>[];
  subscribe(listener: () => void): () => void;
  applyChain(name: string, value: unknown): unknown;
}

declare module "cordis" {
  interface Context {
    slots: SlotsApi;
  }
}
