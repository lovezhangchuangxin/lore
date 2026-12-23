import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick } from "vue";

import { SlotRegistry } from "@loreapp/ui-slots";

import { createSlotRenderer, type SlotRenderError } from "../index";

declare module "@loreapp/ui-slots" {
  interface SlotMap {
    "test.list": { kind: "list"; props: { label: string } };
    "test.keyed": { kind: "keyed"; props: { label: string } };
    "test.hoc": { kind: "hoc"; props: { label: string } };
  }
}

function setupRegistry(): SlotRegistry {
  const registry = new SlotRegistry();
  registry.declare("test.list", "list");
  registry.declare("test.keyed", "keyed");
  registry.declare("test.hoc", "hoc");
  return registry;
}

const Label = defineComponent({
  props: { label: { type: String, default: "" }, slotKey: { type: String, default: "" } },
  setup(props) {
    return () => h("span", { class: "label" }, `${props.label}:${props.slotKey}`);
  },
});

function Wrap(tag: string) {
  return defineComponent({
    setup(_props, { slots }) {
      return () => h("div", { class: `wrap-${tag}` }, slots.default?.());
    },
  });
}

describe("createSlotRenderer", () => {
  it("renders list entries in order and reacts to registry changes", async () => {
    const registry = setupRegistry();
    const { SlotList } = createSlotRenderer(registry, { onError: () => undefined });
    const disposeB = registry.register({
      name: "test.list",
      id: "b",
      order: 2,
      value: Label,
    });
    registry.register({ name: "test.list", id: "a", order: 1, value: Label });

    const wrapper = mount(SlotList, {
      props: { name: "test.list", slotProps: { label: "hi" } },
    });
    expect(wrapper.findAll(".label").map((node) => node.text())).toEqual(["hi:", "hi:"]);

    disposeB();
    await nextTick();
    expect(wrapper.findAll(".label")).toHaveLength(1);
    wrapper.unmount();
  });

  it("renders keyed entries and can select a single key", () => {
    const registry = setupRegistry();
    const { SlotKeyed } = createSlotRenderer(registry, { onError: () => undefined });
    registry.register({ name: "test.keyed", id: "stats", value: Label });
    registry.register({ name: "test.keyed", id: "assistant", value: Label });

    const all = mount(SlotKeyed, { props: { name: "test.keyed", slotProps: { label: "x" } } });
    expect(all.findAll(".label").map((node) => node.text())).toEqual(["x:", "x:"]);

    const one = mount(SlotKeyed, {
      props: { name: "test.keyed", entryKey: "assistant", slotProps: { label: "x" } },
    });
    expect(one.findAll(".label").map((node) => node.text())).toEqual(["x:"]);
  });

  it("wraps default content with hoc entries from the outside in", () => {
    const registry = setupRegistry();
    const { SlotHoc } = createSlotRenderer(registry, { onError: () => undefined });
    registry.register({ name: "test.hoc", id: "outer", order: 1, value: Wrap("a") });
    registry.register({ name: "test.hoc", id: "inner", order: 2, value: Wrap("b") });

    const wrapper = mount(SlotHoc, {
      props: { name: "test.hoc" },
      slots: { default: () => h("p", { class: "content" }, "text") },
    });
    expect(wrapper.find(".wrap-a .wrap-b .content").text()).toBe("text");
  });

  it("reports entry errors with the owning mod and keeps siblings rendered", () => {
    const registry = setupRegistry();
    const errors: SlotRenderError[] = [];
    const { SlotList } = createSlotRenderer(registry, { onError: (report) => errors.push(report) });
    const Broken = defineComponent({
      setup() {
        throw new Error("boom");
      },
    });
    registry.register({ name: "test.list", id: "broken", owner: "mod-bad", value: Broken });
    registry.register({ name: "test.list", id: "ok", owner: "mod-good", value: Label });

    const wrapper = mount(SlotList, {
      props: { name: "test.list", slotProps: { label: "ok" } },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.entry?.owner).toBe("mod-bad");
    expect(errors[0]?.info).toBeTruthy();
    expect(wrapper.findAll(".label").map((node) => node.text())).toEqual(["ok:"]);
  });

  it("uses console.error by default when a component fails", () => {
    const registry = setupRegistry();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { SlotSingle } = createSlotRenderer(registry);
    const Broken = defineComponent({
      setup() {
        throw new Error("boom");
      },
    });
    registry.register({ name: "test.list", id: "broken", owner: "mod-bad", value: Broken });
    const wrapper = mount(SlotSingle, { props: { name: "test.list" } });
    expect(spy).toHaveBeenCalled();
    expect(String(spy.mock.calls[0]?.[0])).toContain("mod-bad");
    spy.mockRestore();
    wrapper.unmount();
  });

  it("reports host-content errors separately instead of blaming hoc wrappers", () => {
    const registry = setupRegistry();
    const errors: SlotRenderError[] = [];
    const { SlotHoc } = createSlotRenderer(registry, { onError: (report) => errors.push(report) });
    registry.register({ name: "test.hoc", id: "theme", owner: "mod-theme", value: Wrap("theme") });
    const BrokenHost = defineComponent({
      setup() {
        throw new Error("host boom");
      },
    });
    const wrapper = mount(SlotHoc, {
      props: { name: "test.hoc" },
      slots: { default: () => h(BrokenHost) },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.entry).toBeNull();
    wrapper.unmount();
  });
});
