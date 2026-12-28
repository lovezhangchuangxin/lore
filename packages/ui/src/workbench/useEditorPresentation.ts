import { computed, ref, watch } from "vue";
import type { EditorPresentation } from "@loreapp/editor-kernel";
import type { WorkbenchRuntime } from "../runtime";

/** Reading continues through the book. A newly created file always opens
 * ready to type, and raw Markdown is only shown on explicit request. */
export function useEditorPresentation(workbench: WorkbenchRuntime["workbench"]) {
  const mode = ref<EditorPresentation>("formatted");
  const readMode = computed(() => mode.value === "reading");
  // Consume the creation once. Later switches back to the same tab should
  // respect the reader’s current mode.
  let created: string | null = null;
  watch(workbench.lastCreatedPath, (path) => {
    created = path;
  });
  watch(workbench.activeId, (id) => {
    if (!id || id === created || mode.value === "source") mode.value = "formatted";
    created = null;
  });
  watch(workbench.vaultAttachment, () => {
    mode.value = "formatted";
  });
  return { mode, readMode };
}
