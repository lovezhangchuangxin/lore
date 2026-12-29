import { describe, expect, it, vi } from "vitest";

import { HostError } from "@loreapp/host";

import { CUSTOM_FONTS_STORAGE_KEY } from "../custom-fonts";
import { createCustomFontStore, type CustomFontStoreOptions } from "../custom-font-store";
import type { FontFaces } from "../font-faces";

const KAI = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3]);

function memoryStorage(initial: string | null = null) {
  let value = initial;
  return {
    getItem: (key: string) => (key === CUSTOM_FONTS_STORAGE_KEY ? value : null),
    setItem: (key: string, next: string) => {
      if (key === CUSTOM_FONTS_STORAGE_KEY) value = next;
    },
    peek: () => value,
  };
}

interface Options {
  readonly pick?: string | null | Error;
  readonly importError?: HostError;
  readonly readError?: HostError;
  /** The WebView refuses the bytes. */
  readonly refuseBytes?: boolean;
  readonly storedList?: string | null;
  /** Holds the host's read until the test releases it. */
  readonly gate?: boolean;
}

function setup(options: Options = {}) {
  let next = 0;
  const stored = new Map<string, Uint8Array>();
  if (options.storedList) {
    try {
      for (const font of JSON.parse(options.storedList) as Array<{ id: string }>)
        stored.set(font.id, KAI);
    } catch {
      // A list the app cannot recognize has no files to seed either.
    }
  }
  let release: (() => void) | null = null;
  const host: CustomFontStoreOptions["host"] = {
    pickFontFile: vi.fn(async () => {
      if (options.pick instanceof Error) throw options.pick;
      if (options.pick === null) return null;
      return options.pick ?? "/fonts/kai.woff2";
    }),
    importFontFile: vi.fn(async (sourcePath: string) => {
      if (options.importError) throw options.importError;
      const id = `font-${++next}`;
      stored.set(id, KAI);
      return { id, fileName: sourcePath.split("/").pop() ?? "kai.woff2", bytes: KAI.length };
    }),
    readFontFile: vi.fn(async (id: string) => {
      if (options.gate)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      if (options.readError) throw options.readError;
      const bytes = stored.get(id);
      if (!bytes) throw new HostError("not-found", "找不到已导入的字体文件。");
      return bytes;
    }),
    removeFontFile: vi.fn(async (id: string) => {
      stored.delete(id);
    }),
  };
  const registered: Array<{ family: string; bytes: Uint8Array }> = [];
  const faces: FontFaces = {
    register: vi.fn(async (family: string, bytes: Uint8Array) => {
      if (options.refuseBytes) throw new SyntaxError("not a valid font");
      registered.push({ family, bytes });
    }),
  };
  const storage = memoryStorage(options.storedList ?? null);
  const store = createCustomFontStore({ host, faces, storage });
  return { store, host, faces, storage, stored, registered, release: () => release?.() };
}

async function addFirst(store: ReturnType<typeof setup>["store"]) {
  const font = await store.add();
  if (!font) throw new Error("the fixture font was not imported");
  return font;
}

describe("custom font store", () => {
  it("imports what the picker returned and writes the list", async () => {
    const { store, host, storage } = setup();
    expect(store.fonts.value).toEqual([]);
    const font = await addFirst(store);
    expect(host.pickFontFile).toHaveBeenCalledTimes(1);
    expect(host.importFontFile).toHaveBeenCalledWith("/fonts/kai.woff2");
    expect(font).toMatchObject({ fileName: "kai.woff2", state: "idle" });
    expect(store.fonts.value).toEqual([font]);
    expect(JSON.parse(storage.peek() ?? "")).toEqual([{ id: font.id, fileName: "kai.woff2" }]);
    expect(store.adding.value).toBe(false);
    expect(store.issue.value).toBeNull();
  });

  it("does nothing when the picker is cancelled", async () => {
    const { store, host } = setup({ pick: null });
    expect(await store.add()).toBeNull();
    expect(host.importFontFile).not.toHaveBeenCalled();
    expect(store.fonts.value).toEqual([]);
    expect(store.notice.value).toBeNull();
  });

  it("tells the user why a file was refused and keeps the list as it was", async () => {
    const refused = new HostError(
      "unsupported-format",
      "不是支持的字体文件，仅支持 TTF、OTF、WOFF 和 WOFF2。",
    );
    const { store, storage } = setup({ importError: refused });
    expect(await store.add()).toBeNull();
    expect(store.notice.value).toBe(refused.message);
    expect(store.fonts.value).toEqual([]);
    expect(storage.peek()).toBeNull();
    expect(store.adding.value).toBe(false);

    const { store: broken, host: brokenHost } = setup({ pick: new Error("dialog unavailable") });
    expect(await broken.add()).toBeNull();
    expect(broken.notice.value).toBe("dialog unavailable");
    expect(brokenHost.importFontFile).not.toHaveBeenCalled();
  });

  it("registers the bytes under the font's own family and reports it ready once", async () => {
    const { store, host, faces, registered } = setup();
    const font = await addFirst(store);
    expect(store.family(font.id)).toBeNull();
    const ready = vi.fn();
    const stop = store.onLoaded(ready);

    expect(await store.ensureLoaded(font.id)).toBe(true);
    expect(registered).toEqual([{ family: `LoreUser-${font.id}`, bytes: KAI }]);
    expect(store.fonts.value[0]).toMatchObject({ state: "ready", problem: null });
    expect(store.family(font.id)).toBe(`"LoreUser-${font.id}"`);
    expect(ready).toHaveBeenCalledTimes(1);

    expect(await store.ensureLoaded(font.id)).toBe(true);
    expect(host.readFontFile).toHaveBeenCalledTimes(1);
    expect(faces.register).toHaveBeenCalledTimes(1);
    expect(ready).toHaveBeenCalledTimes(1);

    stop();
    expect(await store.ensureLoaded("font-unknown")).toBe(false);
    expect(store.notice.value).toBeNull();
  });

  it("shares one load between callers that ask at the same time", async () => {
    const { store, host, faces, release } = setup({ gate: true });
    const font = await addFirst(store);
    const first = store.ensureLoaded(font.id);
    const second = store.ensureLoaded(font.id);
    await Promise.resolve();
    expect(store.fonts.value[0]?.state).toBe("loading");
    release();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(host.readFontFile).toHaveBeenCalledTimes(1);
    expect(faces.register).toHaveBeenCalledTimes(1);
  });

  it("keeps the copy and falls back when the WebView refuses the bytes", async () => {
    const { store, host } = setup({ refuseBytes: true });
    const font = await addFirst(store);
    const ready = vi.fn();
    store.onLoaded(ready);
    expect(await store.ensureLoaded(font.id)).toBe(false);
    expect(store.fonts.value[0]).toMatchObject({
      state: "failed",
      problem: "字体无法加载，可能已损坏或格式不受支持。",
    });
    expect(store.notice.value).toBe("字体「kai」无法加载，已改用默认字体。");
    expect(store.family(font.id)).toBeNull();
    expect(ready).not.toHaveBeenCalled();
    expect(host.removeFontFile).not.toHaveBeenCalled();
  });

  it("explains a copy that is no longer on disk", async () => {
    const { store } = setup({
      storedList: '[{"id":"font-gone","fileName":"旧字体.ttf"}]',
      readError: new HostError("not-found", "找不到已导入的字体文件。"),
    });
    expect(await store.loadSelected({ kind: "custom", id: "font-gone" })).toBe(false);
    expect(store.notice.value).toBe(
      "字体「旧字体」的文件已不在本机，已改用默认字体。可以从列表移除后重新导入。",
    );
    expect(store.fonts.value[0]?.state).toBe("failed");
  });

  it("loads a selected custom font at startup and nothing for a preset", async () => {
    const { store, host } = setup({ storedList: '[{"id":"font-1","fileName":"kai.woff2"}]' });
    expect(await store.loadSelected("serif")).toBe(false);
    expect(host.readFontFile).not.toHaveBeenCalled();

    expect(await store.loadSelected({ kind: "custom", id: "font-1" })).toBe(true);
    expect(host.readFontFile).toHaveBeenCalledWith("font-1");
    expect(store.family("font-1")).toBe('"LoreUser-font-1"');
  });

  it("removes through the host, drops the entry and says so", async () => {
    const { store, host, storage, stored } = setup();
    const font = await addFirst(store);
    expect(await store.remove(font.id)).toBe(true);
    expect(host.removeFontFile).toHaveBeenCalledWith(font.id);
    expect(store.fonts.value).toEqual([]);
    expect(stored.has(font.id)).toBe(false);
    expect(storage.peek()).toBe("[]");
    expect(store.notice.value).toBe("已移除字体「kai」。");
    expect(store.noticeTone.value).toBe("info");
    store.clearNotice();
    expect(store.notice.value).toBeNull();
  });

  it("keeps the entry when the host could not remove the copy", async () => {
    const { store, host } = setup();
    const font = await addFirst(store);
    vi.mocked(host.removeFontFile).mockRejectedValueOnce(new HostError("io", "权限不足"));
    expect(await store.remove(font.id)).toBe(false);
    expect(store.fonts.value).toHaveLength(1);
    expect(store.notice.value).toBe("权限不足");
    expect(store.noticeTone.value).toBe("warning");
  });

  it("does not register or report a font that was removed while it was loading", async () => {
    const { store, faces, registered } = setup();
    const font = await addFirst(store);
    let letRegister!: () => void;
    vi.mocked(faces.register).mockImplementationOnce(async (family, bytes) => {
      await new Promise<void>((resolve) => {
        letRegister = resolve;
      });
      registered.push({ family, bytes });
    });
    const ready = vi.fn();
    store.onLoaded(ready);
    const loading = store.ensureLoaded(font.id);
    await Promise.resolve();
    await Promise.resolve();
    expect(store.fonts.value[0]?.state).toBe("loading");
    expect(await store.remove(font.id)).toBe(true);
    letRegister();
    expect(await loading).toBe(false);
    expect(ready).not.toHaveBeenCalled();
    expect(store.notice.value).toBe("已移除字体「kai」。");
    expect(store.fonts.value).toEqual([]);
  });

  it("stays quiet when the copy is gone before its bytes arrive", async () => {
    const { store, faces, release } = setup({ gate: true });
    const font = await addFirst(store);
    const loading = store.ensureLoaded(font.id);
    await Promise.resolve();
    expect(await store.remove(font.id)).toBe(true);
    release();
    expect(await loading).toBe(false);
    expect(faces.register).not.toHaveBeenCalled();
    expect(store.notice.value).toBe("已移除字体「kai」。");
    expect(store.fonts.value).toEqual([]);
  });

  it("says so when the selected font is not in the list", async () => {
    const { store, host } = setup();
    expect(await store.loadSelected({ kind: "custom", id: "font-unknown" })).toBe(false);
    expect(store.notice.value).toBe("选中的自定义字体已不在列表中，已改用默认字体。可以重新导入。");
    expect(store.noticeTone.value).toBe("warning");
    expect(host.readFontFile).not.toHaveBeenCalled();
    expect(store.fonts.value).toEqual([]);
  });

  it("works for the session when the stored list is unrecognized", async () => {
    const raw = "[{broken";
    const { store, storage } = setup({ storedList: raw });
    expect(store.issue.value).toBe("invalid");
    const font = await addFirst(store);
    expect(font).not.toBeNull();
    expect(store.fonts.value).toHaveLength(1);
    expect(store.issue.value).toBe("invalid");
    expect(storage.peek()).toBe(raw);
  });
});
