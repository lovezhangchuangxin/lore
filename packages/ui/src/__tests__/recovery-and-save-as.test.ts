import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  DraftCatalog,
  PendingRename,
  RenameAbandonCatalog,
  RenameAbandonReceipt,
} from "@loreapp/host";
import type { DocumentStatus } from "@loreapp/mod-api";

const holder = vi.hoisted(() => ({ store: null as unknown }));

vi.mock("../runtime", async () => {
  const { defineComponent, h } = await import("vue");
  const SlotKeyed = defineComponent({
    name: "SlotKeyed",
    setup: () => () => h("div"),
  });
  return {
    getWorkbenchRuntime: () => ({
      get workbench() {
        return holder.store;
      },
      slots: { SlotKeyed },
    }),
  };
});

import MobileEditorBar from "../components/mobile/MobileEditorBar.vue";
import VaultRecoveryDialog from "../components/VaultRecoveryDialog.vue";
import WorkbenchStatusBar from "../components/desktop/WorkbenchStatusBar.vue";

function tab(overrides: Partial<DocumentStatus> = {}): DocumentStatus {
  return {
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
    recovery: null,
    recoveryError: null,
    ...overrides,
  };
}

function makeStore() {
  const pendingRename = ref<PendingRename | null>(null);
  const operationUncertain = ref(false);
  const needsReview = ref<string | null>(null);
  const busy = ref(false);
  const loading = ref(false);
  const canExportDraft = ref(true);
  const errorMessage = ref<string | null>(null);
  const store = {
    pendingRename,
    operationUncertain,
    needsReview,
    busy,
    loading,
    canExportDraft,
    errorMessage,
    refreshPlan: vi.fn(async () => undefined),
    listDrafts: vi.fn<() => Promise<DraftCatalog>>(async () => ({ entries: [], warnings: [] })),
    listRenameAbandons: vi.fn<() => Promise<RenameAbandonCatalog>>(async () => ({
      entries: [],
      warnings: [],
    })),
    inspectDraft: vi.fn(),
    reconcileRename: vi.fn(async () => false),
    abandonRename: vi.fn<(token: string) => Promise<RenameAbandonReceipt | null>>(async () => null),
    saveDraftAs: vi.fn(async () => false),
    discardDraft: vi.fn(async () => false),
    acknowledgeUncertain: vi.fn(async () => true),
  };
  holder.store = store;
  return store;
}

function byText(wrapper: VueWrapper, text: string) {
  return wrapper.findAll("button").find((button) => button.text() === text);
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("vault recovery abandon", () => {
  it("requires confirmation before archiving evidence and lists abandoned records", async () => {
    const store = makeStore();
    const record: RenameAbandonReceipt["record"] = {
      id: "c".repeat(32),
      source: "preparing.json",
      from: null,
      to: null,
      abandonedAtMs: 1_700_000_000_000,
      evidenceSha256: "a".repeat(64),
      evidenceBytes: 42,
      message: "已保留原始计划字节。",
    };
    const catalog: RenameAbandonCatalog = {
      entries: [record],
      warnings: ["另一份已放弃记录无法读取，原件已保留。"],
    };
    const offer = {
      token: "offer-token",
      message: "确认放弃会先把原始字节保留为证据，再结束未决状态。",
    };
    store.pendingRename.value = {
      from: null,
      to: null,
      token: null,
      message: "无法核实改名计划，已暂停本书库写入。",
      abandon: offer,
    };
    store.listRenameAbandons.mockResolvedValue(catalog);
    store.abandonRename.mockImplementation(async (token) => {
      if (token !== offer.token) return null;
      store.pendingRename.value = null;
      return { record, warning: null };
    });
    const wrapper = mount(VaultRecoveryDialog, { attachTo: document.body });
    await flushPromises();

    expect(wrapper.text()).toContain("无法核实改名计划");
    expect(wrapper.text()).toContain("已放弃的改名记录");
    expect(wrapper.text()).toContain(record.id);
    expect(wrapper.text()).toContain(record.evidenceSha256);
    expect(wrapper.text()).toContain("42 字节");
    expect(wrapper.text()).toContain(catalog.warnings[0]);
    expect(store.abandonRename).not.toHaveBeenCalled();

    const abandon = byText(wrapper, "放弃未完成改名");
    expect(abandon).toBeDefined();
    await abandon!.trigger("click");
    expect(wrapper.text()).toContain(offer.message);
    expect(wrapper.text()).toContain("原始计划字节会先归档到本机证据目录");
    expect(store.abandonRename).not.toHaveBeenCalled();

    await byText(wrapper, "取消放弃")!.trigger("click");
    expect(byText(wrapper, "确认放弃并保存证据")).toBeUndefined();

    await byText(wrapper, "放弃未完成改名")!.trigger("click");
    await byText(wrapper, "确认放弃并保存证据")!.trigger("click");
    await flushPromises();
    expect(store.abandonRename).toHaveBeenCalledExactlyOnceWith(offer.token);
    expect(wrapper.get('[role="status"]').text()).toContain("已放弃未完成改名");
    expect(wrapper.get('[role="status"]').text()).toContain(record.id);
    expect(wrapper.text()).not.toContain("无法核实改名计划");
    expect(store.listRenameAbandons).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it("preserves foreign or unrecognized plans without offering abandon", async () => {
    const store = makeStore();
    store.pendingRename.value = {
      from: null,
      to: null,
      token: null,
      message: "改名计划声明属于另一书库，原件已保留。",
    };
    store.listRenameAbandons.mockResolvedValue({
      entries: [],
      warnings: ["已放弃记录目录无法读取，原件已保留。"],
    });
    const wrapper = mount(VaultRecoveryDialog, { attachTo: document.body });
    await flushPromises();

    expect(wrapper.text()).toContain("改名计划声明属于另一书库");
    expect(wrapper.text()).toContain("已放弃记录目录无法读取");
    expect(byText(wrapper, "放弃未完成改名")).toBeUndefined();
    expect(byText(wrapper, "确认放弃并保存证据")).toBeUndefined();
    expect(store.abandonRename).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe("conflicted editor save-as exits", () => {
  it("shows the overwrite refusal and emits save-as from the desktop status bar", async () => {
    const active = tab({
      conflict: true,
      saveState: "error",
      hasUnsaved: true,
      saveError: "文件已在外部修改。覆盖失败：原位置已是另一文件，不能覆盖。请另存或重新打开核对。",
    });
    const wrapper = mount(WorkbenchStatusBar, {
      props: { activeTab: active, canSaveAs: true },
    });
    expect(wrapper.text()).toContain(
      "覆盖失败：原位置已是另一文件，不能覆盖。请另存或重新打开核对。",
    );
    expect(byText(wrapper, "覆盖磁盘")).toBeDefined();
    expect(byText(wrapper, "加载磁盘版本")).toBeDefined();
    const saveAs = byText(wrapper, "另存为新文档");
    expect(saveAs).toBeDefined();
    await saveAs!.trigger("click");
    expect(wrapper.emitted("saveAs")).toEqual([[active.id]]);
    wrapper.unmount();

    const withoutLocal = mount(WorkbenchStatusBar, {
      props: { activeTab: active, canSaveAs: false },
    });
    expect(byText(withoutLocal, "另存为新文档")).toBeUndefined();
    withoutLocal.unmount();
  });

  it("emits save-as only for local-record conflicts from the mobile editor bar", async () => {
    const active = tab({
      conflict: true,
      saveState: "error",
      hasUnsaved: true,
      saveError: "外部修改。覆盖失败：原位置已是另一文件。",
    });
    const wrapper = mount(MobileEditorBar, {
      props: { tab: active, mode: "formatted", canSaveAs: true },
    });
    expect(wrapper.text()).toContain("覆盖失败：原位置已是另一文件");
    const saveAs = byText(wrapper, "另存为新文档");
    expect(saveAs).toBeDefined();
    await saveAs!.trigger("click");
    expect(wrapper.emitted("saveAs")).toEqual([[active.id]]);
    wrapper.unmount();

    const withoutLocal = mount(MobileEditorBar, {
      props: { tab: active, mode: "formatted", canSaveAs: false },
    });
    expect(byText(withoutLocal, "另存为新文档")).toBeUndefined();
    withoutLocal.unmount();
  });
});
