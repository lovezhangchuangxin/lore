import { Context } from "cordis";

type CordisContext = InstanceType<typeof Context> & Context;

export * from "./commands";
export * from "./context";
export * from "./documents";
export * from "./editor";
export * from "./events";
export * from "./schemas";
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

type ServiceKey = keyof Context & string;
/** Services that Mods must declare in `inject` before using them. */
type ModServiceKey = "slots" | "commands" | "documents" | "editor";

/**
 * Context passed to a Mod's `apply`: injected services are visible, other
 * host services are hidden from the type checker.
 */
export type ModContext<TInject extends readonly ServiceKey[] = []> = Omit<
  CordisContext,
  Exclude<ModServiceKey, TInject[number]>
>;

export interface ModDefinition<TInject extends readonly ServiceKey[] = readonly ServiceKey[]> {
  /** Unique Mod id (the npm package name for installed Mods). */
  readonly name: string;
  /** Host services that must be available before `apply` runs. */
  readonly inject?: TInject;
  apply(ctx: ModContext<TInject>, config?: unknown): unknown;
}

/**
 * Identity helper that gives Mod authors contextual typing for `inject` and
 * `apply`. Runtime loading is still handled by `@loreapp/kernel` and Cordis.
 */
export function defineMod<const TInject extends readonly ServiceKey[] = []>(
  mod: ModDefinition<TInject>,
): ModDefinition<TInject> {
  return mod;
}
