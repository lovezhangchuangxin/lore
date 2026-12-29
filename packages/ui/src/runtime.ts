import { ref, type Ref } from "vue";
import { createHostBridge, type HostBridge } from "@loreapp/host";
import SearchPanel from "./components/search/SearchPanel.vue";
import { searchPanelId } from "./workbench/search/controller";
import FindBar from "./components/search/FindBar.vue";
import { createWorkbenchStore } from "./workbench/workbench-store";
import { createCustomFontStore, type CustomFontStore } from "./workbench/fonts/custom-font-store";
import { webFontFaces, type FontFaces } from "./workbench/fonts/font-faces";
import { createTypographyStore } from "./workbench/typography-store";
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
  /** Clear any system-owned candidate when abandoning an editor composition. */
  readonly onDiscardPreedit?: () => void;
  /** Host module table exposed to Mod factories via `require(specifier)`. */
  readonly sharedModules?: Readonly<Record<string, unknown>>;
  /** Start in vanilla mode (official Mods only). */
  readonly vanilla?: boolean;
  /** Official / installed Mod sources; a function may list them asynchronously from the host. */
  readonly mods?:
    | readonly WorkbenchModSource[]
    | ((warn: (message: string) => void) => Promise<readonly WorkbenchModSource[]>);
  /** Override script execution (tests); production uses the WebView Blob script executor. */
  readonly executeModScript?: (script: string, id: string) => Promise<void>;
  /** Host services; tests pass a fake. Created from Tauri when omitted. */
  readonly bridge?: HostBridge;
  /** Registers font bytes in the WebView; tests pass a fake. */
  readonly fontFaces?: FontFaces;
}

export interface WorkbenchRuntime {
  readonly workbench: ReturnType<typeof createWorkbenchStore>;
  readonly typography: ReturnType<typeof createTypographyStore>;
  readonly customFonts: CustomFontStore;
  dispose(): Promise<void>;
  readonly kernel: Kernel;
  /** The single CodeMirror view; the shell mounts it inside the editor area. */
  readonly editorCore: EditorCore;
  readonly slots: ReturnType<typeof createSlotRenderer>;
  readonly modWarning: Ref<string | null>;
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
let runtimeDisposalBarrier: Promise<void> | null = null;

function declarePublicSlots(kernel: Kernel): void {
  const declarable = kernel.ctx.slots as unknown as SlotDeclarable;
  for (const slot of PUBLIC_SLOTS) {
    (declarable.declare as (name: SlotName, kind: SlotKind) => () => void)(slot.name, slot.kind);
  }
}

function loadConfiguredMods(
  kernel: Kernel,
  mods: WorkbenchRuntimeOptions["mods"],
  warn: (message: string) => void,
): Promise<void> {
  if (mods === undefined) {
    return Promise.resolve();
  }
  const pending = typeof mods === "function" ? mods(warn) : Promise.resolve(mods);
  return pending
    .then(async (sources) => {
      for (const mod of sources) {
        try {
          await kernel.loadModFromScript(mod.id, mod.source, {
            manifest: mod.manifest,
            official: mod.official ?? false,
          });
        } catch (error) {
          warn("Mod 加载失败，已跳过 " + mod.id + (mod.manifest ? "@" + mod.manifest.version : ""));
          console.error(`[lore:ui] failed to load Mod ${mod.id}`, error);
        }
      }
    })
    .catch((error: unknown) => {
      warn("读取 Mod 列表失败，已跳过加载。" + String(error));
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
  kernel.ctx.slots.register({ name: "editor.overlay", id: "lore.find", value: FindBar });
  kernel.ctx.slots.register({
    name: "app.panels",
    id: searchPanelId,
    order: 10,
    meta: { title: { "zh-CN": "搜索" }, icon: "search" },
    value: SearchPanel,
  });
  let workbench: WorkbenchRuntime["workbench"] | undefined;
  const editorCore = createEditorCore({
    onDiscardPreedit: options.onDiscardPreedit,
    resources: {
      readImage: (path, needed) => workbench?.readImage(path, needed) ?? Promise.resolve(null),
      imageRevision: (path) => workbench?.imageRevision(path) ?? 0,
      openDocument: (path) => workbench?.openLinkedDocument(path),
    },
    // Keystrokes stay inside CodeMirror; only the resulting text reaches the kernel.
    onDocumentChange: (id, text) => kernel.documents.updateContent(id, text),
  });
  kernel.editor.attach(editorCore);
  const slots = createSlotRenderer(kernel.slots.getRegistry(), {
    onError: (report) => {
      slotErrors.push(report);
      if (slotErrors.length > MAX_ERRORS) slotErrors.shift();
      const target = report.entry
        ? `${report.entry.name}#${report.entry.id}, owner=${report.entry.owner ?? "unknown"}`
        : "host content";
      console.error(`[lore:ui] slot component failed (${target})`, report.error);
      options.onError?.(report);
    },
  });

  // Claim built-in command IDs and bind host services before any Mod runs.
  // Opening a vault still waits for the first shell mount.
  const bridge = options.bridge ?? createHostBridge();
  workbench = createWorkbenchStore({
    runtime: { kernel, editorCore },
    bridge,
    ...(runtimeDisposalBarrier === null ? {} : { beforeInitialize: runtimeDisposalBarrier }),
  });
  const modWarning = ref<string | null>(null);
  const ready = loadConfiguredMods(kernel, options.mods, (message) => {
    modWarning.value = modWarning.value ? modWarning.value + "\n" + message : message;
  });

  // One bridge serves the vault and the fonts; typography follows a custom
  // font becoming ready, so the selected one is fetched right away.
  const customFonts = createCustomFontStore({
    host: bridge,
    faces: options.fontFaces ?? webFontFaces(),
  });
  const typography = createTypographyStore(editorCore, customFonts);
  void customFonts.loadSelected(typography.typography.value.fontFamily);
  let disposed = false;
  let disposePromise: Promise<void> | null = null;
  return {
    kernel,
    editorCore,
    slots,
    errors,
    slotErrors,
    modWarning,
    ready,
    typography,
    customFonts,
    get workbench() {
      if (disposed) throw new Error("workbench runtime has been disposed");
      return workbench!;
    },
    dispose(): Promise<void> {
      if (disposePromise !== null) return disposePromise;
      disposed = true;
      disposePromise = (async () => {
        typography.dispose();
        await workbench?.dispose();
        editorCore.unmount();
        await kernel.dispose();
      })();
      return disposePromise;
    },
  };
}

let runtimeOptions: WorkbenchRuntimeOptions = {};
let runtime: WorkbenchRuntime | null = null;

/** Configure the singleton workbench runtime before the app mounts (ADR-0011). */
export function configureWorkbenchRuntime(options: WorkbenchRuntimeOptions): void {
  runtimeOptions = options;
  const previous = runtime;
  runtime = null;
  if (previous !== null) {
    const barrier = (runtimeDisposalBarrier ?? Promise.resolve())
      .then(() => previous.dispose())
      .catch((error: unknown) => {
        console.error("[lore:ui] failed to dispose previous runtime", error);
      });
    runtimeDisposalBarrier = barrier;
    void barrier.finally(() => {
      if (runtimeDisposalBarrier === barrier) runtimeDisposalBarrier = null;
    });
  }
}

export function getWorkbenchRuntime(): WorkbenchRuntime {
  runtime ??= createWorkbenchRuntime(runtimeOptions);
  return runtime;
}
