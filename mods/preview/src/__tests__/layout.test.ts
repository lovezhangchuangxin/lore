import { describe, expect, it } from "vitest";

import {
  DEVICES,
  DEFAULT_DEVICE,
  deviceById,
  SHAPES,
  shapeById,
  statusBarHeight,
} from "../devices";
import { fitScale, FRAME } from "../layout";

describe("fitScale", () => {
  it("shrinks a phone to the space offered, by the tighter side", () => {
    const screen = { width: 393, height: 852 };
    // Tall enough (852 + 20 fits in 900) but too narrow: the width decides.
    expect(fitScale({ width: 300, height: 900 }, screen)).toBeCloseTo(300 / 413, 10);
    // Wide enough but too short: the height decides.
    expect(fitScale({ width: 500, height: 500 }, screen)).toBeCloseTo(500 / 872, 10);
  });

  it("never enlarges, and gives up without space", () => {
    const screen = { width: 360, height: 640 };
    expect(fitScale({ width: 2000, height: 2000 }, screen)).toBe(1);
    expect(fitScale({ width: 0, height: 500 }, screen)).toBe(0);
    expect(fitScale({ width: 500, height: -1 }, screen)).toBe(0);
  });

  it("makes a phone at that scale exactly fill the space", () => {
    const room = { width: 300, height: 900 };
    const scale = fitScale(room, { width: 393, height: 852 });
    expect((393 + FRAME.bezel * 2) * scale).toBeCloseTo(room.width, 10);
    expect((852 + FRAME.bezel * 2) * scale).toBeLessThanOrEqual(room.height);
  });
});

describe("devices", () => {
  it("lists phones with a usable screen and a known shape", () => {
    expect(DEVICES.length).toBeGreaterThanOrEqual(2);
    const ids = new Set<string>();
    for (const device of DEVICES) {
      expect(ids.has(device.id)).toBe(false);
      ids.add(device.id);
      expect(device.width).toBeGreaterThan(300);
      expect(device.height).toBeGreaterThan(device.width);
      expect(device.statusBar).toBeGreaterThan(0);
      expect(device.statusBar).toBeLessThan(80);
      expect(SHAPES.some((shape) => shape.id === device.shape)).toBe(true);
    }
  });

  it("finds a phone by id and falls back to the first one", () => {
    expect(deviceById("iphone-15")?.name).toBe("iPhone 15");
    expect(deviceById("no-such-phone")).toBeUndefined();
    expect(DEFAULT_DEVICE).toBe(DEVICES[0]);
  });

  it("gives every shape a status bar that holds its cutout", () => {
    const se = deviceById("iphone-se")!;
    const pixel = deviceById("pixel-8")!;
    // A phone's own bar wins when it is the taller one.
    expect(statusBarHeight(DEFAULT_DEVICE, "island")).toBe(59);
    expect(statusBarHeight(pixel, "punch")).toBe(28);
    // Otherwise the cutout's, so that it stays out of the text.
    expect(statusBarHeight(se, "island")).toBe(54);
    expect(statusBarHeight(se, "notch")).toBe(32);
    expect(statusBarHeight(se, "none")).toBe(20);
    for (const shape of SHAPES) {
      expect(shape.bar).toBeGreaterThan(0);
      expect(shapeById(shape.id)).toBe(shape);
    }
  });
});
