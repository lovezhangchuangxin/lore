import "./styles/index.css";

export { default as LoreWorkbench } from "./components/LoreWorkbench.vue";
export { detectPlatform, detectShellKind, type ShellKind } from "./platform";
export {
  configureWorkbenchRuntime,
  createWorkbenchRuntime,
  getWorkbenchRuntime,
  type WorkbenchModSource,
  type WorkbenchRuntime,
  type WorkbenchRuntimeOptions,
} from "./runtime";
export { useWorkbench } from "./workbench/useWorkbench";
