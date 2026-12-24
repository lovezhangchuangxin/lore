import { nextTick, onBeforeUnmount, onMounted, type Ref } from "vue";

import { isImeComposing } from "../ime";

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/**
 * Move focus into a modal dialog, keep Tab inside it, close on a real Escape
 * (not an IME candidate cancel), and restore focus when it unmounts.
 */
export function useModalFocus(root: Ref<HTMLElement | null>, onClose: () => void): void {
  let previous: HTMLElement | null = null;

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      if (isImeComposing(event)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") {
      return;
    }
    const element = root.value;
    if (!element) {
      return;
    }
    const focusable = Array.from(element.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (focusable.length === 0) {
      event.preventDefault();
      element.focus();
      return;
    }
    const first = focusable[0] as HTMLElement;
    const last = focusable[focusable.length - 1] as HTMLElement;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !element.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !element.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  onMounted(async () => {
    previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    await nextTick();
    const element = root.value;
    if (!element) {
      return;
    }
    const target =
      element.querySelector<HTMLElement>("[data-autofocus]") ??
      element.querySelector<HTMLElement>(FOCUSABLE) ??
      element;
    target.focus();
    document.addEventListener("keydown", onKeydown, true);
  });

  onBeforeUnmount(() => {
    document.removeEventListener("keydown", onKeydown, true);
    if (previous?.isConnected) {
      previous.focus();
    }
  });
}
