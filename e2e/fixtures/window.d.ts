import type { WorkbenchRuntime } from "../../packages/ui/src/runtime";
import type { MockArgs, MockEmitter, MockState } from "./tauri/types";

// Only the dev workbench and the test host expose these to page.evaluate.
declare global {
  interface Window {
    readonly __loreWorkbench: { readonly runtime: WorkbenchRuntime };
    __TAURI_INTERNALS__: { invoke(cmd: string, args: MockArgs): Promise<unknown> };
    __TAURI_EVENT_PLUGIN_INTERNALS__: {
      unregisterListener(event: string, eventId: number): void;
    };
    __loreMock: MockState;
    __loreMockEmit: MockEmitter;
  }
}
