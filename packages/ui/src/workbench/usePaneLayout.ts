import { computed, onScopeDispose, ref, watch, type Ref } from "vue";

import type { SlotEntry } from "@loreapp/mod-api";

import {
  PANE_LAYOUT_DEFAULTS,
  PANE_METRICS,
  constrainLeftWidth,
  constrainRightWidth,
  overlayPaneWidth,
  readPaneLayout,
  resolvePaneLayout,
  writePaneLayout,
  type PaneLayout,
  type PaneLayoutContext,
} from "./layout";

export type PaneSide = "left" | "right";

/**
 * Desktop pane state: measured body width, persisted widths, pointer drag
 * previews, keyboard steps, sidebar collapse and the narrow inspector overlay.
 * Pure constraints live in ./layout so they can be tested without Vue.
 */
function loadInitialLayout(): PaneLayout {
  try {
    return readPaneLayout(window.localStorage);
  } catch {
    // Accessing localStorage itself can throw under restrictive webviews.
    return { ...PANE_LAYOUT_DEFAULTS };
  }
}

export function usePaneLayout(panelEntries: Ref<readonly SlotEntry[]>) {
  const bodyEl = ref<HTMLElement | null>(null);
  const bodyWidth = ref(typeof window === "undefined" ? 1280 : window.innerWidth);
  let bodyObserver: ResizeObserver | null = null;

  const layout = ref<PaneLayout>(loadInitialLayout());
  const dragPreview = ref<PaneLayout | null>(null);
  let dragState: { side: PaneSide; startWidth: number; moved: boolean } | null = null;

  const activePanel = ref<string | null>(null);
  const overlayPanelOpen = ref(false);

  const hasPanels = computed(() => panelEntries.value.length > 0);
  const layoutContext = computed<PaneLayoutContext>(() => ({
    containerWidth: bodyWidth.value,
    hasRail: hasPanels.value,
    rightRequested: hasPanels.value && activePanel.value !== null,
  }));
  const resolved = computed(() =>
    resolvePaneLayout(dragPreview.value ?? layout.value, layoutContext.value),
  );
  const showOverlay = computed(
    () =>
      hasPanels.value &&
      activePanel.value !== null &&
      overlayPanelOpen.value &&
      bodyWidth.value < PANE_METRICS.rightDockBreakpoint,
  );
  const railActive = computed(() => {
    if (resolved.value.rightDocked) return activePanel.value;
    return showOverlay.value ? activePanel.value : null;
  });
  const overlayWidth = computed(() => overlayPaneWidth(layout.value));

  function disconnectBodyObserver(): void {
    bodyObserver?.disconnect();
    bodyObserver = null;
  }

  watch(
    bodyEl,
    (el) => {
      disconnectBodyObserver();
      if (!el) return;
      bodyWidth.value = el.clientWidth;
      if (typeof ResizeObserver !== "undefined") {
        bodyObserver = new ResizeObserver((entries) => {
          const box = entries[0]?.contentRect;
          if (box && box.width > 0) bodyWidth.value = box.width;
        });
        bodyObserver.observe(el);
      }
    },
    { flush: "post" },
  );

  watch(bodyWidth, (width) => {
    if (width >= PANE_METRICS.rightDockBreakpoint) overlayPanelOpen.value = false;
  });

  function persist(next: PaneLayout): void {
    layout.value = next;
    try {
      writePaneLayout(window.localStorage, next);
    } catch {
      // Layout memory is best-effort; the in-memory layout still works.
    }
  }

  function closePanel(): void {
    overlayPanelOpen.value = false;
    activePanel.value = null;
  }

  function togglePanel(id: string): void {
    if (!hasPanels.value) return;
    if (bodyWidth.value >= PANE_METRICS.rightDockBreakpoint) {
      overlayPanelOpen.value = false;
      activePanel.value = activePanel.value === id ? null : id;
      return;
    }
    if (showOverlay.value && activePanel.value === id) {
      closePanel();
      return;
    }
    activePanel.value = id;
    overlayPanelOpen.value = true;
  }

  watch(
    panelEntries,
    (entries) => {
      if (entries.length === 0) {
        closePanel();
        return;
      }
      if (activePanel.value !== null && !entries.some((entry) => entry.id === activePanel.value)) {
        closePanel();
      }
    },
    { immediate: true },
  );

  function startDrag(side: PaneSide): void {
    const current = resolved.value;
    dragState = {
      side,
      startWidth: side === "left" ? current.leftWidth : current.rightWidth,
      moved: false,
    };
    // Freeze both panes at their effective widths so the drag never jumps.
    dragPreview.value = {
      ...layout.value,
      leftWidth: current.leftWidth,
      rightWidth: current.rightWidth,
    };
  }

  function moveDrag(deltaX: number): void {
    if (!dragState || !dragPreview.value) return;
    const preview = dragPreview.value;
    if (dragState.side === "left") {
      const raw = dragState.startWidth + deltaX;
      const next = constrainLeftWidth(raw, preview, layoutContext.value);
      // Re-base at the clamp so moving back starts immediately, without a dead zone.
      dragState.startWidth += next - raw;
      if (next !== preview.leftWidth) dragState.moved = true;
      dragPreview.value = { ...preview, leftWidth: next };
    } else {
      const raw = dragState.startWidth - deltaX;
      const next = constrainRightWidth(raw, preview, layoutContext.value);
      dragState.startWidth += next - raw;
      if (next !== preview.rightWidth) dragState.moved = true;
      dragPreview.value = { ...preview, rightWidth: next };
    }
  }

  function endDrag(): void {
    const drag = dragState;
    const preview = dragPreview.value;
    if (drag?.moved && preview) {
      // Only the dragged side was edited. Keep the other side's saved width so
      // a transient viewport clamp never overwrites a remembered preference.
      persist(
        drag.side === "left"
          ? { ...layout.value, leftWidth: preview.leftWidth }
          : { ...layout.value, rightWidth: preview.rightWidth },
      );
    }
    dragPreview.value = null;
    dragState = null;
  }

  function cancelDrag(): void {
    dragPreview.value = null;
    dragState = null;
  }

  function baseLayout(): PaneLayout {
    const current = resolved.value;
    return {
      ...layout.value,
      leftWidth: current.leftWidth,
      rightWidth: current.rightWidth,
    };
  }

  function stepPane(side: PaneSide, deltaX: number): void {
    const current = resolved.value;
    const base = baseLayout();
    if (side === "left") {
      persist({
        ...layout.value,
        leftWidth: constrainLeftWidth(current.leftWidth + deltaX, base, layoutContext.value),
      });
    } else {
      persist({
        ...layout.value,
        rightWidth: constrainRightWidth(current.rightWidth - deltaX, base, layoutContext.value),
      });
    }
  }

  function resetPane(side: PaneSide): void {
    const base = baseLayout();
    if (side === "left") {
      persist({
        ...layout.value,
        leftWidth: constrainLeftWidth(PANE_LAYOUT_DEFAULTS.leftWidth, base, layoutContext.value),
      });
    } else {
      persist({
        ...layout.value,
        rightWidth: constrainRightWidth(PANE_LAYOUT_DEFAULTS.rightWidth, base, layoutContext.value),
      });
    }
  }

  function collapseSidebar(): void {
    persist({ ...layout.value, leftCollapsed: true });
  }

  function expandSidebar(): void {
    persist({ ...layout.value, leftCollapsed: false });
  }

  onScopeDispose(disconnectBodyObserver);

  return {
    bodyEl,
    activePanel,
    resolved,
    showOverlay,
    railActive,
    overlayWidth,
    togglePanel,
    closePanel,
    startDrag,
    moveDrag,
    endDrag,
    cancelDrag,
    stepPane,
    resetPane,
    collapseSidebar,
    expandSidebar,
  };
}
