import { onMounted } from "vue";
import { getWorkbenchRuntime } from "../runtime";

export type { PathChange } from "./vault-actions";

/** A wrapper Mod may remount the shell, but not the runtime's stores. */
export function useWorkbench() {
  const store = getWorkbenchRuntime().workbench;
  onMounted(store.initialize);
  return store;
}
