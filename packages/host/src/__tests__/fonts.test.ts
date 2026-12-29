import { describe, expect, it, vi } from "vitest";

import { HostError } from "../errors";
import { FONT_EXTENSIONS, bindFontFiles } from "../fonts";
import type { Call } from "../protocol";

const stored = { id: "6dc1b7f2-1c3e-4c8a-9a51-0f2d6b4e7a10", fileName: "霞鹜文楷.ttf", bytes: 944 };

function setup(reply: unknown = stored, picked: string | null = "/fonts/kai.woff2") {
  const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
  const pickFile = vi.fn(async () => picked);
  const call: Call = async <T>(command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    return reply as T;
  };
  return { fonts: bindFontFiles(call, pickFile), calls, pickFile };
}

describe("font files", () => {
  it("offers the four font formats to the native picker and returns what it picked", async () => {
    const { fonts, pickFile } = setup();
    expect(await fonts.pickFontFile()).toBe("/fonts/kai.woff2");
    expect(pickFile).toHaveBeenCalledWith("选择字体文件", {
      name: "字体",
      extensions: FONT_EXTENSIONS,
    });
  });

  it("returns null when the picker is cancelled", async () => {
    const { fonts } = setup(stored, null);
    expect(await fonts.pickFontFile()).toBeNull();
  });

  it("imports by source path and keeps the host's description", async () => {
    const { fonts, calls } = setup();
    expect(await fonts.importFontFile("/fonts/kai.woff2")).toEqual(stored);
    expect(calls).toEqual([{ command: "import_font", args: { sourcePath: "/fonts/kai.woff2" } }]);
  });

  it("refuses an import reply that does not describe a stored font", async () => {
    const { fonts } = setup({ fileName: "kai.woff2" });
    await expect(fonts.importFontFile("/fonts/kai.woff2")).rejects.toMatchObject({
      code: "protocol",
    });
  });

  it("reads the stored bytes in whichever shape the runtime delivers", async () => {
    const bytes = [0x77, 0x4f, 0x46, 0x32, 1, 2, 3];
    for (const shape of [
      Uint8Array.from(bytes).buffer,
      Uint8Array.from(bytes),
      new Uint8Array([...bytes, 255, 255]).subarray(0, bytes.length),
      bytes,
    ]) {
      const { fonts, calls } = setup(shape);
      expect(Array.from(await fonts.readFontFile(stored.id))).toEqual(bytes);
      expect(calls).toEqual([{ command: "read_font", args: { id: stored.id } }]);
    }
  });

  it("refuses an empty or malformed font body", async () => {
    await expect(setup(new ArrayBuffer(0)).fonts.readFontFile(stored.id)).rejects.toBeInstanceOf(
      HostError,
    );
    await expect(setup([1, 2, 300]).fonts.readFontFile(stored.id)).rejects.toMatchObject({
      code: "protocol",
    });
  });

  it("removes by id and resolves when the host reports it was already gone", async () => {
    const { fonts, calls } = setup(false);
    await expect(fonts.removeFontFile(stored.id)).resolves.toBeUndefined();
    expect(calls).toEqual([{ command: "remove_font", args: { id: stored.id } }]);
  });
});
