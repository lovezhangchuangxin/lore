import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { describe, expect, it } from "vitest";

import type { DocumentStatus } from "@loreapp/mod-api";

import RecoveryDialog from "../components/RecoveryDialog.vue";
import WorkbenchDialogs from "../components/WorkbenchDialogs.vue";
import { formatRecoveryTime } from "../workbench/format";

const recovery = {
  content: "恢复内容",
  savedAtMs: 1_700_000_000_000,
  deviceId: "device-other",
  deviceName: "书房电脑",
  fromOtherDevice: true,
  stale: true,
};

describe("recovery prompt UI", () => {
  it("shows the source device and time and emits restore / discard / later choices", async () => {
    const wrapper = mount(RecoveryDialog, {
      props: { title: "第1章 初入", recovery },
    });
    expect(wrapper.text()).toContain("发现未保存的恢复日志");
    expect(wrapper.text()).toContain("书房电脑");
    expect(wrapper.text()).toContain(formatRecoveryTime(recovery.savedAtMs));
    expect(wrapper.text()).toContain("早于磁盘文件当前的修改时间");
    expect(wrapper.text()).toContain("继续编辑和保存都不会清理它");

    await wrapper.get("button.lore-primary-button").trigger("click");
    expect(wrapper.emitted("restore")).toHaveLength(1);
    const discard = wrapper.findAll("button").find((button) => button.text() === "丢弃日志");
    expect(discard).toBeDefined();
    await discard?.trigger("click");
    expect(wrapper.emitted("discard")).toHaveLength(1);
    const later = wrapper.findAll("button").find((button) => button.text() === "稍后处理");
    await later?.trigger("click");
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    wrapper.unmount();
  });

  it("explains a stale same-device log and closes on Escape unless the IME owns it", async () => {
    const sameDevice = { ...recovery, fromOtherDevice: false, deviceName: "本机" };
    const wrapper = mount(RecoveryDialog, {
      props: { title: "第1章 初入", recovery: sameDevice },
      attachTo: document.body,
    });
    await nextTick();
    expect(wrapper.text()).toContain("本机");
    expect(wrapper.text()).toContain("早于磁盘文件当前的修改时间");
    expect(wrapper.text()).not.toContain("来自另一台设备");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true }));
    expect(wrapper.emitted("cancel")).toBeUndefined();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    wrapper.unmount();
  });

  it("wires recovery prompt choices through WorkbenchDialogs", async () => {
    const tab = {
      id: "示例书/正文/第1章 初入.md",
      title: "第1章 初入",
      kind: "chapter",
      saveState: "saved",
      hasUnsaved: false,
      wordCount: 4,
      encoding: "UTF-8",
      newline: "lf",
      bom: false,
      lossy: false,
      needsNormalization: false,
      saveError: null,
      unconfirmed: false,
      conflict: false,
      pending: null,
      recovery,
      recoveryError: null,
    } satisfies DocumentStatus;
    const wrapper = mount(WorkbenchDialogs, {
      props: {
        prompt: null,
        confirm: null,
        dialogBusy: false,
        importReport: null,
        discardPrompt: null,
        normalizePrompt: null,
        recoveryPrompt: tab,
        explicitOverwrite: true,
      },
    });
    expect(wrapper.text()).toContain("只有选择“覆盖磁盘”才会写回文件");
    expect(wrapper.text()).toContain("原草稿会先归档到本机恢复中心");
    expect(wrapper.text()).not.toContain("正常的保存流程");
    await wrapper.get("button.lore-primary-button").trigger("click");
    expect(wrapper.emitted("restoreRecovery")).toHaveLength(1);
    const discard = wrapper.findAll("button").find((button) => button.text() === "丢弃日志");
    await discard?.trigger("click");
    expect(wrapper.emitted("discardRecovery")).toHaveLength(1);
    const later = wrapper.findAll("button").find((button) => button.text() === "稍后处理");
    await later?.trigger("click");
    expect(wrapper.emitted("dismissRecovery")).toHaveLength(1);
    wrapper.unmount();
  });
});
