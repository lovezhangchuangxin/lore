import { createEditorCore, type EditorCore } from "@loreapp/editor-kernel";
import {
  Kernel,
  formatKernelError,
  type KernelErrorReport,
  type ModScriptSource,
} from "@loreapp/kernel";
import { PUBLIC_SLOTS, type ModManifest, type SlotKind, type SlotName } from "@loreapp/mod-api";
import {
  createSlotRenderer,
  type SlotRenderError,
  type SlotRendererOptions,
} from "@loreapp/ui-renderer-vue";

export interface WorkbenchModSource {
  readonly id: string;
  /** Official Mods stay enabled in vanilla mode. */
  readonly official?: boolean;
  readonly manifest?: ModManifest;
  readonly source: ModScriptSource;
}

export interface WorkbenchRuntimeOptions extends SlotRendererOptions {
  /** Host module table exposed to Mod factories via `require(specifier)`. */
  readonly sharedModules?: Readonly<Record<string, unknown>>;
  /** Start in vanilla mode (official Mods only). */
  readonly vanilla?: boolean;
  /** Official / installed Mod sources; a function may list them asynchronously from the host. */
  readonly mods?: readonly WorkbenchModSource[] | (() => Promise<readonly WorkbenchModSource[]>);
  /** Override script execution (tests); production uses the WebView Blob script executor. */
  readonly executeModScript?: (script: string, id: string) => Promise<void>;
}

export interface WorkbenchRuntime {
  readonly kernel: Kernel;
  /** The single CodeMirror view; the shell mounts it inside the editor area. */
  readonly editorCore: EditorCore;
  readonly slots: ReturnType<typeof createSlotRenderer>;
  readonly errors: KernelErrorReport[];
  readonly slotErrors: SlotRenderError[];
  /** Resolves after the configured Mod list has been loaded (successes and failures). */
  readonly ready: Promise<void>;
}

type SlotDeclarable = {
  declare(name: SlotName, kind: SlotKind): () => void;
};

/** Mirrors the kernel's own bound so a misbehaving Mod cannot grow this list forever. */
const MAX_ERRORS = 200;

function declarePublicSlots(kernel: Kernel): void {
  const declarable = kernel.ctx.slots as unknown as SlotDeclarable;
  for (const slot of PUBLIC_SLOTS) {
    (declarable.declare as (name: SlotName, kind: SlotKind) => () => void)(slot.name, slot.kind);
  }
}

function loadConfiguredMods(kernel: Kernel, mods: WorkbenchRuntimeOptions["mods"]): Promise<void> {
  if (mods === undefined) {
    return Promise.resolve();
  }
  const pending = typeof mods === "function" ? mods() : Promise.resolve(mods);
  return pending
    .then(async (sources) => {
      for (const mod of sources) {
        try {
          await kernel.loadModFromScript(mod.id, mod.source, {
            manifest: mod.manifest,
            official: mod.official ?? false,
          });
        } catch (error) {
          console.error(`[lore:ui] failed to load Mod ${mod.id}`, error);
        }
      }
    })
    .catch((error: unknown) => {
      console.error("[lore:ui] failed to list Mods", error);
    });
}

export function createWorkbenchRuntime(options: WorkbenchRuntimeOptions = {}): WorkbenchRuntime {
  const errors: KernelErrorReport[] = [];
  const slotErrors: SlotRenderError[] = [];
  const kernel = new Kernel({
    sharedModules: options.sharedModules,
    vanilla: options.vanilla,
    executeModScript: options.executeModScript,
    onError: (report) => {
      // Bounded like the kernel's own list: a Mod failing on every keystroke
      // must not grow this array for the whole session.
      errors.push(report);
      if (errors.length > MAX_ERRORS) {
        errors.splice(0, errors.length - MAX_ERRORS);
      }
      console.error(formatKernelError(report));
    },
  });
  declarePublicSlots(kernel);
  const editorCore = createEditorCore({
    // Keystrokes stay inside CodeMirror; only the resulting text reaches the kernel.
    onDocumentChange: (id, text) => kernel.documents.updateContent(id, text),
  });
  kernel.editor.attach(editorCore);
  const slots = createSlotRenderer(kernel.slots.getRegistry(), {
    onError: (report) => {
      slotErrors.push(report);
      const target = report.entry
        ? `${report.entry.name}#${report.entry.id}, owner=${report.entry.owner ?? "unknown"}`
        : "host content";
      console.error(`[lore:ui] slot component failed (${target})`, report.error);
      options.onError?.(report);
    },
  });

  const ready = loadConfiguredMods(kernel, options.mods);

  return { kernel, editorCore, slots, errors, slotErrors, ready };
}

let runtimeOptions: WorkbenchRuntimeOptions = {};
let runtime: WorkbenchRuntime | null = null;

/** Configure the singleton workbench runtime before the app mounts (ADR-0011). */
export function configureWorkbenchRuntime(options: WorkbenchRuntimeOptions): void {
  runtimeOptions = options;
  const previous = runtime;
  runtime = null;
  if (previous !== null) {
    previous.editorCore.unmount();
    void previous.kernel.dispose().catch((error: unknown) => {
      console.error("[lore:ui] failed to dispose previous runtime", error);
    });
  }
}

export function getWorkbenchRuntime(): WorkbenchRuntime {
  runtime ??= createWorkbenchRuntime(runtimeOptions);
  return runtime;
}
