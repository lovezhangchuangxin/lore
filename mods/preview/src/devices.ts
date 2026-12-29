/** How the front camera sits in a screen; `none` is a plain edge. */
export type ScreenShape = "notch" | "punch" | "island" | "none";

export interface Device {
  readonly id: string;
  /** Full name, for tooltips and the size caption. */
  readonly name: string;
  /** Short name for the segmented control. */
  readonly label: string;
  /** Screen size in CSS pixels, which is what the WebView lays out by. */
  readonly width: number;
  readonly height: number;
  /** Height the system reserves for its status bar at the top. */
  readonly statusBar: number;
  readonly shape: ScreenShape;
}

/** Phones people read on. Sizes are the logical screen size, not the panel count. */
export const DEVICES: readonly Device[] = [
  {
    id: "iphone-15",
    name: "iPhone 15",
    label: "iPhone 15",
    width: 393,
    height: 852,
    statusBar: 59,
    shape: "island",
  },
  {
    id: "iphone-se",
    name: "iPhone SE",
    label: "iPhone SE",
    width: 375,
    height: 667,
    statusBar: 20,
    shape: "none",
  },
  {
    id: "pixel-8",
    name: "Pixel 8",
    label: "Pixel 8",
    width: 412,
    height: 915,
    statusBar: 28,
    shape: "punch",
  },
  {
    id: "android",
    name: "Android 常见尺寸",
    label: "Android",
    width: 360,
    height: 800,
    statusBar: 24,
    shape: "punch",
  },
];

export interface Shape {
  readonly id: ScreenShape;
  readonly name: string;
  /**
   * The status bar height the cutout needs under it, in the phone's own
   * pixels. A shape can be put on any phone, including one with a shorter
   * status bar of its own.
   */
  readonly bar: number;
}

export const SHAPES: readonly Shape[] = [
  { id: "notch", name: "刘海", bar: 32 },
  { id: "punch", name: "挖孔", bar: 28 },
  { id: "island", name: "灵动岛", bar: 54 },
  { id: "none", name: "无", bar: 20 },
];

export function deviceById(id: string): Device | undefined {
  return DEVICES.find((device) => device.id === id);
}

export function shapeById(id: ScreenShape): Shape | undefined {
  return SHAPES.find((shape) => shape.id === id);
}

/** The status bar a phone shows with a shape on it: the taller of its own and the shape's. */
export function statusBarHeight(device: Device, shape: ScreenShape): number {
  return Math.max(device.statusBar, shapeById(shape)?.bar ?? 0);
}

export const DEFAULT_DEVICE: Device = DEVICES[0]!;
