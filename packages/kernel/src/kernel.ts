import { Context, type Component, type Fiber } from "cordis";

import {
  defineEvents,
  type EventDefinitions,
  type EventListenerErrorInfo,
  type EventsEmitter,
  type ModDefinition,
  type ModManifest,
} from "@loreapp/mod-api";

import { CommandsService, type CommandExecutionError } from "./commands-service";
import { DocumentsService } from "./documents-service";
import { EditorService, type EditorServiceError } from "./editor-service";
import {
  ModLoadError,
  formatKernelError,
  type KernelErrorReport,
  type KernelErrorStage,
} from "./errors";
import { executeBlobScript, prepareModScript } from "./loader/blob-script";
import { KERNEL_SHARED_MODULES } from "./shared-modules";
import { SlotsService } from "./slots-service";

const MOD_LOADER_GLOBAL = "__LORE_MOD_LOADER__";

export interface KernelEventsOptions {
  /** Prefix for listener effect labels. */
  readonly label?: string;
}

export interface KernelOptions {
  readonly onError?: (report: KernelErrorReport) => void;
  /** Start in vanilla mode (official Mods only). */
  readonly vanilla?: boolean;
  /** Host module table exposed to Mod factories via `require(specifier)`. */
  readonly sharedModules?: Readonly<Record<string, unknown>>;
  /** Execute a Mod registration script; defaults to a Blob + classic script in the WebView. */
  readonly executeModScript?: (script: string, id: string) => Promise<void>;
}

export interface LoadModOptions {
  /** Stable Mod id; defaults to the manifest name or component name. */
  readonly id?: string;
  readonly manifest?: ModManifest;
  /** Official Mods stay enabled in vanilla mode. */
  readonly official?: boolean;
}

export interface LoadModFromUrlOptions extends LoadModOptions {
  /** Bump the revision to bypass the module cache on hot reload. */
  readonly revision?: number;
}

export interface ModScriptSource {
  /** Read the Mod entry script for a revision (for example from the host or a dev server). */
  read(revision: number): Promise<string>;
}

export interface LoadModFromScriptOptions extends LoadModOptions {
  /** Bump the revision on hot reload. */
  readonly revision?: number;
}

export type KernelModStatus = "active" | "suspended" | "failed";

export interface KernelModRecord {
  readonly id: string;
  readonly manifest: ModManifest | null;
  readonly official: boolean;
  readonly status: KernelModStatus;
  /** Null while a Mod is suspended by vanilla mode or failed to load. */
  readonly fiber: Fiber | null;
  /** Failure reason for `failed` records, when available. */
  readonly error?: unknown;
  readonly missing?: readonly string[];
}

type LoadedModSource =
  | { readonly kind: "component"; readonly component: Component }
  | {
      readonly kind: "url";
      readonly url: string;
      readonly revision: number;
      readonly manifest: ModManifest | null;
      readonly official: boolean;
    }
  | {
      readonly kind: "script";
      readonly source: ModScriptSource;
      readonly revision: number;
      readonly manifest: ModManifest | null;
      readonly official: boolean;
    };

interface InternalRecord extends KernelModRecord {
  readonly source: LoadedModSource;
}

const MAX_REPORTS = 200;

function fiberState(fiber: Fiber): string {
  return String(fiber.state);
}

function withRevision(url: string, revision: number): string {
  if (url.startsWith("data:")) {
    return url;
  }
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}lore-rev=${revision}`;
}

function componentNameOf(component: Component): string | null {
  if (typeof component === "function") {
    return component.name || null;
  }
  return component.name ?? null;
}

function isComponentLike(component: unknown): component is Component {
  if (typeof component === "function") {
    return true;
  }
  return (
    typeof component === "object" &&
    component !== null &&
    typeof (component as { apply?: unknown }).apply === "function"
  );
}

interface RegisteredModFactory {
  readonly id?: unknown;
  readonly factory?: unknown;
}

/**
 * WebView-side Mod runtime. Wraps Cordis following ADR-0008: tracks Mod ids,
 * reports errors to the host, and rejects PENDING / FAILED mounts without
 * leaving fibers behind.
 */
export class Kernel {
  readonly ctx: Context;
  readonly slots: SlotsService;
  readonly commands: CommandsService;
  readonly documents: DocumentsService;
  readonly editor: EditorService;

  private readonly onError: ((report: KernelErrorReport) => void) | undefined;
  private readonly sharedModules: Readonly<Record<string, unknown>>;
  private readonly executeModScript: (script: string, id: string) => Promise<void>;
  private readonly records = new Map<string, InternalRecord>();
  private readonly suspended = new Map<string, InternalRecord>();
  private readonly failed = new Map<string, InternalRecord>();
  private readonly pending = new Set<string>();
  private readonly fiberToMod = new Map<number, string>();
  /** Retains ownership for errors that surface after a fiber / Mod was unloaded. */
  private readonly fiberOwners = new WeakMap<Fiber, string>();
  private readonly reports: KernelErrorReport[] = [];
  private readonly errorListenerDisposer: () => void;
  private scriptQueue: Promise<void> = Promise.resolve();
  private vanilla: boolean;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(options: KernelOptions = {}) {
    this.onError = options.onError;
    this.sharedModules = { ...KERNEL_SHARED_MODULES, ...options.sharedModules };
    this.executeModScript = options.executeModScript ?? executeBlobScript;
    this.vanilla = options.vanilla ?? false;
    this.ctx = new Context();
    this.slots = new SlotsService(this.ctx, (callerCtx) => this.modIdForFiber(callerCtx.fiber));
    this.commands = new CommandsService(
      this.ctx,
      (callerCtx) => this.modIdForFiber(callerCtx.fiber),
      (info) => this.reportCommandError(info),
    );
    this.documents = new DocumentsService(this.ctx, this);
    this.editor = new EditorService(
      this.ctx,
      this,
      (callerCtx) => this.modIdForFiber(callerCtx.fiber),
      (info) => this.reportEditorError(info),
    );

    this.errorListenerDisposer = this.ctx[Context.components].on("error", (fiber, error) => {
      const modId = this.modIdForFiber(fiber);
      this.report({
        modId,
        fiberName: fiber.name || null,
        componentName: fiber.runtime?.name ?? null,
        stage: this.stageForFiber(fiber),
        error,
      });
    });
  }

  /** Structured error log for diagnostics and tests. */
  get errorReports(): readonly KernelErrorReport[] {
    return [...this.reports];
  }

  get isVanilla(): boolean {
    return this.vanilla;
  }

  /**
   * Create a typed event emitter whose listener failures are isolated and
   * reported through the kernel with the owning Mod attribution.
   */
  createEvents<Events extends EventDefinitions<Events>>(
    ctx: Context = this.ctx,
    options: KernelEventsOptions = {},
  ): EventsEmitter<Events> {
    return defineEvents<Events>(ctx, {
      label: options.label ?? "events",
      onListenerError: (info) => this.reportListenerError(info),
    });
  }

  /** Active, suspended (vanilla mode) and failed Mod records. */
  listMods(): readonly KernelModRecord[] {
    return [...this.records.values(), ...this.suspended.values(), ...this.failed.values()].map(
      (record) => this.publicRecord(record),
    );
  }

  /** Mount an already-imported Mod component. */
  async loadMod(component: Component, options: LoadModOptions = {}): Promise<KernelModRecord> {
    this.assertNotDisposed();
    const id = options.id ?? options.manifest?.name ?? componentNameOf(component);
    if (id === null || id.length === 0) {
      throw new ModLoadError("invalid-module", "", "Mod needs a name or an explicit id");
    }
    this.assertNotBusy(id);
    const manifest = options.manifest ?? null;
    const official = options.official ?? false;
    const source: LoadedModSource = { kind: "component", component };
    this.failed.delete(id);

    if (!isComponentLike(component)) {
      const error = new ModLoadError("invalid-module", id, `invalid Mod component: ${id}`);
      this.report({
        modId: id,
        fiberName: null,
        componentName: null,
        stage: "load",
        error,
      });
      this.recordFailure(id, manifest, official, source, error);
      throw error;
    }

    if (this.vanilla && !official) {
      // Keep the source suspended so leaving vanilla mode can restore it.
      const suspended: InternalRecord = {
        id,
        manifest,
        official,
        status: "suspended",
        fiber: null,
        source,
      };
      this.suspended.set(id, suspended);
      return this.publicRecord(suspended);
    }

    this.pending.add(id);
    try {
      return await this.mount(id, component, { manifest, official, source });
    } catch (error) {
      this.recordFailure(id, manifest, official, source, error);
      throw error;
    } finally {
      this.pending.delete(id);
    }
  }

  /**
   * Dynamically import an ESM Mod from a URL and mount it.
   *
   * @deprecated Kept for URL-based tests and migration; application Mods load
   * through {@link loadModFromScript} and the shared host module table (ADR-0011).
   */
  async loadModFromUrl(
    id: string,
    url: string,
    options: LoadModFromUrlOptions = {},
  ): Promise<KernelModRecord> {
    this.assertNotDisposed();
    this.assertNotBusy(id);

    const revision = options.revision ?? 1;
    const manifest = options.manifest ?? null;
    const official = options.official ?? false;
    const source: LoadedModSource = { kind: "url", url, revision, manifest, official };
    this.failed.delete(id);

    if (this.vanilla && !official) {
      const suspended: InternalRecord = {
        id,
        manifest,
        official,
        status: "suspended",
        fiber: null,
        source,
      };
      this.suspended.set(id, suspended);
      return this.publicRecord(suspended);
    }

    this.pending.add(id);
    try {
      const component = await this.importMod(id, url, revision);
      if (this.disposed) {
        throw new ModLoadError("disposed", id, `kernel was disposed while loading: ${id}`);
      }
      if (this.vanilla && !official) {
        const suspended: InternalRecord = {
          id,
          manifest,
          official,
          status: "suspended",
          fiber: null,
          source,
        };
        this.suspended.set(id, suspended);
        return this.publicRecord(suspended);
      }
      return await this.mount(id, component, { manifest, official, source });
    } catch (error) {
      this.recordFailure(id, manifest, official, source, error);
      throw error;
    } finally {
      this.pending.delete(id);
    }
  }

  /**
   * Read a Mod registration script (ADR-0011), execute its factory against the
   * host module table, and mount the exported Mod. Hot reload calls this again
   * with a bumped revision.
   */
  async loadModFromScript(
    id: string,
    source: ModScriptSource,
    options: LoadModFromScriptOptions = {},
  ): Promise<KernelModRecord> {
    this.assertNotDisposed();
    this.assertNotBusy(id);

    const revision = options.revision ?? 1;
    const manifest = options.manifest ?? null;
    const official = options.official ?? false;
    const recordSource: LoadedModSource = {
      kind: "script",
      source,
      revision,
      manifest,
      official,
    };
    this.failed.delete(id);

    if (this.vanilla && !official) {
      const suspended: InternalRecord = {
        id,
        manifest,
        official,
        status: "suspended",
        fiber: null,
        source: recordSource,
      };
      this.suspended.set(id, suspended);
      return this.publicRecord(suspended);
    }

    this.pending.add(id);
    try {
      let script: string;
      try {
        script = await source.read(revision);
      } catch (cause) {
        const error = new ModLoadError("load-failed", id, `failed to read Mod script: ${id}`, {
          cause,
        });
        this.reportLoadError(id, error);
        throw error;
      }
      if (this.disposed) {
        throw new ModLoadError("disposed", id, `kernel was disposed while loading: ${id}`);
      }
      if (this.vanilla && !official) {
        const suspended: InternalRecord = {
          id,
          manifest,
          official,
          status: "suspended",
          fiber: null,
          source: recordSource,
        };
        this.suspended.set(id, suspended);
        return this.publicRecord(suspended);
      }
      const component = await this.importModFromScript(id, script);
      if (this.disposed) {
        throw new ModLoadError("disposed", id, `kernel was disposed while loading: ${id}`);
      }
      if (this.vanilla && !official) {
        const suspended: InternalRecord = {
          id,
          manifest,
          official,
          status: "suspended",
          fiber: null,
          source: recordSource,
        };
        this.suspended.set(id, suspended);
        return this.publicRecord(suspended);
      }
      return await this.mount(id, component, { manifest, official, source: recordSource });
    } catch (error) {
      this.recordFailure(id, manifest, official, recordSource, error);
      throw error;
    } finally {
      this.pending.delete(id);
    }
  }

  /** Dispose a Mod's fiber and remove its registrations. */
  async unloadMod(id: string): Promise<void> {
    const record =
      this.records.get(id) ?? this.suspended.get(id) ?? this.failed.get(id) ?? undefined;
    if (!record) {
      throw new ModLoadError("unknown-mod", id, `Mod is not loaded: ${id}`);
    }
    this.records.delete(id);
    this.suspended.delete(id);
    this.failed.delete(id);
    const fiber = record.fiber;
    if (fiber !== null) {
      try {
        await fiber.dispose();
      } finally {
        this.fiberToMod.delete(fiber.id);
      }
    }
  }

  /** Reload a Mod (new fiber, and a fresh module instance for URL Mods). */
  async reloadMod(id: string): Promise<KernelModRecord> {
    const record =
      this.records.get(id) ?? this.suspended.get(id) ?? this.failed.get(id) ?? undefined;
    if (!record) {
      throw new ModLoadError("unknown-mod", id, `Mod is not loaded: ${id}`);
    }
    if (this.failed.has(id)) {
      this.failed.delete(id);
    } else {
      await this.unloadMod(id);
    }
    return this.restoreSource(record, true);
  }

  /**
   * Enter or leave vanilla mode. Non-official Mods are unloaded while vanilla
   * is on and restored from their sources when it is turned off.
   */
  async setVanilla(enabled: boolean): Promise<void> {
    this.assertNotDisposed();
    if (this.vanilla === enabled) {
      return;
    }
    this.vanilla = enabled;
    if (enabled) {
      for (const record of Array.from(this.records.values())) {
        if (record.official) {
          continue;
        }
        this.records.delete(record.id);
        const fiber = record.fiber;
        if (fiber === null) {
          continue;
        }
        this.suspended.set(record.id, {
          ...record,
          status: "suspended",
          fiber: null,
        });
        try {
          await fiber.dispose();
        } finally {
          this.fiberToMod.delete(fiber.id);
        }
      }
      return;
    }

    const pending = Array.from(this.suspended.values());
    this.suspended.clear();
    for (const record of pending) {
      try {
        await this.restoreSource(record, false);
      } catch {
        // recordFailure already stored the error; keep restoring the others.
      }
    }
  }

  /** Unload every Mod and dispose the Cordis root. */
  dispose(): Promise<void> {
    this.disposePromise ??= this.performDispose();
    return this.disposePromise;
  }

  private async performDispose(): Promise<void> {
    this.disposed = true;
    for (const record of Array.from(this.records.values())) {
      this.records.delete(record.id);
      const fiber = record.fiber;
      if (fiber === null) {
        continue;
      }
      try {
        await fiber.dispose();
      } finally {
        this.fiberToMod.delete(fiber.id);
      }
    }
    this.suspended.clear();
    this.failed.clear();
    try {
      await this.ctx.fiber.dispose();
    } finally {
      this.errorListenerDisposer();
      this.slots.getRegistry().dispose();
      this.commands.disposeRegistry();
      this.editor.clear();
      this.documents.clear();
    }
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error("kernel has been disposed");
    }
  }

  private assertNotBusy(id: string): void {
    if (this.records.has(id) || this.suspended.has(id) || this.pending.has(id)) {
      throw new ModLoadError("already-loaded", id, `Mod is already loaded: ${id}`);
    }
  }

  private async restoreSource(
    record: InternalRecord,
    bumpRevision: boolean,
  ): Promise<KernelModRecord> {
    const source = record.source;
    if (source.kind === "component") {
      return this.loadMod(source.component, {
        id: record.id,
        manifest: record.manifest ?? undefined,
        official: record.official,
      });
    }
    if (source.kind === "script") {
      return this.loadModFromScript(record.id, source.source, {
        revision: bumpRevision ? source.revision + 1 : source.revision,
        manifest: source.manifest ?? undefined,
        official: source.official,
      });
    }
    return this.loadModFromUrl(record.id, source.url, {
      revision: bumpRevision ? source.revision + 1 : source.revision,
      manifest: source.manifest ?? undefined,
      official: source.official,
    });
  }

  private recordFailure(
    id: string,
    manifest: ModManifest | null,
    official: boolean,
    source: LoadedModSource,
    error: unknown,
  ): void {
    if (this.disposed) {
      return;
    }
    const loadError = error instanceof ModLoadError ? error : null;
    const cause = loadError?.cause ?? error;
    const failed: InternalRecord = {
      id,
      manifest,
      official,
      status: "failed",
      fiber: null,
      error: cause,
      ...(loadError?.missing !== undefined ? { missing: loadError.missing } : {}),
      source,
    };
    this.failed.set(id, failed);
  }

  private async importMod(id: string, url: string, revision: number): Promise<Component> {
    let module: unknown;
    try {
      module = await import(/* @vite-ignore */ withRevision(url, revision));
    } catch (cause) {
      const error = new ModLoadError("load-failed", id, `failed to import Mod module: ${id}`, {
        cause,
      });
      this.reportLoadError(id, error);
      throw error;
    }
    return this.componentFromExports(id, module);
  }

  private async importModFromScript(id: string, script: string): Promise<Component> {
    const registrations: unknown[] = [];
    const globalStore = globalThis as Record<string, unknown>;

    const run = async (): Promise<void> => {
      const previousFacade = globalStore[MOD_LOADER_GLOBAL];
      const facade = {
        register: (registration: unknown) => {
          registrations.push(registration);
        },
      };
      globalStore[MOD_LOADER_GLOBAL] = facade;
      try {
        await this.executeModScript(prepareModScript(script, id), id);
      } catch (cause) {
        const error = new ModLoadError("load-failed", id, `failed to execute Mod script: ${id}`, {
          cause,
        });
        this.reportLoadError(id, error);
        throw error;
      } finally {
        // Never clobber a facade another script (or the host) installed later.
        if (globalStore[MOD_LOADER_GLOBAL] === facade) {
          if (previousFacade === undefined) {
            delete globalStore[MOD_LOADER_GLOBAL];
          } else {
            globalStore[MOD_LOADER_GLOBAL] = previousFacade;
          }
        }
      }
    };

    // The registration facade is global, so script execution is serialized
    // across Mods even when different Mods load concurrently.
    const queued = this.scriptQueue.then(run);
    this.scriptQueue = queued.then(
      () => undefined,
      () => undefined,
    );
    await queued;

    const matching = registrations.filter(
      (value): value is RegisteredModFactory =>
        typeof value === "object" && value !== null && (value as RegisteredModFactory).id === id,
    );
    const registration = matching[matching.length - 1] as RegisteredModFactory | undefined;
    if (registration === undefined || typeof registration.factory !== "function") {
      const registeredIds = registrations
        .map((value) =>
          typeof value === "object" && value !== null && "id" in value
            ? String((value as { id?: unknown }).id)
            : "(no id)",
        )
        .join(", ");
      const detail =
        registeredIds.length > 0 ? ` (registered: ${registeredIds})` : " (no registration)";
      const error = new ModLoadError(
        "invalid-module",
        id,
        `Mod script did not register a factory for: ${id}${detail}`,
      );
      this.reportLoadError(id, error);
      throw error;
    }

    let exported: unknown;
    try {
      exported = (
        registration.factory as (requireSpecifier: (specifier: string) => unknown) => unknown
      )((specifier: string) => {
        if (!Object.prototype.hasOwnProperty.call(this.sharedModules, specifier)) {
          throw new ModLoadError(
            "missing-shared-module",
            id,
            `Mod ${id} requires shared module "${specifier}" which the host does not provide`,
          );
        }
        return this.sharedModules[specifier];
      });
    } catch (cause) {
      if (cause instanceof ModLoadError) {
        this.reportLoadError(id, cause);
        throw cause;
      }
      const error = new ModLoadError("load-failed", id, `Mod factory failed: ${id}`, { cause });
      this.reportLoadError(id, error);
      throw error;
    }
    if (
      typeof exported === "object" &&
      exported !== null &&
      typeof (exported as { then?: unknown }).then === "function"
    ) {
      const error = new ModLoadError("load-failed", id, `Mod factory must be synchronous: ${id}`);
      this.reportLoadError(id, error);
      throw error;
    }
    return this.componentFromExports(id, exported);
  }

  private componentFromExports(id: string, exported: unknown): Component {
    const record =
      typeof exported === "object" && exported !== null
        ? (exported as Record<string, unknown>)
        : null;
    const candidate = record !== null && "default" in record ? record.default : exported;
    if (!isComponentLike(candidate)) {
      const error = new ModLoadError(
        "invalid-module",
        id,
        `Mod module has no valid Mod export: ${id}`,
      );
      this.reportLoadError(id, error);
      throw error;
    }
    if (typeof candidate === "function") {
      return candidate;
    }
    const definition = candidate as Partial<ModDefinition> & object;
    if (typeof definition.name === "string" && definition.name.length > 0) {
      return candidate;
    }
    // Preserve prototype methods and private fields if the export is a class instance.
    try {
      Object.defineProperty(candidate, "name", {
        value: id,
        configurable: true,
        enumerable: true,
        writable: true,
      });
      return candidate;
    } catch {
      return Object.assign(Object.create(Object.getPrototypeOf(candidate)), candidate, {
        name: id,
      }) as Component;
    }
  }

  private reportLoadError(id: string, error: ModLoadError): void {
    this.report({
      modId: id,
      fiberName: null,
      componentName: null,
      stage: "load",
      error,
    });
  }

  private async mount(
    id: string,
    component: Component,
    meta: {
      readonly manifest: ModManifest | null;
      readonly official: boolean;
      readonly source: LoadedModSource;
    },
  ): Promise<KernelModRecord> {
    let fiber: Fiber;
    try {
      fiber = this.ctx.use(component);
    } catch (cause) {
      const error = new ModLoadError("invalid-module", id, `invalid Mod component: ${id}`, {
        cause,
      });
      this.reportLoadError(id, error);
      throw error;
    }
    this.fiberToMod.set(fiber.id, id);
    this.fiberOwners.set(fiber, id);
    let settled: Awaited<ReturnType<Fiber["settle"]>>;
    try {
      settled = await fiber.settle();
    } catch (cause) {
      this.fiberToMod.delete(fiber.id);
      const error = new ModLoadError("load-failed", id, `Mod failed to load: ${id}`, { cause });
      throw error;
    }
    const state = String(settled.state);

    if (state !== "ACTIVE") {
      try {
        await fiber.dispose();
      } catch {
        // Disposal errors are reported through the component error event.
      } finally {
        this.fiberToMod.delete(fiber.id);
      }
      if (state === "PENDING") {
        const missing = (settled as { missing?: readonly string[] }).missing ?? [];
        const error = new ModLoadError(
          "missing-dependencies",
          id,
          `Mod ${id} is missing services: ${missing.join(", ")}`,
          { missing },
        );
        this.report({
          modId: id,
          fiberName: fiber.name || null,
          componentName: fiber.runtime?.name ?? null,
          stage: "load",
          error,
          missing,
        });
        throw error;
      }
      const reason = (settled as { reason?: unknown }).reason ?? new Error("Mod failed to load");
      throw new ModLoadError("load-failed", id, `Mod failed to load: ${id}`, { cause: reason });
    }

    // Vanilla mode may have been enabled while the mount was in flight.
    if (this.vanilla && !meta.official) {
      try {
        await fiber.dispose();
      } catch {
        // Disposal errors are reported through the component error event.
      } finally {
        this.fiberToMod.delete(fiber.id);
      }
      const suspended: InternalRecord = {
        id,
        manifest: meta.manifest,
        official: meta.official,
        status: "suspended",
        fiber: null,
        source: meta.source,
      };
      this.suspended.set(id, suspended);
      return this.publicRecord(suspended);
    }

    const record: InternalRecord = {
      id,
      manifest: meta.manifest,
      official: meta.official,
      status: "active",
      fiber,
      source: meta.source,
    };
    this.records.set(id, record);
    return this.publicRecord(record);
  }

  private publicRecord(record: InternalRecord): KernelModRecord {
    return {
      id: record.id,
      manifest: record.manifest,
      official: record.official,
      status: record.status,
      fiber: record.fiber,
      ...(record.error !== undefined ? { error: record.error } : {}),
      ...(record.missing !== undefined ? { missing: record.missing } : {}),
    };
  }

  private modIdForFiber(fiber: Fiber): string | null {
    const seen = new Set<number>();
    let current: Fiber | undefined = fiber;
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      const id = this.fiberToMod.get(current.id) ?? this.fiberOwners.get(current);
      if (id) {
        return id;
      }
      if (current.runtime === null) {
        return null;
      }
      const parentFiber: Fiber | undefined = current.parent?.fiber;
      if (parentFiber === undefined || parentFiber === current) {
        return null;
      }
      current = parentFiber;
    }
    return null;
  }

  private reportListenerError(info: EventListenerErrorInfo): void {
    const fiber = info.owner.fiber;
    this.report({
      modId: this.modIdForFiber(fiber),
      fiberName: fiber.name || null,
      componentName: fiber.runtime?.name ?? null,
      stage: "runtime",
      error: info.error,
      event: info.event,
    });
  }

  private reportCommandError(info: CommandExecutionError): void {
    const record =
      info.owner === null
        ? undefined
        : (this.records.get(info.owner) ??
          this.suspended.get(info.owner) ??
          this.failed.get(info.owner));
    const fiber = record?.fiber ?? null;
    this.report({
      modId: info.owner,
      fiberName: fiber?.name || null,
      componentName: fiber?.runtime?.name ?? null,
      stage: "runtime",
      error: info.error,
      commandId: info.commandId,
    });
  }

  private reportEditorError(info: EditorServiceError): void {
    const record =
      info.owner === null
        ? undefined
        : (this.records.get(info.owner) ??
          this.suspended.get(info.owner) ??
          this.failed.get(info.owner));
    const fiber = record?.fiber ?? null;
    this.report({
      modId: info.owner,
      fiberName: fiber?.name || null,
      componentName: fiber?.runtime?.name ?? null,
      stage: "runtime",
      error: info.error,
      event: info.event,
    });
  }

  private stageForFiber(fiber: Fiber): KernelErrorStage {
    const state = fiberState(fiber);
    if (
      state === "FAILED" ||
      state === "LOADING" ||
      state === "VALIDATING" ||
      state === "PENDING"
    ) {
      return "load";
    }
    if (state === "UNLOADING" || state === "DISPOSED") {
      return "dispose";
    }
    return "runtime";
  }

  private report(report: KernelErrorReport): void {
    this.reports.push(report);
    if (this.reports.length > MAX_REPORTS) {
      this.reports.splice(0, this.reports.length - MAX_REPORTS);
    }
    const line = formatKernelError(report);
    if (this.onError) {
      try {
        this.onError(report);
        return;
      } catch (callbackError) {
        console.error(line, report.error, "onError callback failed:", callbackError);
        return;
      }
    }
    console.error(line, report.error);
  }
}
