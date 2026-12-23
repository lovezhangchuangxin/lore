import { Kernel, formatKernelError, type KernelErrorReport } from "@loreapp/kernel";
import { PUBLIC_SLOTS, type SlotKind, type SlotName } from "@loreapp/mod-api";
import {
  createSlotRenderer,
  type SlotRenderError,
  type SlotRendererOptions,
} from "@loreapp/ui-renderer-vue";
import wordCountMod from "@loreapp/mod-word-count";

export interface WorkbenchRuntime {
  readonly kernel: Kernel;
  readonly slots: ReturnType<typeof createSlotRenderer>;
  readonly errors: KernelErrorReport[];
  readonly slotErrors: SlotRenderError[];
}

type SlotDeclarable = {
  declare(name: SlotName, kind: SlotKind): () => void;
};

function declarePublicSlots(kernel: Kernel): void {
  const declarable = kernel.ctx.slots as unknown as SlotDeclarable;
  for (const slot of PUBLIC_SLOTS) {
    (declarable.declare as (name: SlotName, kind: SlotKind) => () => void)(slot.name, slot.kind);
  }
}

export function createWorkbenchRuntime(
  rendererOptions: SlotRendererOptions = {},
): WorkbenchRuntime {
  const errors: KernelErrorReport[] = [];
  const slotErrors: SlotRenderError[] = [];
  const kernel = new Kernel({
    onError: (report) => {
      errors.push(report);
      console.error(formatKernelError(report));
    },
  });
  declarePublicSlots(kernel);
  const slots = createSlotRenderer(kernel.slots.getRegistry(), {
    onError: (report) => {
      slotErrors.push(report);
      const target = report.entry
        ? `${report.entry.name}#${report.entry.id}, owner=${report.entry.owner ?? "unknown"}`
        : "host content";
      console.error(`[lore:ui] slot component failed (${target})`, report.error);
    },
    ...rendererOptions,
  });

  // Built-in / official Mods are bundled with the app for bring-up; dynamic
  // import via the shared import map comes with the Tauri shell integration.
  void kernel
    .loadMod(wordCountMod as unknown as Parameters<Kernel["loadMod"]>[0], {
      id: wordCountMod.name,
      official: true,
    })
    .catch((error: unknown) => {
      console.error("[lore:ui] failed to load built-in mod", error);
    });

  return { kernel, slots, errors, slotErrors };
}

let runtime: WorkbenchRuntime | null = null;

export function getWorkbenchRuntime(): WorkbenchRuntime {
  runtime ??= createWorkbenchRuntime();
  return runtime;
}
