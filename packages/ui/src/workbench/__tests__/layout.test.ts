import { describe, expect, it } from "vitest";

import {
  PANE_LAYOUT_DEFAULTS,
  PANE_LAYOUT_STORAGE_KEY,
  PANE_METRICS,
  constrainLeftWidth,
  constrainRightWidth,
  normalizePaneLayout,
  overlayPaneWidth,
  readPaneLayout,
  resolvePaneLayout,
  writePaneLayout,
  type PaneLayout,
} from "../layout";

function memoryStorage(initial: string | null = null) {
  let value = initial;
  return {
    getItem(key: string) {
      return key === PANE_LAYOUT_STORAGE_KEY ? value : null;
    },
    setItem(key: string, next: string) {
      if (key === PANE_LAYOUT_STORAGE_KEY) value = next;
    },
    read: () => value,
  };
}

const balanced: PaneLayout = { ...PANE_LAYOUT_DEFAULTS };

describe("pane layout resolution", () => {
  it("uses the reference widths at a comfortable desktop size", () => {
    const resolved = resolvePaneLayout(balanced, {
      containerWidth: 1400,
      hasRail: true,
      rightRequested: true,
    });
    expect(resolved).toMatchObject({
      leftWidth: 276,
      rightWidth: 320,
      leftVisible: true,
      rightDocked: true,
    });
  });

  it("docks the inspector only when the requested panel fits the breakpoint", () => {
    const context = { containerWidth: 1179, hasRail: true, rightRequested: true };
    expect(resolvePaneLayout(balanced, context).rightDocked).toBe(false);
    expect(resolvePaneLayout(balanced, { ...context, containerWidth: 1180 }).rightDocked).toBe(
      true,
    );
    expect(resolvePaneLayout(balanced, { ...context, rightRequested: false }).rightDocked).toBe(
      false,
    );
  });

  it("keeps the editor at its minimum by shrinking inspector then sidebar", () => {
    const resolved = resolvePaneLayout(
      { leftWidth: 420, rightWidth: 480, leftCollapsed: false },
      { containerWidth: 1180, hasRail: true, rightRequested: true },
    );
    expect(resolved.leftWidth).toBe(394);
    expect(resolved.rightWidth).toBe(PANE_METRICS.rightMin);
    const used =
      resolved.leftWidth +
      resolved.rightWidth +
      PANE_METRICS.railWidth +
      PANE_METRICS.leftSeparatorWidth +
      PANE_METRICS.rightSeparatorWidth +
      PANE_METRICS.centerMinWidth;
    expect(used).toBe(1180);
  });

  it("clamps the sidebar when no rail is present and the window is at minimum", () => {
    const resolved = resolvePaneLayout(
      { leftWidth: 420, rightWidth: 320, leftCollapsed: false },
      { containerWidth: 900, hasRail: false, rightRequested: false },
    );
    expect(resolved.leftWidth).toBe(411);
    expect(resolved.rightDocked).toBe(false);
  });

  it("lets the collapsed sidebar free width for the editor", () => {
    const resolved = resolvePaneLayout(
      { leftWidth: 420, rightWidth: 320, leftCollapsed: true },
      { containerWidth: 900, hasRail: true, rightRequested: false },
    );
    expect(resolved.leftVisible).toBe(false);
    expect(resolved.leftWidth).toBe(0);
  });

  it("constrains dragging so the docked inspector never drops below its minimum", () => {
    const context = { containerWidth: 1180, hasRail: true, rightRequested: true };
    const resolved = resolvePaneLayout(balanced, context);
    const maxLeft = constrainLeftWidth(9999, balanced, context);
    // At 1180 with a 320px inspector, max left is 1180 - 50 - 16 - 480 - 320 = 314.
    expect(maxLeft).toBe(314);
    expect(constrainLeftWidth(100, balanced, context)).toBe(PANE_METRICS.leftMin);
    expect(resolved.rightWidth).toBe(320);
  });

  it("constrains the inspector while keeping sidebar and editor usable", () => {
    const context = { containerWidth: 1180, hasRail: true, rightRequested: true };
    // 1180 - 50 - 16 - 480 - 276 = 358
    expect(constrainRightWidth(9999, balanced, context)).toBe(358);
    expect(constrainRightWidth(10, balanced, context)).toBe(PANE_METRICS.rightMin);
  });

  it("returns saved widths unchanged when a drag target is not active", () => {
    const collapsed: PaneLayout = { ...balanced, leftCollapsed: true };
    const narrow = { containerWidth: 1000, hasRail: true, rightRequested: true };
    expect(constrainLeftWidth(400, collapsed, narrow)).toBe(276);
    expect(constrainRightWidth(400, balanced, narrow)).toBe(320);
  });

  it("never returns an overlay wider than the overlay cap", () => {
    expect(overlayPaneWidth({ ...balanced, rightWidth: 480 })).toBe(360);
    expect(overlayPaneWidth({ ...balanced, rightWidth: 320 })).toBe(320);
  });

  it("keeps the editor floor for fractional viewport widths across the range", () => {
    for (let width = 900.5; width <= 2000; width += 73.25) {
      for (const rightRequested of [false, true]) {
        const resolved = resolvePaneLayout(
          { leftWidth: 420, rightWidth: 480, leftCollapsed: false },
          { containerWidth: width, hasRail: true, rightRequested },
        );
        const chrome =
          PANE_METRICS.railWidth +
          (resolved.leftVisible ? PANE_METRICS.leftSeparatorWidth : 0) +
          (resolved.rightDocked ? PANE_METRICS.rightSeparatorWidth : 0) +
          (resolved.leftWidth || 0) +
          (resolved.rightWidth || 0);
        const main = width - chrome;
        expect(main).toBeGreaterThanOrEqual(PANE_METRICS.centerMinWidth - 0.001);
      }
    }
  });
});

describe("pane layout persistence", () => {
  it("falls back to defaults for corrupt or foreign data", () => {
    expect(readPaneLayout(memoryStorage("not json"))).toEqual(PANE_LAYOUT_DEFAULTS);
    expect(readPaneLayout(memoryStorage('{"leftWidth":"wide"}'))).toEqual(PANE_LAYOUT_DEFAULTS);
    expect(readPaneLayout(memoryStorage(null))).toEqual(PANE_LAYOUT_DEFAULTS);
  });

  it("clamps stored widths and keeps collapsed state", () => {
    expect(normalizePaneLayout({ leftWidth: 9999, rightWidth: -20, leftCollapsed: true })).toEqual({
      leftWidth: PANE_METRICS.leftMax,
      rightWidth: PANE_METRICS.rightMin,
      leftCollapsed: true,
    });
  });

  it("keeps defaults for missing fields in partial stored data", () => {
    expect(normalizePaneLayout({ leftWidth: 300 })).toEqual({
      leftWidth: 300,
      rightWidth: PANE_LAYOUT_DEFAULTS.rightWidth,
      leftCollapsed: false,
    });
    expect(normalizePaneLayout({ leftCollapsed: true })).toEqual({
      leftWidth: PANE_LAYOUT_DEFAULTS.leftWidth,
      rightWidth: PANE_LAYOUT_DEFAULTS.rightWidth,
      leftCollapsed: true,
    });
  });

  it("round-trips through storage", () => {
    const storage = memoryStorage();
    writePaneLayout(storage, { leftWidth: 340, rightWidth: 420, leftCollapsed: true });
    expect(readPaneLayout(storage)).toEqual({
      leftWidth: 340,
      rightWidth: 420,
      leftCollapsed: true,
    });
  });

  it("ignores storage write failures", () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(() => writePaneLayout(storage, balanced)).not.toThrow();
  });
});
