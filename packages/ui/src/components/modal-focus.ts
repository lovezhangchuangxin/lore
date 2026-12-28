import { nextTick, onBeforeUnmount, onMounted, watch, type Ref } from "vue";

import { isImeComposing } from "../ime";

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/**
 * Move focus into a modal dialog, keep Tab inside it, close on a real Escape
 * (not an IME candidate cancel), and restore focus when it unmounts.
 */
export function useModalFocus(
  root: Ref<HTMLElement | null>,
  onClose: () => void,
  busy?: () => boolean,
): void {
  let previous: HTMLElement | null = null;

  function topmost() {
    const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
    return root.value !== null && dialogs.item(dialogs.length - 1) === root.value;
  }

  function focusControl(): void {
    const element = root.value;
    if (!element || !topmost()) return;
    const target =
      element.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)") ??
      element.querySelector<HTMLElement>(FOCUSABLE) ??
      element;
    target.focus();
  }

  // A rejected operation may have disabled the submit button and reopened an
  // editor. Keep the next keystroke in the still-open confirmation instead.
  if (busy)
    watch(
      busy,
      async (value) => {
        if (!value) {
          await nextTick();
          focusControl();
        }
      },
      { flush: "post" },
    );

  function onKeydown(event: KeyboardEvent): void {
    if (!topmost()) return;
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
    focusControl();
    document.addEventListener("keydown", onKeydown, true);
  });

  onBeforeUnmount(() => {
    document.removeEventListener("keydown", onKeydown, true);
    // The operation can already have focused a new editor or a report above us.
    // Only return focus we still own, without undoing the list's new position.
    const active = document.activeElement;
    if (!topmost() || (active !== document.body && !root.value?.contains(active))) return;
    if (previous?.isConnected) previous.focus({ preventScroll: true });
  });
}
