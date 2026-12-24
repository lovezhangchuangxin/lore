import type { Component } from "cordis";

import type { ModDefinition } from "@loreapp/mod-api";

import { ModLoadError } from "../errors";
import { prepareModScript } from "./blob-script";

const MOD_LOADER_GLOBAL = "__LORE_MOD_LOADER__";

interface RegisteredModFactory {
  readonly id?: unknown;
  readonly factory?: unknown;
}

function withRevision(url: string, revision: number): string {
  if (url.startsWith("data:")) {
    return url;
  }
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}lore-rev=${revision}`;
}

export function componentNameOf(component: Component): string | null {
  if (typeof component === "function") {
    return component.name || null;
  }
  return component.name ?? null;
}

export function isComponentLike(component: unknown): component is Component {
  if (typeof component === "function") {
    return true;
  }
  return (
    typeof component === "object" &&
    component !== null &&
    typeof (component as { apply?: unknown }).apply === "function"
  );
}

export interface ModLoaderOptions {
  /** Host module table exposed to Mod factories via `require(specifier)`. */
  readonly sharedModules: Readonly<Record<string, unknown>>;
  /** Execute a Mod registration script; injected by the host (`Kernel` defaults to the Blob executor). */
  readonly executeModScript: (script: string, id: string) => Promise<void>;
  readonly reportLoadError: (id: string, error: ModLoadError) => void;
}

/**
 * Turns a Mod source (URL module or registration script) into a mountable
 * component. Script execution is serialized per loader because the
 * registration facade lives on `globalThis`.
 */
export class ModLoader {
  private readonly sharedModules: Readonly<Record<string, unknown>>;
  private readonly executeModScript: (script: string, id: string) => Promise<void>;
  private readonly reportLoadError: (id: string, error: ModLoadError) => void;
  private scriptQueue: Promise<void> = Promise.resolve();

  constructor(options: ModLoaderOptions) {
    this.sharedModules = options.sharedModules;
    this.executeModScript = options.executeModScript;
    this.reportLoadError = options.reportLoadError;
  }

  async loadFromUrl(id: string, url: string, revision: number): Promise<Component> {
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

  async loadFromScript(id: string, script: string): Promise<Component> {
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
}
