import {
  defineComponent,
  h,
  onErrorCaptured,
  onScopeDispose,
  shallowRef,
  type Component,
  type PropType,
  type ShallowRef,
  type VNode,
} from "vue";

import type { SlotEntry, SlotName, SlotRegistry } from "@loreapp/ui-slots";

export interface SlotRenderError {
  /** Null when the failure happened in host content inside a hoc chain. */
  readonly entry: SlotEntry | null;
  readonly error: unknown;
  readonly info: string;
}

export interface SlotRendererOptions {
  /** Called when a slot component throws; use `entry.owner` for attribution. */
  readonly onError?: (report: SlotRenderError) => void;
}

export type SlotEntryProps = Record<string, unknown>;

/**
 * Subscribe to snapshots of a single slot. The returned ref only changes when
 * the slot registry publishes a new snapshot.
 */
export function useSlotSnapshot(
  registry: SlotRegistry,
  name: SlotName | string,
): Readonly<ShallowRef<readonly SlotEntry[]>> {
  const entries = shallowRef<readonly SlotEntry[]>(registry.snapshot(name as SlotName));
  const unsubscribe = registry.subscribe(() => {
    entries.value = registry.snapshot(name as SlotName);
  });
  onScopeDispose(unsubscribe);
  return entries;
}

/**
 * Create Vue renderers bound to a slot registry. Each entry is rendered inside
 * an error boundary so a failing Mod component is reported with its owner and
 * does not break sibling entries.
 */
export function createSlotRenderer(registry: SlotRegistry, options: SlotRendererOptions = {}) {
  const reportError =
    options.onError ??
    ((report: SlotRenderError) => {
      const target = report.entry
        ? `${report.entry.name}#${report.entry.id}, owner=${report.entry.owner ?? "unknown"}`
        : "host content";
      console.error(`[lore:ui] slot component failed (${target})`, report.error);
    });

  const SlotEntryHost = defineComponent({
    name: "SlotEntryHost",
    props: {
      entry: { type: Object as PropType<SlotEntry>, required: true },
      slotProps: { type: Object as PropType<SlotEntryProps>, default: () => ({}) },
      inner: { type: Function as PropType<() => VNode[]>, default: undefined },
    },
    setup(props) {
      onErrorCaptured((error, _instance, info) => {
        reportError({ entry: props.entry, error, info });
        return false;
      });
      return () => {
        const component = props.entry.value as Component;
        const wrapperSlots = props.inner ? { default: () => props.inner?.() ?? [] } : undefined;
        return h(component, props.slotProps, wrapperSlots);
      };
    },
  });

  const commonProps = {
    name: { type: String as PropType<SlotName>, required: true },
    slotProps: { type: Object as PropType<SlotEntryProps>, default: () => ({}) },
  } as const;

  const SlotContentBoundary = defineComponent({
    name: "SlotContentBoundary",
    props: {
      inner: { type: Function as PropType<() => VNode[]>, required: true },
    },
    setup(props) {
      onErrorCaptured((error, _instance, info) => {
        reportError({ entry: null, error, info });
        return false;
      });
      return () => props.inner();
    },
  });

  const SlotList = defineComponent({
    name: "SlotList",
    props: commonProps,
    setup(props) {
      const entries = useSlotSnapshot(registry, props.name);
      return () =>
        entries.value.map((entry) =>
          h(SlotEntryHost, {
            key: `${entry.id}:${entry.seq}`,
            entry,
            slotProps: props.slotProps,
          }),
        );
    },
  });

  const SlotSingle = defineComponent({
    name: "SlotSingle",
    props: commonProps,
    setup(props) {
      const entries = useSlotSnapshot(registry, props.name);
      return () => {
        const entry = entries.value[0];
        return entry
          ? h(SlotEntryHost, {
              key: `${entry.id}:${entry.seq}`,
              entry,
              slotProps: props.slotProps,
            })
          : null;
      };
    },
  });

  const SlotKeyed = defineComponent({
    name: "SlotKeyed",
    props: {
      ...commonProps,
      entryKey: { type: String, default: undefined },
    },
    setup(props) {
      const entries = useSlotSnapshot(registry, props.name);
      return () =>
        entries.value
          .filter((entry) => props.entryKey === undefined || entry.id === props.entryKey)
          .map((entry) =>
            h(SlotEntryHost, {
              key: `${entry.id}:${entry.seq}`,
              entry,
              slotProps: props.slotProps,
            }),
          );
    },
  });

  /**
   * Higher-order wrappers wrap the default slot content from the outside in:
   * entries sorted by order/sequence, index 0 is the outermost wrapper.
   */
  const SlotHoc = defineComponent({
    name: "SlotHoc",
    props: commonProps,
    setup(props, { slots }) {
      const entries = useSlotSnapshot(registry, props.name);
      return () => {
        const defaultSlot = slots.default;
        let content: VNode[] = [
          h(SlotContentBoundary, {
            key: "host-content",
            inner: () => (defaultSlot ? defaultSlot() : []),
          }),
        ];
        for (let index = entries.value.length - 1; index >= 0; index -= 1) {
          const entry = entries.value[index];
          if (!entry) {
            continue;
          }
          const inner = content;
          content = [
            h(SlotEntryHost, {
              key: `${entry.id}:${entry.seq}`,
              entry,
              slotProps: props.slotProps,
              inner: () => inner,
            }),
          ];
        }
        return content;
      };
    },
  });

  return { SlotList, SlotSingle, SlotKeyed, SlotHoc, SlotEntryHost };
}
