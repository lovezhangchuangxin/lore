import { Context, type Component, type Fiber } from "cordis";

import {
  defineEvents,
  type EventDefinitions,
  type EventsEmitter,
  type ModManifest,
} from "@loreapp/mod-api";

import { SearchService, NavigationService } from "./search-service";
import { CommandsService } from "./commands-service";
import { disposeDocuments, DocumentsService } from "./documents/service";
import { EditorService } from "./editor-service";
import { KernelErrorReporter } from "./error-reporter";
import { ModLoadError, type KernelErrorReport } from "./errors";
import { executeBlobScript } from "./loader/blob-script";
import { ModLoader, componentNameOf, isComponentLike } from "./loader/mod-loader";
import { KERNEL_SHARED_MODULES } from "./shared-modules";
import { SlotsService } from "./slots-service";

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

interface LoadMeta {
  readonly manifest: ModManifest | null;
  readonly official: boolean;
  readonly source: LoadedModSource;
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
  readonly search: SearchService;
  readonly navigation: NavigationService;

  private readonly reporter: KernelErrorReporter;
  private readonly loader: ModLoader;
  private readonly records = new Map<string, InternalRecord>();
  private readonly suspended = new Map<string, InternalRecord>();
  private readonly failed = new Map<string, InternalRecord>();
  private readonly pending = new Set<string>();
  private readonly fiberToMod = new Map<number, string>();
  /** Retains ownership for errors that surface after a fiber / Mod was unloaded. */
  private readonly fiberOwners = new WeakMap<Fiber, string>();
  private readonly errorListenerDisposer: () => void;
  private vanilla: boolean;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(options: KernelOptions = {}) {
    this.ctx = new Context();
    this.vanilla = options.vanilla ?? false;
    this.reporter = new KernelErrorReporter({
      onError: options.onError,
      resolveFiberOwner: (fiber) => this.modIdForFiber(fiber),
      findFiber: (id) => this.fiberForMod(id),
    });
    this.loader = new ModLoader({
      sharedModules: { ...KERNEL_SHARED_MODULES, ...options.sharedModules },
      executeModScript: options.executeModScript ?? executeBlobScript,
      reportLoadError: (id, error) => this.reporter.reportLoadError(id, error),
    });
    this.slots = new SlotsService(this.ctx, (callerCtx) => this.modIdForFiber(callerCtx.fiber));
    this.commands = new CommandsService(
      this.ctx,
      (callerCtx) => this.modIdForFiber(callerCtx.fiber),
      (info) => this.reporter.reportCommandError(info),
    );
    this.documents = new DocumentsService(this.ctx, this);
    this.search = new SearchService(
      this.ctx,
      (ctx) => this.modIdForFiber(ctx.fiber),
      (modId, error) =>
        this.reporter.report({
          modId,
          error,
          event: "search.source",
          stage: "runtime",
          fiberName: null,
          componentName: null,
        }),
    );
    this.navigation = new NavigationService(this.ctx);
    this.editor = new EditorService(
      this.ctx,
      this,
      (callerCtx) => this.modIdForFiber(callerCtx.fiber),
      (info) => this.reporter.reportEditorError(info),
    );

    this.errorListenerDisposer = this.ctx[Context.components].on("error", (fiber, error) => {
      this.reporter.reportFiberError(fiber, error);
    });
  }

  /** Structured error log for diagnostics and tests. */
  get errorReports(): readonly KernelErrorReport[] {
    return this.reporter.errorReports;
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
      onListenerError: (info) => this.reporter.reportListenerError(info),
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
      this.reporter.reportLoadError(id, error);
      this.recordFailure(id, manifest, official, source, error);
      throw error;
    }

    if (this.canSuspend(official)) {
      return this.suspendMod(id, manifest, official, source);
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

    if (this.canSuspend(official)) {
      return this.suspendMod(id, manifest, official, source);
    }

    this.pending.add(id);
    try {
      const component = await this.loader.loadFromUrl(id, url, revision);
      this.assertLoadNotDisposed(id);
      if (this.canSuspend(official)) {
        return this.suspendMod(id, manifest, official, source);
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

    if (this.canSuspend(official)) {
      return this.suspendMod(id, manifest, official, recordSource);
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
        this.reporter.reportLoadError(id, error);
        throw error;
      }
      this.assertLoadNotDisposed(id);
      if (this.canSuspend(official)) {
        return this.suspendMod(id, manifest, official, recordSource);
      }
      const component = await this.loader.loadFromScript(id, script);
      this.assertLoadNotDisposed(id);
      if (this.canSuspend(official)) {
        return this.suspendMod(id, manifest, official, recordSource);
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
    const record = this.findRecord(id);
    if (!record) {
      throw new ModLoadError("unknown-mod", id, `Mod is not loaded: ${id}`);
    }
    this.records.delete(id);
    this.suspended.delete(id);
    this.failed.delete(id);
    const fiber = record.fiber;
    if (fiber !== null) {
      await this.disposeFiber(fiber);
    }
  }

  /** Reload a Mod (new fiber, and a fresh module instance for URL Mods). */
  async reloadMod(id: string): Promise<KernelModRecord> {
    const record = this.findRecord(id);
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
        await this.disposeFiber(fiber);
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
      await this.disposeFiber(fiber);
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
      await this.documents[disposeDocuments]();
    }
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error("kernel has been disposed");
    }
  }

  private assertLoadNotDisposed(id: string): void {
    if (this.disposed) {
      throw new ModLoadError("disposed", id, `kernel was disposed while loading: ${id}`);
    }
  }

  private assertNotBusy(id: string): void {
    if (this.records.has(id) || this.suspended.has(id) || this.pending.has(id)) {
      throw new ModLoadError("already-loaded", id, `Mod is already loaded: ${id}`);
    }
  }

  private canSuspend(official: boolean): boolean {
    return this.vanilla && !official;
  }

  private suspendMod(
    id: string,
    manifest: ModManifest | null,
    official: boolean,
    source: LoadedModSource,
  ): KernelModRecord {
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

  private findRecord(id: string): InternalRecord | undefined {
    return this.records.get(id) ?? this.suspended.get(id) ?? this.failed.get(id) ?? undefined;
  }

  private async disposeFiber(fiber: Fiber): Promise<void> {
    try {
      await fiber.dispose();
    } finally {
      this.fiberToMod.delete(fiber.id);
    }
  }

  private async disposeFiberQuietly(fiber: Fiber): Promise<void> {
    try {
      await this.disposeFiber(fiber);
    } catch {
      // Disposal errors are reported through the component error event.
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

  private async mount(id: string, component: Component, meta: LoadMeta): Promise<KernelModRecord> {
    let fiber: Fiber;
    try {
      fiber = this.ctx.use(component);
    } catch (cause) {
      const error = new ModLoadError("invalid-module", id, `invalid Mod component: ${id}`, {
        cause,
      });
      this.reporter.reportLoadError(id, error);
      throw error;
    }
    this.fiberToMod.set(fiber.id, id);
    this.fiberOwners.set(fiber, id);
    let settled: Awaited<ReturnType<Fiber["settle"]>>;
    try {
      settled = await fiber.settle();
    } catch (cause) {
      this.fiberToMod.delete(fiber.id);
      if (this.disposed) {
        throw new ModLoadError("disposed", id, `kernel was disposed while loading: ${id}`, {
          cause,
        });
      }
      const error = new ModLoadError("load-failed", id, `Mod failed to load: ${id}`, { cause });
      throw error;
    }
    if (this.disposed) {
      await this.disposeFiberQuietly(fiber);
      throw new ModLoadError("disposed", id, `kernel was disposed while loading: ${id}`);
    }
    const state = String(settled.state);

    if (state !== "ACTIVE") {
      await this.disposeFiberQuietly(fiber);
      if (state === "PENDING") {
        const missing = (settled as { missing?: readonly string[] }).missing ?? [];
        const error = new ModLoadError(
          "missing-dependencies",
          id,
          `Mod ${id} is missing services: ${missing.join(", ")}`,
          { missing },
        );
        this.reporter.report({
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
    if (this.canSuspend(meta.official)) {
      await this.disposeFiberQuietly(fiber);
      this.assertLoadNotDisposed(id);
      return this.suspendMod(id, meta.manifest, meta.official, meta.source);
    }

    this.assertLoadNotDisposed(id);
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

  private fiberForMod(id: string): Fiber | null {
    return this.findRecord(id)?.fiber ?? null;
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
}
