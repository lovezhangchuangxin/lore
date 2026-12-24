/**
 * Desktop three-column layout: widths, constraints and local persistence.
 *
 * Sizes mirror the reference desktop workspace: 276px library sidebar
 * (220–420), 320px inspector content (240–480), a 50px inspector rail and a
 * 1180px window breakpoint for docked inspector content. The extra centre
 * minimum protects the writing surface when both side panes are dragged wide.
 */
export const PANE_LAYOUT_STORAGE_KEY = "lore.layout.panes.v1";

export interface PaneLayout {
  readonly leftWidth: number;
  readonly rightWidth: number;
  readonly leftCollapsed: boolean;
}

export const PANE_LAYOUT_DEFAULTS: PaneLayout = {
  leftWidth: 276,
  rightWidth: 320,
  leftCollapsed: false,
};

export const PANE_METRICS = {
  leftMin: 220,
  leftMax: 420,
  rightMin: 240,
  rightMax: 480,
  railWidth: 50,
  leftSeparatorWidth: 9,
  rightSeparatorWidth: 7,
  centerMinWidth: 480,
  rightDockBreakpoint: 1180,
} as const;

export interface PaneLayoutContext {
  readonly containerWidth: number;
  readonly hasRail: boolean;
  readonly rightRequested: boolean;
}

export interface ResolvedPaneLayout {
  readonly leftWidth: number;
  readonly rightWidth: number;
  readonly leftVisible: boolean;
  readonly rightDocked: boolean;
  /** Width available to the sidebar + inspector after centre and fixed chrome. */
  readonly sideSpace: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function fixedChrome(
  context: PaneLayoutContext,
  leftVisible: boolean,
  rightDocked: boolean,
): number {
  return (
    (context.hasRail ? PANE_METRICS.railWidth : 0) +
    (leftVisible ? PANE_METRICS.leftSeparatorWidth : 0) +
    (rightDocked ? PANE_METRICS.rightSeparatorWidth : 0)
  );
}

function sideSpaceFor(
  context: PaneLayoutContext,
  leftVisible: boolean,
  rightDocked: boolean,
): number {
  const chrome = fixedChrome(context, leftVisible, rightDocked);
  return Math.max(0, context.containerWidth - chrome - PANE_METRICS.centerMinWidth);
}

export function resolvePaneLayout(
  layout: PaneLayout,
  context: PaneLayoutContext,
): ResolvedPaneLayout {
  const leftVisible = !layout.leftCollapsed;
  const rightDocked =
    context.rightRequested && context.containerWidth >= PANE_METRICS.rightDockBreakpoint;
  const sideSpace = sideSpaceFor(context, leftVisible, rightDocked);
  let left = leftVisible ? clamp(layout.leftWidth, PANE_METRICS.leftMin, PANE_METRICS.leftMax) : 0;
  let right = rightDocked
    ? clamp(layout.rightWidth, PANE_METRICS.rightMin, PANE_METRICS.rightMax)
    : 0;

  if (leftVisible && rightDocked && left + right > sideSpace) {
    // Shrink the optional inspector first, then the sidebar, so the editor
    // keeps its minimum and the primary navigation stays as wide as possible.
    const fromRight = Math.min(left + right - sideSpace, right - PANE_METRICS.rightMin);
    right -= fromRight;
    const remaining = left + right - sideSpace;
    if (remaining > 0) {
      left = Math.max(PANE_METRICS.leftMin, left - remaining);
    }
  } else if (leftVisible && left > sideSpace) {
    left = Math.max(PANE_METRICS.leftMin, Math.min(left, sideSpace));
  }

  return {
    leftWidth: left,
    rightWidth: right,
    leftVisible,
    rightDocked,
    sideSpace,
  };
}

/** Clamp a requested sidebar width while keeping the docked inspector intact. */
export function constrainLeftWidth(
  width: number,
  layout: PaneLayout,
  context: PaneLayoutContext,
): number {
  const resolved = resolvePaneLayout(layout, context);
  if (!resolved.leftVisible) return layout.leftWidth;
  const occupiedByRight = resolved.rightDocked ? resolved.rightWidth : 0;
  const max = Math.min(PANE_METRICS.leftMax, resolved.sideSpace - occupiedByRight);
  return clamp(width, PANE_METRICS.leftMin, Math.max(PANE_METRICS.leftMin, max));
}

/** Clamp a requested inspector width while keeping the sidebar and editor intact. */
export function constrainRightWidth(
  width: number,
  layout: PaneLayout,
  context: PaneLayoutContext,
): number {
  const resolved = resolvePaneLayout(layout, context);
  if (!resolved.rightDocked) return layout.rightWidth;
  const occupiedByLeft = resolved.leftVisible ? resolved.leftWidth : 0;
  const max = Math.min(PANE_METRICS.rightMax, resolved.sideSpace - occupiedByLeft);
  return clamp(width, PANE_METRICS.rightMin, Math.max(PANE_METRICS.rightMin, max));
}

/** Inspector overlay width used below the docking breakpoint. */
export function overlayPaneWidth(layout: PaneLayout): number {
  return clamp(layout.rightWidth, PANE_METRICS.rightMin, 360);
}

export function normalizePaneLayout(raw: unknown): PaneLayout {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ...PANE_LAYOUT_DEFAULTS };
  }
  const candidate = raw as Record<string, unknown>;
  const left =
    typeof candidate.leftWidth === "number" && Number.isFinite(candidate.leftWidth)
      ? clamp(candidate.leftWidth, PANE_METRICS.leftMin, PANE_METRICS.leftMax)
      : PANE_LAYOUT_DEFAULTS.leftWidth;
  const right =
    typeof candidate.rightWidth === "number" && Number.isFinite(candidate.rightWidth)
      ? clamp(candidate.rightWidth, PANE_METRICS.rightMin, PANE_METRICS.rightMax)
      : PANE_LAYOUT_DEFAULTS.rightWidth;
  return {
    leftWidth: left,
    rightWidth: right,
    leftCollapsed: candidate.leftCollapsed === true,
  };
}

type LayoutStorage = Pick<Storage, "getItem" | "setItem">;

export function readPaneLayout(storage: LayoutStorage): PaneLayout {
  try {
    const raw = storage.getItem(PANE_LAYOUT_STORAGE_KEY);
    if (raw === null) return { ...PANE_LAYOUT_DEFAULTS };
    return normalizePaneLayout(JSON.parse(raw) as unknown);
  } catch {
    return { ...PANE_LAYOUT_DEFAULTS };
  }
}

/** Best-effort write: storage failures (quota, private mode) never break layout. */
export function writePaneLayout(storage: LayoutStorage, layout: PaneLayout): void {
  try {
    storage.setItem(PANE_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // UI preferences are not critical data.
  }
}
