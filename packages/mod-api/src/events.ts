import { EventEmitter, type Fiber } from "cordis";

/** Cordis context surface needed for listener ownership and effects. */
export interface EventContext {
  readonly fiber: Fiber;
  effect(callback: () => () => void, label?: string): () => void;
}

/**
 * Runtime base for Cordis context tracing; casting the constructor here keeps
 * the wrapper's clean string-keyed method signatures independent from
 * Cordis's internal `EventEmitter` overloads.
 */
const EventEmitterBase = EventEmitter as unknown as new (
  ctx: unknown,
  options?: { label?: string },
) => object;

/** Event signatures keyed by event name. */
export type EventMap = Record<string, (...args: any[]) => any>;

/** Structural constraint that accepts both type literals and augmented interfaces. */
export type EventDefinitions<Events> = {
  [K in keyof Events]: (...args: any[]) => any;
};

export type EventName<Events extends EventDefinitions<Events>> = keyof Events & string;

type EventParameters<Listener> = Listener extends (...args: infer Params) => any ? Params : never;

type CascadeEventArgs<Listener> =
  EventParameters<Listener> extends [...infer Rest, any] ? Rest : [];

type EventReturn<Listener> = Listener extends (...args: any[]) => infer Result ? Result : never;

type CascadeTerminal<Listener> = (...args: CascadeEventArgs<Listener>) => EventReturn<Listener>;

export interface EventListenerOptions {
  /** Insert the listener before existing listeners for the same event. */
  readonly prepend?: boolean;
}

export interface EventListenerErrorInfo {
  readonly event: string;
  /** Context that registered the failing listener (the Mod's context at use site). */
  readonly owner: EventContext;
  readonly error: unknown;
}

export interface DefineEventsOptions {
  /** Prefix for the effect labels of registered listeners. */
  readonly label?: string;
  /** Called when a listener throws synchronously or rejects asynchronously. */
  readonly onListenerError?: (info: EventListenerErrorInfo) => void;
}

/**
 * Typed event surface exposed to Mods. Dispatch methods isolate listener
 * failures: one failing listener never aborts the caller or other listeners.
 */
export interface EventsApi<Events extends EventDefinitions<Events>> {
  on<K extends EventName<Events>>(
    name: K,
    listener: Events[K],
    options?: EventListenerOptions,
  ): () => void;
  once<K extends EventName<Events>>(
    name: K,
    listener: Events[K],
    options?: EventListenerOptions,
  ): () => void;
  emit<K extends EventName<Events>>(name: K, ...args: Parameters<Events[K]>): void;
  emitAsync<K extends EventName<Events>>(name: K, ...args: Parameters<Events[K]>): Promise<void>;
  bail<K extends EventName<Events>>(
    name: K,
    ...args: Parameters<Events[K]>
  ): ReturnType<Events[K]> | undefined;
  bailAsync<K extends EventName<Events>>(
    name: K,
    ...args: Parameters<Events[K]>
  ): Promise<Awaited<ReturnType<Events[K]>> | undefined>;
  cascade<K extends EventName<Events>>(
    name: K,
    ...args: [...CascadeEventArgs<Events[K]>, CascadeTerminal<Events[K]>]
  ): ReturnType<Events[K]>;
  /** Remove all listeners registered on this emitter. */
  dispose(): void;
}

export type EventsEmitter<Events extends EventDefinitions<Events>> = EventsApi<Events>;

interface ListenerHook {
  readonly name: PropertyKey;
  readonly listener: (...args: any[]) => any;
  readonly owner: EventContext;
  removed: boolean;
}

interface EventsState {
  readonly hooks: Map<PropertyKey, ListenerHook[]>;
  readonly label: string;
  readonly onListenerError?: (info: EventListenerErrorInfo) => void;
  disposed: boolean;
}

const STATE = Symbol("lore.mod-api.events");

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function stateOf(emitter: object): EventsState {
  const state = (emitter as Record<symbol, EventsState | undefined>)[STATE];
  if (state === undefined) {
    throw new Error("event emitter is not initialized");
  }
  return state;
}

function contextOf(emitter: object): EventContext {
  const ctx = (emitter as { readonly ctx?: EventContext }).ctx;
  if (ctx === undefined || typeof ctx.effect !== "function") {
    throw new Error("defineEvents requires a Cordis context");
  }
  return ctx;
}

function reportListenerError(state: EventsState, hook: ListenerHook, error: unknown): void {
  const info: EventListenerErrorInfo = { event: String(hook.name), owner: hook.owner, error };
  try {
    if (state.onListenerError) {
      state.onListenerError(info);
      return;
    }
    console.error(`[lore:events] listener for "${info.event}" failed`, error);
  } catch (reportError) {
    console.error("[lore:events] listener error reporter failed", reportError);
  }
}

function snapshotHooks(state: EventsState, name: PropertyKey): ListenerHook[] {
  return [...(state.hooks.get(name) ?? [])];
}

function invokeIsolatedSync(
  state: EventsState,
  hook: ListenerHook,
  args: unknown[],
): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: Reflect.apply(hook.listener, undefined, args) };
  } catch (error) {
    reportListenerError(state, hook, error);
    return { ok: false };
  }
}

function invokeCascadeHook(
  state: EventsState,
  hook: ListenerHook,
  eventArgs: unknown[],
  next: () => unknown,
): unknown {
  let nextCalled = false;
  let hasDownstreamError = false;
  let downstreamError: unknown;
  let hasDownstreamResult = false;
  let downstreamResult: unknown;

  const guardedNext = (): unknown => {
    if (nextCalled) {
      throw new Error("next() called multiple times");
    }
    nextCalled = true;
    try {
      const result = next();
      if (isThenable(result)) {
        const wrapped = Promise.resolve(result).then(
          (value) => {
            hasDownstreamResult = true;
            downstreamResult = value;
            return value;
          },
          (error) => {
            hasDownstreamError = true;
            downstreamError = error;
            throw error;
          },
        );
        hasDownstreamResult = true;
        downstreamResult = wrapped;
        return wrapped;
      }
      hasDownstreamResult = true;
      downstreamResult = result;
      return result;
    } catch (error) {
      hasDownstreamError = true;
      downstreamError = error;
      throw error;
    }
  };

  const handleError = (error: unknown): unknown => {
    if (hasDownstreamError) {
      if (error !== downstreamError) {
        reportListenerError(state, hook, error);
      }
      // Error came from next()/the host terminal callback; always propagate it.
      throw downstreamError;
    }
    reportListenerError(state, hook, error);
    if (!nextCalled) {
      return guardedNext();
    }
    return hasDownstreamResult ? downstreamResult : undefined;
  };

  try {
    const result = Reflect.apply(hook.listener, undefined, [...eventArgs, guardedNext]);
    if (isThenable(result)) {
      return Promise.resolve(result).then(
        (value) => value,
        (error) => handleError(error),
      );
    }
    return result;
  } catch (error) {
    return handleError(error);
  }
}

/**
 * Cordis-backed typed event emitter with per-listener error isolation.
 *
 * - Listeners register as effects on the caller's fiber, so Mod unload,
 *   hot reload and vanilla suspension remove them automatically.
 * - Listener errors are caught and passed to `onListenerError`; they never
 *   escape `emit` / `emitAsync` / `cascade` or stop other listeners.
 */
class ModEvents<Events extends EventDefinitions<Events>> extends EventEmitterBase {
  constructor(ctx: EventContext, options: DefineEventsOptions = {}) {
    super(ctx, { label: options.label ?? "events" });
    const state: EventsState = {
      hooks: new Map(),
      label: options.label ?? "events",
      ...(options.onListenerError === undefined
        ? {}
        : { onListenerError: options.onListenerError }),
      disposed: false,
    };
    Object.defineProperty(this, STATE, {
      value: state,
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }

  private register(
    name: PropertyKey,
    listener: (...args: any[]) => unknown,
    options: EventListenerOptions = {},
  ): () => void {
    if (typeof listener !== "function") {
      throw new TypeError(`event listener must be a function: ${String(name)}`);
    }
    const state = stateOf(this);
    if (state.disposed) {
      throw new Error("event emitter has been disposed");
    }
    const owner = contextOf(this);
    return owner.effect(
      () => {
        if (state.disposed) {
          throw new Error("event emitter has been disposed");
        }
        const hooks = state.hooks.get(name) ?? [];
        const hook: ListenerHook = { name, listener, owner, removed: false };
        if (options.prepend) {
          hooks.unshift(hook);
        } else {
          hooks.push(hook);
        }
        state.hooks.set(name, hooks);
        return () => {
          if (hook.removed) {
            return;
          }
          hook.removed = true;
          const current = state.hooks.get(name);
          if (!current) {
            return;
          }
          const index = current.indexOf(hook);
          if (index >= 0) {
            current.splice(index, 1);
            if (current.length === 0) {
              state.hooks.delete(name);
            }
          }
        };
      },
      `${state.label}.on(${JSON.stringify(String(name))})`,
    );
  }

  on<K extends EventName<Events>>(
    name: K,
    listener: Events[K],
    options?: EventListenerOptions,
  ): () => void {
    return this.register(name, listener, options);
  }

  once<K extends EventName<Events>>(
    name: K,
    listener: Events[K],
    options?: EventListenerOptions,
  ): () => void {
    let called = false;
    let registering = true;
    const dispose = this.register(
      name,
      function (this: unknown, ...args: unknown[]) {
        if (called) {
          return undefined;
        }
        called = true;
        if (!registering) {
          dispose();
        }
        return Reflect.apply(listener as (...args: unknown[]) => unknown, this, args);
      },
      options,
    );
    registering = false;
    if (called) {
      dispose();
    }
    return dispose;
  }

  emit<K extends EventName<Events>>(name: K, ...args: Parameters<Events[K]>): void {
    const state = stateOf(this);
    for (const hook of snapshotHooks(state, name)) {
      if (hook.removed) {
        continue;
      }
      const result = invokeIsolatedSync(state, hook, args);
      if (result.ok && isThenable(result.value)) {
        void Promise.resolve(result.value).then(undefined, (error: unknown) => {
          reportListenerError(state, hook, error);
        });
      }
    }
  }

  async emitAsync<K extends EventName<Events>>(
    name: K,
    ...args: Parameters<Events[K]>
  ): Promise<void> {
    const state = stateOf(this);
    const hooks = snapshotHooks(state, name);
    await Promise.all(
      hooks.map(async (hook) => {
        if (hook.removed) {
          return;
        }
        try {
          const result = Reflect.apply(hook.listener, undefined, args);
          if (isThenable(result)) {
            await result;
          }
        } catch (error) {
          reportListenerError(state, hook, error);
        }
      }),
    );
  }

  bail<K extends EventName<Events>>(
    name: K,
    ...args: Parameters<Events[K]>
  ): ReturnType<Events[K]> | undefined {
    const state = stateOf(this);
    for (const hook of snapshotHooks(state, name)) {
      if (hook.removed) {
        continue;
      }
      const result = invokeIsolatedSync(state, hook, args);
      if (!result.ok) {
        continue;
      }
      let value = result.value;
      if (isThenable(value)) {
        value = Promise.resolve(value).then(undefined, (error: unknown) => {
          reportListenerError(state, hook, error);
          return undefined;
        });
      }
      if (value !== null && value !== undefined) {
        return value as ReturnType<Events[K]>;
      }
    }
    return undefined;
  }

  async bailAsync<K extends EventName<Events>>(
    name: K,
    ...args: Parameters<Events[K]>
  ): Promise<Awaited<ReturnType<Events[K]>> | undefined> {
    const state = stateOf(this);
    for (const hook of snapshotHooks(state, name)) {
      if (hook.removed) {
        continue;
      }
      try {
        const value = await Reflect.apply(hook.listener, undefined, args);
        if (value !== null && value !== undefined) {
          return value as Awaited<ReturnType<Events[K]>>;
        }
      } catch (error) {
        reportListenerError(state, hook, error);
      }
    }
    return undefined;
  }

  cascade<K extends EventName<Events>>(
    name: K,
    ...args: [...CascadeEventArgs<Events[K]>, CascadeTerminal<Events[K]>]
  ): ReturnType<Events[K]> {
    const state = stateOf(this);
    const typedArgs = args as unknown[];
    const terminal = typedArgs[typedArgs.length - 1];
    if (typeof terminal !== "function") {
      throw new TypeError(
        `cascade event ${String(name)} requires a terminal callback as its last argument`,
      );
    }
    const eventArgs = typedArgs.slice(0, -1);
    const hooks = snapshotHooks(state, name);
    let index = 0;
    const dispatch = (): unknown => {
      while (index < hooks.length && hooks[index]?.removed) {
        index += 1;
      }
      const hook = hooks[index];
      index += 1;
      if (!hook) {
        return Reflect.apply(terminal as (...args: unknown[]) => unknown, undefined, eventArgs);
      }
      let called = false;
      const next = (): unknown => {
        if (called) {
          throw new Error("next() called multiple times");
        }
        called = true;
        return dispatch();
      };
      return invokeCascadeHook(state, hook, eventArgs, next);
    };
    return dispatch() as ReturnType<Events[K]>;
  }

  dispose(): void {
    const state = stateOf(this);
    if (state.disposed) {
      return;
    }
    state.disposed = true;
    for (const hooks of state.hooks.values()) {
      for (const hook of hooks) {
        hook.removed = true;
      }
    }
    state.hooks.clear();
  }
}

/**
 * Create a typed, error-isolated event emitter for host services or Mods.
 * Callers provide `onListenerError` to route failures to the host reporter.
 * Mods should consume emitters exposed through a Cordis service property so
 * listeners attach to the accessing Mod's fiber.
 */
export function defineEvents<Events extends EventDefinitions<Events>>(
  ctx: EventContext,
  options: DefineEventsOptions = {},
): EventsEmitter<Events> {
  return new ModEvents<Events>(ctx, options);
}
