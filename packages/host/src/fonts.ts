import { HostError } from "./errors";
import { responseBytes, type Call } from "./protocol";
import type { StoredFont } from "./generated/StoredFont";

/** What the picker accepts. The format is decided by the bytes, not the name. */
export const FONT_EXTENSIONS = ["ttf", "otf", "woff", "woff2"] as const;

/** One entry of the native picker's format list. */
export interface FilePickerFilter {
  name: string;
  extensions: readonly string[];
}

export interface FontFiles {
  /** Open the native font picker. Returns `null` when cancelled. */
  pickFontFile(): Promise<string | null>;
  /** Copy a picked font into the app data directory and describe the copy. */
  importFontFile(sourcePath: string): Promise<StoredFont>;
  /** The stored bytes, exactly as imported. */
  readFontFile(id: string): Promise<Uint8Array>;
  /** Remove a stored copy. Resolves even when it is already gone. */
  removeFontFile(id: string): Promise<void>;
}

export function bindFontFiles(
  call: Call,
  pickFile: (title: string, filter: FilePickerFilter) => Promise<string | null>,
): FontFiles {
  return {
    pickFontFile: () => pickFile("选择字体文件", { name: "字体", extensions: FONT_EXTENSIONS }),
    async importFontFile(sourcePath) {
      const font = await call<StoredFont>("import_font", { sourcePath });
      if (typeof font?.id !== "string" || !font.id || typeof font.fileName !== "string")
        throw new HostError("protocol", "未收到字体文件的导入结果。");
      return font;
    },
    async readFontFile(id) {
      const data = await call<ArrayBuffer | Uint8Array | number[]>("read_font", { id });
      const bytes = new Uint8Array(responseBytes(data));
      if (bytes.byteLength === 0) throw new HostError("protocol", "字体文件内容为空。");
      return bytes;
    },
    async removeFontFile(id) {
      await call("remove_font", { id });
    },
  };
}
