// Resolve Cordis before the service modules augment its Context interface.
export { defineMod, type ModContext, type ModDefinition } from "./definition";
export * from "./commands";
export * from "./context";
export * from "./documents";
export * from "./editor";
export * from "./events";
export * from "./schemas";
export * from "./search";
export * from "./slots";

export type {
  SlotComponent,
  SlotEntry,
  SlotEntryInput,
  SlotKind,
  SlotKindOf,
  SlotMap,
  SlotName,
  SlotSpec,
} from "@loreapp/ui-slots";
