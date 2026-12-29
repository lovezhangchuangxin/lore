import { createApp, h, nextTick, reactive, type App } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EditorReader } from "@loreapp/mod-api";

import { DEVICES, SHAPES } from "../devices";
import { fitScale } from "../layout";
import { createPreviewPanel, type PreviewEditor } from "../panel";

let app: App | null = null;
/** The panel's ResizeObserver callback, to replay a change of room. */
let resized: (() => void) | null = null;

/** happy-dom lays nothing out: tell the panel how much room its stage has. */
function giveRoom(width: number, height: number) {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => width,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => height,
  });
}

async function mountPanel(initialTab: string | null) {
  const mirror: EditorReader = { setScale: vi.fn(), destroy: vi.fn() };
  const state = reactive({ tabId: initialTab });
  const editor: PreviewEditor = { createReader: vi.fn(() => mirror) };
  const panel = createPreviewPanel(editor);
  const root = document.createElement("div");
  document.body.appendChild(root);
  app = createApp({ render: () => h(panel, { tabId: state.tabId }) });
  app.mount(root);
  // Mounting measures the room, and the phone is drawn at the scale that gives.
  await nextTick();
  return { root, state, mirror, editor };
}

/** The toggle buttons of one segmented control. */
function choices(root: HTMLElement, label: string): HTMLButtonElement[] {
  const group = root.querySelector(`.lp-seg[aria-label="${label}"]`);
  if (!group) throw new Error(`no segmented control for ${label}`);
  return Array.from(group.querySelectorAll("button"));
}

function pressed(buttons: HTMLButtonElement[]): string | undefined {
  return buttons.find((button) => button.getAttribute("aria-pressed") === "true")?.textContent;
}

/** An inline length as a number; happy-dom rounds the string to microseconds. */
function px(value: string): number {
  const length = Number.parseFloat(value);
  expect(value.endsWith("px")).toBe(true);
  return length;
}

function screenOf(root: HTMLElement): HTMLElement {
  const screen = root.querySelector<HTMLElement>(".lp-phone .lp-screen");
  if (!screen) throw new Error("no phone screen");
  return screen;
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  app?.unmount();
  app = null;
  resized = null;
  document.body.replaceChildren();
  delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
  delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
  vi.unstubAllGlobals();
});

describe("phone preview panel", () => {
  it("renders the mirror inside the phone", async () => {
    giveRoom(1000, 1000);
    const { root, editor } = await mountPanel("示例书/正文/第1章.md");
    const reader = root.querySelector(".lp-phone .lp-screen .lp-reader .lp-mount");
    expect(reader).not.toBeNull();
    // A phone that fits is laid out at its own size.
    expect(editor.createReader).toHaveBeenCalledWith(reader, { scale: 1 });
    expect(screenOf(root).style.width).toBe(`${DEVICES[0]!.width}px`);
    expect(root.querySelector(".lp-placeholder")).toBeNull();

    const devices = choices(root, "机型");
    expect(devices).toHaveLength(DEVICES.length);
    expect(pressed(devices)).toBe(DEVICES[0]!.label);
    expect(pressed(choices(root, "外形"))).toBe("灵动岛");
    expect(root.querySelector(".lp-caption")?.textContent).toBe("393 × 852");
    // The host keeps the mirror in step with the editor: the panel has no scroll controls.
    expect(root.querySelectorAll("button")).toHaveLength(DEVICES.length + SHAPES.length);
  });

  it("lays the phone out at the fraction that fits, and the mirror with it", async () => {
    giveRoom(300, 900);
    const { root, editor, mirror } = await mountPanel("a.md");
    const first = DEVICES[0]!;
    const scale = fitScale({ width: 300, height: 900 }, first);
    expect(scale).toBeLessThan(1);
    const screen = screenOf(root);
    expect(px(screen.style.width)).toBeCloseTo(first.width * scale, 4);
    expect(Number(screen.style.getPropertyValue("--lore-reader-scale"))).toBeCloseTo(scale, 10);
    // The status bar and the reading area share the scaled screen. A tall
    // bar keeps the time at its top, beside the cutout.
    const status = screen.querySelector<HTMLElement>(".lp-status")!;
    expect(px(status.style.height)).toBeCloseTo(first.statusBar * scale, 4);
    expect(px(status.style.paddingTop)).toBeCloseTo(14 * scale, 4);
    expect(px(screen.querySelector<HTMLElement>(".lp-reader")!.style.height)).toBeCloseTo(
      (first.height - first.statusBar) * scale,
      4,
    );
    expect(editor.createReader).toHaveBeenCalledWith(screen.querySelector(".lp-reader .lp-mount"), {
      scale,
    });
    vi.mocked(mirror.setScale).mockClear();

    // A narrower panel shrinks the phone, and the mirror's text with it.
    giveRoom(200, 900);
    resized?.();
    await nextTick();
    const narrower = fitScale({ width: 200, height: 900 }, first);
    expect(px(screen.style.width)).toBeCloseTo(first.width * narrower, 4);
    expect(mirror.setScale).toHaveBeenCalledWith(narrower);
  });

  it("keeps the mirror but shows a note while nothing is open", async () => {
    giveRoom(1000, 1000);
    const { root, editor } = await mountPanel(null);
    expect(root.querySelector(".lp-placeholder")?.textContent).toContain("打开章节或文档后");
    expect(editor.createReader).toHaveBeenCalledTimes(1);
    // The note covers the reading area only: the phone, its time and its cutout
    // stay visible above it.
    expect(root.querySelector(".lp-reader .lp-placeholder")).not.toBeNull();
    expect(root.querySelector(".lp-status")?.textContent).not.toContain("打开章节");
  });

  it("mounts the mirror before the room is known, and scales it once it is", async () => {
    giveRoom(0, 0);
    const { root, editor, mirror } = await mountPanel("a.md");
    // Nothing to fit to yet: no scale, and no impossible one either.
    expect(editor.createReader).toHaveBeenCalledWith(
      root.querySelector(".lp-reader .lp-mount"),
      undefined,
    );
    expect(mirror.setScale).not.toHaveBeenCalled();

    giveRoom(300, 900);
    resized?.();
    await nextTick();
    expect(mirror.setScale).toHaveBeenCalledWith(
      fitScale({ width: 300, height: 900 }, DEVICES[0]!),
    );
    expect(screenOf(root).style.width).not.toBe("0px");
  });

  it("leaves following the tab to the host", async () => {
    giveRoom(1000, 1000);
    const { root, state, editor, mirror } = await mountPanel("a.md");
    state.tabId = "b.md";
    await nextTick();
    state.tabId = null;
    await nextTick();
    expect(root.querySelector(".lp-placeholder")).not.toBeNull();
    state.tabId = "c.md";
    await nextTick();
    expect(root.querySelector(".lp-placeholder")).toBeNull();
    // One mirror for the panel's lifetime.
    expect(editor.createReader).toHaveBeenCalledTimes(1);
    expect(mirror.destroy).not.toHaveBeenCalled();
  });

  it("switches phone and shape from the segmented controls", async () => {
    giveRoom(1000, 1000);
    const { root } = await mountPanel("a.md");
    expect(root.querySelector(".lp-cutout--island")).not.toBeNull();

    const pixel = choices(root, "机型").find((button) => button.textContent === "Pixel 8");
    pixel?.click();
    await nextTick();
    expect(screenOf(root).style.width).toBe("412px");
    expect(root.querySelector(".lp-caption")?.textContent).toBe("412 × 915");
    expect(pressed(choices(root, "机型"))).toBe("Pixel 8");

    const notch = choices(root, "外形").find((button) => button.textContent === "刘海");
    notch?.click();
    await nextTick();
    expect(root.querySelector(".lp-cutout--notch")).not.toBeNull();
    expect(root.querySelector(".lp-cutout--island")).toBeNull();
    expect(pressed(choices(root, "外形"))).toBe("刘海");
  });

  it("keeps the cutout and the time inside the status bar on a phone with a short one", async () => {
    giveRoom(1000, 1000);
    const { root } = await mountPanel("a.md");
    const se = choices(root, "机型").find((button) => button.textContent === "iPhone SE");
    se?.click();
    await nextTick();
    const screen = screenOf(root);
    const status = () => screen.querySelector<HTMLElement>(".lp-status")!;
    // An island on an iPhone SE: the bar grows to hold the cutout, the time stays at the top.
    expect(px(status().style.height)).toBe(54);
    expect(px(status().style.paddingTop)).toBe(14);
    // Without a cutout the phone's own short bar is back, and the time is centred in it.
    choices(root, "外形")
      .find((button) => button.textContent === "无")
      ?.click();
    await nextTick();
    expect(px(status().style.height)).toBe(20);
    expect(px(status().style.paddingTop)).toBe(2.5);
    // The reading area gives up exactly what the bar takes.
    expect(px(screen.querySelector<HTMLElement>(".lp-reader")!.style.height)).toBe(667 - 20);
  });

  it("destroys the mirror with the panel", async () => {
    giveRoom(1000, 1000);
    const { mirror } = await mountPanel("a.md");
    app?.unmount();
    app = null;
    expect(mirror.destroy).toHaveBeenCalledTimes(1);
  });
});
