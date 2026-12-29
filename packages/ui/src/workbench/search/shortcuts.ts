import { onMounted, onBeforeUnmount } from "vue";
import { isImeComposing } from "../../ime";
import type { WorkbenchRuntime } from "../../runtime";

/** Capture before browser Find / Print, except while an IME or modal owns the keystroke. */
export function useSearchShortcuts(runtime: WorkbenchRuntime) {
  const { search } = runtime.workbench;
  function keydown(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      isImeComposing(event) ||
      runtime.editorCore.isComposing() ||
      !search.canUse.value ||
      document.querySelector('[aria-modal="true"]')
    )
      return;
    const key = event.key.toLowerCase();
    let id: string | undefined;
    if (
      !/Mac/.test(navigator.userAgent) &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
    ) {
      if (key === "arrowleft" && search.nav.canBack.value) id = "back";
      if (key === "arrowright" && search.nav.canForward.value) id = "forward";
    } else if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      if (event.metaKey && !event.shiftKey && key === "[") id = "back";
      if (event.metaKey && !event.shiftKey && key === "]") id = "forward";
      if (key === "p" && !event.shiftKey) id = "jump";
      if (key === "f") id = event.shiftKey || !search.nav.mode.value ? "search" : "find";
    }
    if (!id) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void runtime.kernel.ctx.commands.execute("lore." + id);
  }
  onMounted(() => window.addEventListener("keydown", keydown, true));
  onBeforeUnmount(() => window.removeEventListener("keydown", keydown, true));
}
