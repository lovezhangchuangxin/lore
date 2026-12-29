import { computed, ref, watch, type Ref } from "vue";
import type { EditorPresentation } from "@loreapp/editor-kernel";
import type { WorkbenchRuntime } from "../runtime";

/** Both shells edit formatted text. Only the phone has a reading lock.
 * Source is a temporary tool for the current file, never the way to unlock it. */
export function useEditorPresentation(
  workbench: WorkbenchRuntime["workbench"],
  reading?: Readonly<Ref<boolean>>,
) {
  const source = ref(false);
  const mode = computed<EditorPresentation>(() => {
    if (reading?.value) return "reading";
    return source.value ? "source" : "formatted";
  });
  watch([workbench.activeId, workbench.vaultAttachment, () => reading?.value], () => {
    source.value = false;
  });
  function toggleSourceMode() {
    if (!reading?.value) source.value = !source.value;
  }
  return {
    mode,
    toggleSourceMode,
    showMode(value: EditorPresentation) {
      source.value = value === "source";
    },
  };
}
