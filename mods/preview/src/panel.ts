import {
  computed,
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type PropType,
  type Ref,
  type VNode,
} from "vue";

import type { EditorApi, EditorReader, ShellLayoutKind } from "@loreapp/mod-api";

import {
  DEFAULT_DEVICE,
  DEVICES,
  deviceById,
  SHAPES,
  statusBarHeight,
  type Device,
  type ScreenShape,
} from "./devices";
import { fitScale, FRAME, type Size } from "./layout";

/** What the panel needs from `ctx.editor`. */
export type PreviewEditor = Pick<EditorApi, "createReader">;

const EMPTY: Size = { width: 0, height: 0 };

/** Signal, battery and the rest: a stand-in for the system icons, not a live readout. */
function statusIcons(): VNode {
  return h("svg", { class: "lp-status-icons", viewBox: "0 0 54 14", "aria-hidden": "true" }, [
    h("path", {
      d: "M1 5.4a11 11 0 0 1 15.6 0M3.9 8.4a7 7 0 0 1 9.8 0M6.7 11.3a3.2 3.2 0 0 1 4.2 0",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.8,
      "stroke-linecap": "round",
    }),
    h("rect", {
      x: 29,
      y: 1,
      width: 21,
      height: 12,
      rx: 3.5,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.2,
      opacity: 0.45,
    }),
    h("rect", { x: 30.5, y: 2.5, width: 16, height: 9, rx: 2, fill: "currentColor" }),
    h("path", {
      d: "M51.5 5v4c1.2-.3 1.8-1 1.8-2s-.6-1.7-1.8-2z",
      fill: "currentColor",
      opacity: 0.45,
    }),
  ]);
}

interface SegOption<T extends string> {
  readonly id: T;
  /** Short, to fit a row of buttons. */
  readonly label: string;
  /** The whole option, for the tooltip. */
  readonly title?: string;
}

/**
 * One choice out of a few as a row of toggle buttons, like the typography
 * panel's. A native `<select>` pops a system menu the page cannot style; this
 * keeps every option in view.
 */
function segmented<T extends string>(
  label: string,
  options: readonly SegOption<T>[],
  selected: T,
  pick: (id: T) => void,
  caption?: string,
): VNode {
  return h("div", { class: "lp-row" }, [
    h("div", { class: "lp-row-head" }, [
      h("span", null, label),
      caption ? h("span", { class: "lp-caption" }, caption) : null,
    ]),
    h(
      "div",
      { class: "lp-seg", role: "group", "aria-label": label },
      options.map((entry) =>
        h(
          "button",
          {
            key: entry.id,
            type: "button",
            "aria-pressed": String(entry.id === selected),
            title: entry.title,
            onClick: () => pick(entry.id),
          },
          entry.label,
        ),
      ),
    ),
  ]);
}

/**
 * The phone preview panel: the active document as a phone shows it, scrolled
 * along with the editor. The text comes from a read-only mirror the host
 * renders and keeps in step; this only draws the phone around it and picks
 * which phone. The phone is laid out at the fraction of its size that fits
 * the panel, and the mirror's text is scaled to match (see `fitScale`).
 */
export function createPreviewPanel(editor: PreviewEditor) {
  // The chosen phone outlives closing the panel; nothing is written to disk.
  const device = shallowRef<Device>(DEFAULT_DEVICE);
  const shape = shallowRef<ScreenShape>(DEFAULT_DEVICE.shape);

  return defineComponent({
    name: "PhonePreviewPanel",
    props: {
      shell: { type: String as PropType<ShellLayoutKind>, default: "desktop" },
      tabId: { type: String as PropType<string | null>, default: null },
    },
    setup(props) {
      const room: Ref<HTMLElement | null> = ref(null);
      const mount: Ref<HTMLElement | null> = ref(null);
      const available = shallowRef<Size>(EMPTY);
      let observer: ResizeObserver | null = null;
      let reader: EditorReader | null = null;
      // A size and a scale for the phone that follow the room and the device.
      const scale = computed(() => fitScale(available.value, device.value));

      function measure(): void {
        const element = room.value;
        if (!element) return;
        const { clientWidth, clientHeight } = element;
        if (clientWidth > 0 && clientHeight > 0) {
          available.value = { width: clientWidth, height: clientHeight };
        }
      }

      onMounted(() => {
        measure();
        if (typeof ResizeObserver !== "undefined" && room.value) {
          observer = new ResizeObserver(measure);
          observer.observe(room.value);
        }
        if (mount.value) {
          reader = editor.createReader(
            mount.value,
            scale.value > 0 ? { scale: scale.value } : undefined,
          );
        }
      });

      // The text shrinks with the phone; the mirror measures and finds its
      // paragraph again.
      watch(
        scale,
        (next) => {
          if (next > 0) reader?.setScale(next);
        },
        { flush: "post" },
      );

      onBeforeUnmount(() => {
        observer?.disconnect();
        observer = null;
        reader?.destroy();
        reader = null;
      });

      return () => {
        const screen = device.value;
        const k = scale.value;
        const cutout = shape.value;
        // Every length of the phone is its own at the scale, so that the
        // screen is a real phone of that size to the mirror's layout.
        // The status bar is as tall as the cutout on it needs, so that neither
        // the cutout nor the time runs into the text below; the time sits at
        // the top of a tall bar, as on a phone with an island, and in the
        // middle of a short one.
        const bar = statusBarHeight(screen, cutout) * k;
        const timeTop = Math.min(14 * k, Math.max(0, (bar - 15 * k) / 2));
        return h("div", { class: "lp-panel" }, [
          h("div", { class: "lp-stage" }, [
            h("div", { ref: room, class: "lp-room", role: "group", "aria-label": "手机预览" }, [
              h(
                "div",
                {
                  class: "lp-phone",
                  style: {
                    width: `${screen.width * k}px`,
                    height: `${screen.height * k}px`,
                    padding: `${FRAME.bezel * k}px`,
                    borderRadius: `${FRAME.radius * k}px`,
                  },
                },
                [
                  h(
                    "div",
                    {
                      class: "lp-screen",
                      style: {
                        "--lore-reader-scale": k,
                        width: `${screen.width * k}px`,
                        height: `${screen.height * k}px`,
                      },
                    },
                    [
                      h(
                        "div",
                        {
                          class: "lp-status",
                          style: { height: `${bar}px`, paddingTop: `${timeTop}px` },
                        },
                        [
                          h("span", null, "9:41"),
                          statusIcons(),
                          cutout === "none"
                            ? null
                            : h("div", { class: `lp-cutout lp-cutout--${cutout}` }),
                        ],
                      ),
                      // The mirror stays mounted; with no document a note covers
                      // the reading area under the status bar, not the phone.
                      h(
                        "div",
                        { class: "lp-reader", style: { height: `${screen.height * k - bar}px` } },
                        [
                          h("div", { ref: mount, class: "lp-mount" }),
                          props.tabId === null
                            ? h(
                                "div",
                                { class: "lp-placeholder" },
                                "打开章节或文档后，这里显示它在手机上的阅读效果。",
                              )
                            : null,
                        ],
                      ),
                    ],
                  ),
                ],
              ),
            ]),
          ]),
          h("div", { class: "lp-controls" }, [
            segmented(
              "机型",
              DEVICES.map((entry) => ({
                id: entry.id,
                label: entry.label,
                title: `${entry.name} · ${entry.width}×${entry.height}`,
              })),
              screen.id,
              (id) => {
                const found = deviceById(id);
                if (found) device.value = found;
              },
              `${screen.width} × ${screen.height}`,
            ),
            segmented(
              "外形",
              SHAPES.map((entry) => ({ id: entry.id, label: entry.name })),
              cutout,
              (id) => {
                shape.value = id;
              },
            ),
          ]),
        ]);
      };
    },
  });
}
