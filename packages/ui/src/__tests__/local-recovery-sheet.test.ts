import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";

import {
  HostError,
  type LocalRecovery,
  type LocalRecoveryCopy,
  type LocalRecoveryEntry,
} from "@loreapp/host";
import LocalRecoverySheet from "../components/mobile/LocalRecoverySheet.vue";

const entry: LocalRecoveryEntry = {
  id: "snapshot",
  tree: "content://provider/tree/library",
  relPath: "书/正文/一.md",
  savedAtMs: 1700000000000,
  source: "archive",
  integrity: "structure",
  versions: ["draft", "before", "prior"],
  deviceName: "测试机",
  byteCount: 123,
};
const draft: LocalRecoveryCopy = {
  version: "draft",
  content: "新稿",
  encoding: "UTF-8",
  bom: false,
  newline: "LF",
  lossy: false,
  truncated: false,
  byteCount: 6,
};

function escape(isComposing = false) {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const inventoryBase = {
  unreadable: 1,
  totalBytes: 123,
  archiveBytes: 123,
  importedBytes: 0,
  damagedBytes: 0,
  totalEntries: 1,
  entries: [entry],
  operations: [],
};
async function showCenter() {
  const recovery = {
    list: vi.fn<LocalRecovery["list"]>().mockResolvedValue(inventoryBase),
    inspect: vi.fn<LocalRecovery["inspect"]>().mockImplementation(async (_, version) => {
      if (version === "before")
        return {
          ...draft,
          version: "before",
          content: "旧稿",
          encoding: "UTF-16LE",
          bom: true,
          byteCount: 6,
          lossy: true,
        };
      if (version === "prior") return { ...draft, version: "prior", content: "", byteCount: 0 };
      return draft;
    }),
    checkOperation: vi.fn<LocalRecovery["checkOperation"]>(),
    pickArchive: vi.fn<LocalRecovery["pickArchive"]>(),
    keepArchive: vi.fn<LocalRecovery["keepArchive"]>(),
    releasePreview: vi.fn<LocalRecovery["releasePreview"]>().mockResolvedValue(undefined),
    backupArchive: vi.fn<LocalRecovery["backupArchive"]>(),
    removeArchive: vi.fn<LocalRecovery["removeArchive"]>(),
    exportCopy: vi.fn<LocalRecovery["exportCopy"]>(),
  };
  const wrapper = mount(LocalRecoverySheet, { props: { recovery }, attachTo: document.body });
  await flushPromises();
  return { wrapper, recovery };
}

describe("local recovery without an open vault", () => {
  it("opens surviving records on demand, distinguishes versions and exports by selection only", async () => {
    const { wrapper, recovery } = await showCenter();
    expect(wrapper.get('[role="alert"]').text()).toContain("1 项无法读取");
    expect(recovery.inspect).not.toHaveBeenCalled();
    await wrapper.get(".recovery-row").trigger("click");
    await flushPromises();
    expect(recovery.inspect).toHaveBeenCalledExactlyOnceWith(entry.id, "draft");
    expect(wrapper.get(".ui-button--primary").attributes("disabled")).toBeDefined();
    expect(wrapper.get("pre").text()).toBe("新稿");
    expect(wrapper.get("details").text()).toContain(entry.tree);
    const tabs = wrapper.findAll("[aria-pressed]");
    await tabs[1]!.trigger("click");
    await flushPromises();
    expect(recovery.inspect).toHaveBeenLastCalledWith(entry.id, "before");
    expect(wrapper.get("pre").text()).toBe("旧稿");
    expect(wrapper.text()).toContain("UTF-16LE · BOM");
    expect(wrapper.text()).toContain("另存时保留原始字节");
    recovery.exportCopy
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("回读失败"))
      .mockResolvedValueOnce("副本 (2).md");
    const save = wrapper.get("button.ui-button--primary");
    await save.trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="status"]').text()).toContain("已取消");
    await save.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("本次另存未清理记录。回读失败");
    expect(wrapper.get("pre").text()).toBe("旧稿");
    await save.trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="status"]').text()).toContain("副本 (2).md");
    expect(recovery.exportCopy).toHaveBeenCalledTimes(3);
    for (const args of recovery.exportCopy.mock.calls) expect(args).toEqual([entry.id, "before"]);
    await tabs[2]!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("此版本为空文件");
    expect(wrapper.find("pre").exists()).toBe(false);
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("never claims a missing record was retained if it vanishes after preview", async () => {
    const { wrapper, recovery } = await showCenter();
    await wrapper.get(".recovery-row").trigger("click");
    await flushPromises();
    recovery.exportCopy.mockRejectedValueOnce(new HostError("stale", "记录已变化，请刷新列表"));
    await wrapper.get("[aria-pressed]").trigger("click");
    await flushPromises();
    await wrapper.get("button.ui-button--primary").trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe("记录已变化，请刷新列表");
    expect(wrapper.get("pre").text()).toBe("新稿");
    wrapper.unmount();
  });

  it("allows refresh after a stale record and never exports an unseen replacement", async () => {
    const { wrapper, recovery } = await showCenter();
    recovery.inspect.mockRejectedValueOnce(new HostError("stale", "记录已变化，请刷新列表"));
    await wrapper.get(".recovery-row").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("记录已变化");
    expect(wrapper.find("pre").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("导出原始字节");
    expect(wrapper.text()).toContain("刷新后重新选择记录");
    escape();
    await flushPromises();
    recovery.list.mockResolvedValueOnce({
      ...inventoryBase,
      totalEntries: 0,
      entries: [],
      unreadable: 0,
      totalBytes: 0,
      archiveBytes: 0,
    });
    await wrapper.get('[aria-label="刷新记录"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("暂无可读取");
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(recovery.exportCopy).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("keeps the selected preview while the picker is open and respects IME Escape", async () => {
    const { wrapper, recovery } = await showCenter();
    await wrapper.get(".recovery-row").trigger("click");
    await flushPromises();
    let cancel!: () => void;
    const picker = new Promise<null>((resolve) => {
      cancel = () => resolve(null);
    });
    recovery.exportCopy.mockReturnValueOnce(picker);
    await wrapper.get("[aria-pressed]").trigger("click");
    await flushPromises();
    await wrapper.get("button.ui-button--primary").trigger("click");
    escape();
    expect(wrapper.get('[aria-label="关闭恢复中心"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find("pre").exists()).toBe(true);
    cancel();
    await flushPromises();
    escape(true);
    await flushPromises();
    expect(wrapper.find("pre").exists()).toBe(true);
    escape();
    await flushPromises();
    expect(wrapper.find(".recovery-row").exists()).toBe(true);
    expect(wrapper.emitted("close")).toBeUndefined();
    escape();
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();
  });

  it("requires a complete backup, cancel by default and explicit confirmation for one archive", async () => {
    const { wrapper, recovery } = await showCenter();
    const backup = { tree: "content://target", name: "完整.lore", identity: "provider-file-id" };
    expect(wrapper.text()).toContain("123 字节");
    await wrapper.get(".recovery-row").trigger("click");
    await flushPromises();
    recovery.backupArchive
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("空间不足"))
      .mockResolvedValue(backup);
    async function prepare() {
      await wrapper.findAll(".ui-button").at(-1)!.trigger("click");
      await flushPromises();
    }
    await prepare();
    expect(wrapper.text()).toContain("已取消备份");
    await prepare();
    expect(wrapper.text()).toContain("空间不足");
    await prepare();
    expect(wrapper.text()).toContain(backup.name);
    expect(document.activeElement?.textContent).toContain("保留本机归档");
    escape();
    await flushPromises();
    expect(recovery.removeArchive).not.toHaveBeenCalled();
    await prepare();
    recovery.removeArchive.mockRejectedValueOnce(new Error("副本变化"));
    await wrapper.get(".ui-button--danger").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("副本变化");
    expect(recovery.removeArchive).toHaveBeenCalledWith(entry.id, backup);
    expect(wrapper.find(".ui-button--danger").exists()).toBe(false);
    await prepare();
    expect(recovery.backupArchive).toHaveBeenCalledTimes(5);
    await wrapper.get(".ui-button--danger").trigger("click");
    await flushPromises();
    expect(recovery.list).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });
  it("does not decode or offer removal for damaged records", async () => {
    const { wrapper, recovery } = await showCenter();
    recovery.list.mockResolvedValue({
      ...inventoryBase,
      entries: [{ ...entry, source: "damaged", savedAtMs: null, integrity: null, versions: [] }],
      unreadable: 0,
      totalBytes: 123,
      archiveBytes: 0,
    });
    await wrapper.get('[aria-label="刷新记录"]').trigger("click");
    await flushPromises();
    await wrapper.get(".recovery-row").trigger("click");
    await flushPromises();
    expect(recovery.inspect).not.toHaveBeenCalled();
    expect(wrapper.text()).not.toContain("备份完整归档");
    await wrapper.get(".ui-button--primary").trigger("click");
    expect(recovery.exportCopy).toHaveBeenCalledWith(entry.id, "raw");
    wrapper.unmount();
  });
});

describe("portable archives and interrupted operations", () => {
  it("only offers raw export for a damaged local payload, never a failed picker preview", async () => {
    const { wrapper, recovery } = await showCenter();
    recovery.inspect.mockRejectedValue(new Error("校验失败"));
    await wrapper.get(".recovery-row").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("导出原始字节");
    escape();
    await flushPromises();
    recovery.pickArchive.mockResolvedValueOnce({
      ...entry,
      id: "preview/data",
      source: "imported",
    });
    await wrapper.get(".ui-button--block").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("请保留外部备份");
    expect(wrapper.text()).not.toContain("导出原始字节");
    expect(wrapper.text()).not.toContain("加入本机恢复中心");
    wrapper.unmount();
    expect(recovery.releasePreview).toHaveBeenCalledExactlyOnceWith("preview/data");
  });

  it("keeps only the selected preview and drops a late result even after returning", async () => {
    const { wrapper, recovery } = await showCenter();
    await wrapper.get(".recovery-row").trigger("click");
    await flushPromises();
    const read = deferred<LocalRecoveryCopy>();
    recovery.inspect.mockReturnValueOnce(read.promise).mockResolvedValueOnce({
      ...draft,
      version: "prior",
      content: "开头",
      byteCount: 16 * 1024 ** 2,
      truncated: true,
    });
    const tabs = wrapper.findAll("[aria-pressed]");
    await tabs[1]!.trigger("click");
    expect(wrapper.find("pre").exists()).toBe(false);
    expect(wrapper.find(".ui-button--primary").exists()).toBe(false);
    await tabs[2]!.trigger("click");
    await flushPromises();
    read.resolve({ ...draft, version: "before", content: "迟到" });
    await flushPromises();
    expect(wrapper.get("pre").text()).toBe("开头");
    expect(wrapper.text()).toContain("仅预览开头");
    await wrapper.get(".ui-button--primary").trigger("click");
    await flushPromises();
    expect(recovery.exportCopy).toHaveBeenCalledExactlyOnceWith(entry.id, "prior");
    const late = deferred<LocalRecoveryCopy>();
    recovery.inspect.mockReturnValueOnce(late.promise);
    await tabs[0]!.trigger("click");
    escape();
    await flushPromises();
    late.reject(new Error("过期的错误"));
    await flushPromises();
    expect(wrapper.text()).not.toContain("过期的错误");
    expect(wrapper.find(".recovery-row").exists()).toBe(true);
    wrapper.unmount();
  });

  it("releases a late picker token after unmount without inspecting it", async () => {
    const { wrapper, recovery } = await showCenter();
    const picker = deferred<LocalRecoveryEntry>();
    recovery.pickArchive.mockReturnValueOnce(picker.promise);
    await wrapper.get(".ui-button--block").trigger("click");
    wrapper.unmount();
    picker.resolve({ ...entry, source: "imported", id: "late-preview" });
    await flushPromises();
    expect(recovery.releasePreview).toHaveBeenCalledExactlyOnceWith("late-preview");
    expect(recovery.inspect).not.toHaveBeenCalled();
    expect(recovery.keepArchive).not.toHaveBeenCalled();
  });

  it("fetches one page at a time and searches the collection, preserving no stale rows on failure", async () => {
    const { wrapper, recovery } = await showCenter();
    recovery.list.mockImplementation(async (start, query) => ({
      ...inventoryBase,
      totalEntries: query ? 1 : 62,
      entries: Array.from({ length: query ? 1 : Math.min(30, 62 - start) }, (_, index) => ({
        ...entry,
        id: String(index + start),
        relPath: query || String(index + start) + ".md",
      })),
    }));
    await wrapper.get('[aria-label="刷新记录"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".recovery-row")).toHaveLength(30);
    const next = wrapper.findAll("nav button")[1]!;
    await next.trigger("click");
    await flushPromises();
    expect(recovery.list).toHaveBeenLastCalledWith(30, "");
    expect(wrapper.findAll(".recovery-row")).toHaveLength(30);
    expect(wrapper.get(".recovery-row").text()).toContain("30.md");
    await next.trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".recovery-row")).toHaveLength(2);
    expect(next.attributes("disabled")).toBeDefined();
    const search = wrapper.get("input");
    await search.setValue(" 早稿 ");
    await search.trigger("keydown.enter", { isComposing: true });
    expect(recovery.list).toHaveBeenLastCalledWith(60, "");
    await search.trigger("keydown.enter");
    await flushPromises();
    expect(recovery.list).toHaveBeenLastCalledWith(0, "早稿");
    expect(wrapper.get(".recovery-row").text()).toContain("早稿");
    recovery.list.mockRejectedValueOnce(new Error("未完成枚举"));
    await wrapper.get('[aria-label="刷新记录"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".recovery-row")).toHaveLength(0);
    expect(wrapper.text()).toContain("未完成枚举");
    expect(recovery.inspect).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("separates an untrusted preview from the inventory and keeps it after a failed import", async () => {
    const { wrapper, recovery } = await showCenter();
    const preview = {
      ...entry,
      source: "imported" as const,
      id: "preview/frozen",
      integrity: "checksum" as const,
    };
    recovery.pickArchive.mockResolvedValueOnce(null).mockResolvedValueOnce(preview);
    const action = (label: string) =>
      wrapper
        .findAll("button")
        .find((b) => b.text() === label)!
        .trigger("click");
    await action("选择完整归档备份");
    await flushPromises();
    expect(wrapper.text()).toContain("已取消导入");
    await action("选择完整归档备份");
    await flushPromises();
    expect(wrapper.text()).toContain("全部版本的内附 SHA-256 校验通过");
    expect(wrapper.text()).toContain("未经认证");
    expect(wrapper.get(".ui-button--primary").attributes("disabled")).toBeDefined();
    expect(wrapper.text()).not.toContain("移除本机归档");
    expect(wrapper.text()).not.toContain("备份完整归档");
    expect(recovery.keepArchive).not.toHaveBeenCalled();
    await action("写前原稿");
    await flushPromises();
    recovery.exportCopy.mockResolvedValueOnce("独立副本.md");
    await action("另存此版本");
    await flushPromises();
    expect(recovery.exportCopy).toHaveBeenCalledWith(preview.id, "before");
    recovery.keepArchive.mockRejectedValueOnce(new Error("无空间")).mockResolvedValueOnce(false);
    await action("加入本机恢复中心");
    await flushPromises();
    expect(wrapper.text()).toContain("无空间");
    expect(wrapper.get("pre").text()).toBe("旧稿");
    expect(recovery.releasePreview).not.toHaveBeenCalled();
    await action("加入本机恢复中心");
    await flushPromises();
    expect(wrapper.text()).toContain("没有重复保存");
    expect(recovery.releasePreview).toHaveBeenCalledWith(preview.id);
    expect(recovery.removeArchive).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it("exports damaged plans and rechecks without replaying or forcing an unlock", async () => {
    const { wrapper, recovery } = await showCenter();
    const plan = {
      id: "plan",
      tree: entry.tree,
      from: "原名",
      to: "新名",
      kind: "rename" as const,
      protected: ["原名/稿.md"],
      publishing: true,
      rawIds: [],
    };
    const inventory = {
      ...inventoryBase,
      totalEntries: 62,
      entries: Array.from({ length: 30 }, (_, i) => ({ ...entry, id: String(i) })),
      totalBytes: 32000,
      archiveBytes: 32000,
      unreadable: 0,
      operations: [
        plan,
        { ...plan, kind: "damaged" as const, id: "broken", rawIds: ["raw-1", "raw-2"] },
      ],
    };
    recovery.list.mockResolvedValue(inventory);
    await wrapper.get('[aria-label="刷新记录"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".recovery-row")).toHaveLength(30);
    expect(wrapper.text()).toContain("原名/稿.md");
    expect(wrapper.text()).toContain("计划损坏");
    const buttons = wrapper.findAll(".pending-operation button");
    expect(buttons.map((button) => button.text())).toEqual([
      "重新核对并继续",
      "重新核对并继续",
      "另存计划原件 1",
      "另存计划原件 2",
    ]);
    recovery.exportCopy.mockResolvedValueOnce("计划.bin");
    await buttons[3]!.trigger("click");
    await flushPromises();
    expect(recovery.exportCopy).toHaveBeenCalledExactlyOnceWith("raw-2", "raw");
    expect(wrapper.text()).toContain("计划.bin");
    recovery.checkOperation
      .mockRejectedValueOnce(new Error("原位置和目标位置同时存在"))
      .mockResolvedValueOnce("迁移完成");
    await buttons[1]!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("同时存在");
    expect(wrapper.emitted("checked")).toBeUndefined();
    recovery.list.mockResolvedValueOnce({ ...inventory, operations: [] });
    await wrapper.get(".pending-operation button").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("checked")).toHaveLength(1);
    expect(wrapper.text()).toContain("迁移完成");
    expect(recovery.checkOperation.mock.calls).toEqual([["broken"], ["plan"]]);
    wrapper.unmount();
  });
});
