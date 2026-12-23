import "./styles.css";

export { default as LoreWorkbench } from "./LoreWorkbench.vue";
export { detectShellKind, type ShellKind } from "./platform";
export {
  configureWorkbenchRuntime,
  createWorkbenchRuntime,
  getWorkbenchRuntime,
  type WorkbenchModSource,
  type WorkbenchRuntime,
  type WorkbenchRuntimeOptions,
} from "./runtime";
export { useWorkbench } from "./useWorkbench";
