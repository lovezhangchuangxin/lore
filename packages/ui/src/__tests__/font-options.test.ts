import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HostError } from "@loreapp/host";

const holder = vi.hoisted(() => ({ runtime: null as unknown }));

vi.mock("../runtime", () => ({ getWorkbenchRuntime: () => holder.runtime }));

import FontOptions from "../components/typography/FontOptions.vue";
import { CUSTOM_FONTS_STORAGE_KEY } from "../workbench/fonts/custom-fonts";
import { createCustomFontStore } from "../workbench/fonts/custom-font-store";
import { TYPOGRAPHY_STORAGE_KEY } from "../workbench/typography";
import { createTypographyStore } from "../workbench/typography-store";

const KAI = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1]);
const wrappers: VueWrapper[] = [];

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(
  options: {
    refuse?: HostError;
    refuseBytes?: boolean;
    missing?: boolean;
    gate?: Promise<void>;
  } = {},
) {
  const editor = { applyTypography: vi.fn() };
  const host = {
    pickFontFile: vi.fn(async () => "/fonts/演示楷.ttf"),
    importFontFile: vi.fn(async () => {
      if (options.refuse) throw options.refuse;
      return { id: "font-1", fileName: "演示楷.ttf", bytes: KAI.length };
    }),
    readFontFile: vi.fn(async () => {
      if (options.gate) await options.gate;
      if (options.missing) throw new HostError("not-found", "找不到已导入的字体文件。");
      return KAI;
    }),
    removeFontFile: vi.fn(async () => undefined),
  };
  const faces = {
    register: vi.fn(async () => {
      if (options.refuseBytes) throw new SyntaxError("not a valid font");
    }),
  };
  const customFonts = createCustomFontStore({ host, faces });
  const typography = createTypographyStore(editor, customFonts);
  holder.runtime = { typography, customFonts };
  return { editor, host, typography, customFonts };
}

function render() {
  const wrapper = mount(FontOptions, { attachTo: document.body });
  wrappers.push(wrapper);
  return wrapper;
}

const buttons = (wrapper: VueWrapper) => wrapper.get('[aria-label="字体"]').findAll("button");
const byText = (wrapper: VueWrapper, text: string) =>
  buttons(wrapper).find((button) => button.text().includes(text))!;
const pressed = (wrapper: VueWrapper) =>
  buttons(wrapper)
    .filter((button) => button.attributes("aria-pressed") === "true")
    .map((button) => button.text());
const status = (wrapper: VueWrapper) => wrapper.get('[role="status"]').text();

async function importFont(wrapper: VueWrapper) {
  await byText(wrapper, "添加字体").trigger("click");
  await flushPromises();
}

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  localStorage.clear();
});

describe("font options", () => {
  it("offers the presets, imports a picked font and loads it when it is chosen", async () => {
    const gate = deferred();
    const { host, editor } = setup({ gate: gate.promise });
    const wrapper = render();
    expect(pressed(wrapper)).toEqual(["文 霞鹜文楷"]);

    await byText(wrapper, "黑体").trigger("click");
    expect(pressed(wrapper)).toEqual(["文 黑体"]);

    await importFont(wrapper);
    expect(host.importFontFile).toHaveBeenCalledWith("/fonts/演示楷.ttf");
    expect(byText(wrapper, "演示楷").attributes("aria-pressed")).toBe("false");
    expect(JSON.parse(localStorage.getItem(CUSTOM_FONTS_STORAGE_KEY) ?? "")).toEqual([
      { id: "font-1", fileName: "演示楷.ttf" },
    ]);
    expect(host.readFontFile).not.toHaveBeenCalled();

    await byText(wrapper, "演示楷").trigger("click");
    expect(pressed(wrapper)).toEqual(["文演示楷"]);
    expect(status(wrapper)).toBe("正在加载字体「演示楷」…");
    gate.resolve();
    await flushPromises();
    expect(host.readFontFile).toHaveBeenCalledWith("font-1");
    expect(JSON.parse(localStorage.getItem(TYPOGRAPHY_STORAGE_KEY) ?? "").fontFamily).toEqual({
      kind: "custom",
      id: "font-1",
    });
    expect(editor.applyTypography).toHaveBeenLastCalledWith(
      expect.objectContaining({
        "--lore-editor-font": expect.stringContaining('"LoreUser-font-1", "LXGW WenKai"'),
      }),
    );
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
  });

  it("explains why a file was refused and keeps the font in use", async () => {
    setup({
      refuse: new HostError(
        "unsupported-format",
        "不是支持的字体文件，仅支持 TTF、OTF、WOFF 和 WOFF2。",
      ),
    });
    const wrapper = render();
    await byText(wrapper, "宋体").trigger("click");
    await importFont(wrapper);
    expect(status(wrapper)).toBe("不是支持的字体文件，仅支持 TTF、OTF、WOFF 和 WOFF2。");
    expect(pressed(wrapper)).toEqual(["文 宋体"]);
    expect(wrapper.find(".lore-type-custom").exists()).toBe(false);
    expect(localStorage.getItem(CUSTOM_FONTS_STORAGE_KEY)).toBeNull();
  });

  it("falls back to the default font when the bytes cannot be used", async () => {
    const { host } = setup({ refuseBytes: true });
    const wrapper = render();
    await importFont(wrapper);
    await byText(wrapper, "演示楷").trigger("click");
    await flushPromises();
    expect(status(wrapper)).toBe("字体「演示楷」无法加载，已改用默认字体。");
    expect(byText(wrapper, "演示楷").attributes("title")).toBe(
      "字体无法加载，可能已损坏或格式不受支持。",
    );
    expect(host.removeFontFile).not.toHaveBeenCalled();
  });

  it("asks before removing an imported font and returns to the default font", async () => {
    const { host } = setup();
    const wrapper = render();
    await importFont(wrapper);
    await byText(wrapper, "演示楷").trigger("click");
    await flushPromises();

    await wrapper.get(".lore-type-custom-remove").trigger("click");
    const dialog = wrapper.get('[role="dialog"]');
    expect(dialog.text()).toContain("从这台设备移除「演示楷」");
    expect(host.removeFontFile).not.toHaveBeenCalled();
    await dialog.get(".lore-ghost-button").trigger("click");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(host.removeFontFile).not.toHaveBeenCalled();
    expect(pressed(wrapper)).toEqual(["文演示楷"]);

    await wrapper.get(".lore-type-custom-remove").trigger("click");
    await wrapper.get('[role="dialog"]').get(".lore-danger-button").trigger("click");
    await flushPromises();
    expect(host.removeFontFile).toHaveBeenCalledWith("font-1");
    expect(wrapper.find(".lore-type-custom").exists()).toBe(false);
    expect(pressed(wrapper)).toEqual(["文 霞鹜文楷"]);
    expect(status(wrapper)).toBe("已移除字体「演示楷」。");
    expect(wrapper.get('[role="status"]').classes()).toContain("lore-type-font-status-info");
    expect(localStorage.getItem(CUSTOM_FONTS_STORAGE_KEY)).toBe("[]");
  });

  it("keeps the font selected when its copy cannot be removed", async () => {
    const { host } = setup();
    const wrapper = render();
    await importFont(wrapper);
    await byText(wrapper, "演示楷").trigger("click");
    await flushPromises();
    vi.mocked(host.removeFontFile).mockRejectedValueOnce(
      new HostError("io", "读写字体文件失败：权限不足"),
    );
    await wrapper.get(".lore-type-custom-remove").trigger("click");
    await wrapper.get('[role="dialog"]').get(".lore-danger-button").trigger("click");
    await flushPromises();
    expect(host.removeFontFile).toHaveBeenCalledWith("font-1");
    expect(wrapper.find(".lore-type-custom").exists()).toBe(true);
    expect(pressed(wrapper)).toEqual(["文演示楷"]);
    expect(status(wrapper)).toBe("读写字体文件失败：权限不足");
    expect(wrapper.get('[role="status"]').classes()).toContain("lore-type-warning");
  });

  it("hands the keyboard focus on when the focused tile is removed", async () => {
    setup();
    const wrapper = render();
    await importFont(wrapper);
    const remove = wrapper.get(".lore-type-custom-remove").element as HTMLElement;
    remove.focus();
    expect(document.activeElement).toBe(remove);
    await wrapper.get(".lore-type-custom-remove").trigger("click");
    await wrapper.get('[role="dialog"]').get(".lore-danger-button").trigger("click");
    await flushPromises();
    expect(wrapper.find(".lore-type-custom").exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get(".lore-type-add-font").element);
  });

  it("forgets its notices when the panel goes away", async () => {
    const { customFonts } = setup({
      refuse: new HostError("unsupported-format", "不是字体"),
    });
    const wrapper = render();
    await importFont(wrapper);
    expect(status(wrapper)).toBe("不是字体");
    wrappers.splice(wrappers.indexOf(wrapper), 1);
    wrapper.unmount();
    expect(customFonts.notice.value).toBeNull();
  });

  it("keeps a selected font whose copy is gone and explains it", async () => {
    localStorage.setItem(
      CUSTOM_FONTS_STORAGE_KEY,
      JSON.stringify([{ id: "font-1", fileName: "演示楷.ttf" }]),
    );
    localStorage.setItem(
      TYPOGRAPHY_STORAGE_KEY,
      JSON.stringify({ fontFamily: { kind: "custom", id: "font-1" } }),
    );
    const { host, typography, customFonts } = setup({ missing: true });
    void customFonts.loadSelected(typography.typography.value.fontFamily);
    const wrapper = render();
    await flushPromises();
    expect(byText(wrapper, "演示楷").attributes("aria-pressed")).toBe("true");
    expect(status(wrapper)).toBe(
      "字体「演示楷」的文件已不在本机，已改用默认字体。可以从列表移除后重新导入。",
    );
    expect(host.readFontFile).toHaveBeenCalledWith("font-1");
  });
});
