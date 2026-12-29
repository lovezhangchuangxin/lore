import { computed, shallowRef, type ComputedRef } from "vue";
import { toHostError, type FontFiles } from "@loreapp/host";

import { isCustomFont, type FontSelection } from "../typography";
import {
  customFontFamily,
  customFontFamilyName,
  customFontLabel,
  readCustomFonts,
  writeCustomFonts,
  type CustomFont,
  type CustomFontsIssue,
} from "./custom-fonts";
import type { FontFaces } from "./font-faces";

export interface CustomFontEntry extends CustomFont {
  /** `loading` while the bytes are fetched and parsed, `failed` when they could not be used. */
  readonly state: "idle" | "loading" | "ready" | "failed";
  /** Why the font could not be loaded, in the user's words. */
  readonly problem: string | null;
}

/** Whether a notice is something that went wrong or merely happened. */
export type NoticeTone = "warning" | "info";

export interface CustomFontStore {
  readonly fonts: ComputedRef<readonly CustomFontEntry[]>;
  readonly issue: ComputedRef<CustomFontsIssue | null>;
  /** A file is being picked or imported right now. */
  readonly adding: ComputedRef<boolean>;
  /** The last add, load or removal the user should know about. */
  readonly notice: ComputedRef<string | null>;
  readonly noticeTone: ComputedRef<NoticeTone>;
  /** Pick a file with the native dialog and import it. Resolves to the new
   * font, or `null` when the picker was cancelled or the file was refused. */
  add(): Promise<CustomFontEntry | null>;
  /** Register a font with the WebView unless it is ready already. */
  ensureLoaded(id: string): Promise<boolean>;
  /** Remove the copy and the entry. Resolves to whether the font left the list. */
  remove(id: string): Promise<boolean>;
  /** Load the selected font at startup; a preset needs nothing. */
  loadSelected(selection: FontSelection): Promise<boolean>;
  /** The CSS family of a registered font, or `null` while it is unavailable. */
  family(id: string): string | null;
  /** Observe fonts that just became ready. */
  onLoaded(handler: () => void): () => void;
  clearNotice(): void;
}

export interface CustomFontStoreOptions {
  readonly host: Pick<
    FontFiles,
    "pickFontFile" | "importFontFile" | "readFontFile" | "removeFontFile"
  >;
  readonly faces: FontFaces;
  readonly storage?: Pick<Storage, "getItem" | "setItem">;
}

/** A font that is selected but not ready keeps its selection: the text shows in the fallback. */
export function createCustomFontStore(options: CustomFontStoreOptions): CustomFontStore {
  const stored = readCustomFonts(options.storage);
  const fonts = shallowRef<readonly CustomFontEntry[]>(
    typeof stored === "string"
      ? []
      : stored.map((font) => ({ ...font, state: "idle" as const, problem: null })),
  );
  const issue = shallowRef<CustomFontsIssue | null>(typeof stored === "string" ? stored : null);
  const adding = shallowRef(false);
  const notice = shallowRef<{ readonly text: string; readonly tone: NoticeTone } | null>(null);
  const loading = new Map<string, Promise<boolean>>();
  const loadedHandlers = new Set<() => void>();

  function find(id: string): CustomFontEntry | undefined {
    return fonts.value.find((font) => font.id === id);
  }

  function patch(id: string, changes: Partial<Pick<CustomFontEntry, "state" | "problem">>): void {
    if (!find(id)) return;
    fonts.value = fonts.value.map((font) => (font.id === id ? { ...font, ...changes } : font));
  }

  function say(text: string, tone: NoticeTone): void {
    notice.value = { text, tone };
  }

  function persist(): void {
    issue.value = writeCustomFonts(
      fonts.value.map(({ id, fileName }) => ({ id, fileName })),
      options.storage,
    );
  }

  async function add(): Promise<CustomFontEntry | null> {
    adding.value = true;
    notice.value = null;
    try {
      const source = await options.host.pickFontFile();
      if (source === null) return null;
      const storedFont = await options.host.importFontFile(source);
      const entry: CustomFontEntry = {
        id: storedFont.id,
        fileName: storedFont.fileName,
        state: "idle",
        problem: null,
      };
      fonts.value = [...fonts.value, entry];
      persist();
      return entry;
    } catch (error) {
      say(toHostError(error).message, "warning");
      return null;
    } finally {
      adding.value = false;
    }
  }

  async function ensureLoaded(id: string): Promise<boolean> {
    const entry = find(id);
    if (!entry) return false;
    if (entry.state === "ready") return true;
    const inFlight = loading.get(id);
    if (inFlight) return inFlight;
    patch(id, { state: "loading", problem: null });
    const name = customFontLabel(entry);
    const task = (async () => {
      try {
        const bytes = await options.host.readFontFile(id);
        // The user may remove the font while its bytes are coming in; a font
        // that is gone is neither registered nor reported.
        if (!find(id)) return false;
        await options.faces.register(customFontFamilyName(id), bytes);
        if (!find(id)) return false;
        patch(id, { state: "ready", problem: null });
      } catch (error) {
        if (!find(id)) return false;
        // Rust reports a missing copy as `not-found`; anything else is the
        // WebView refusing the bytes. The stored copy is kept either way:
        // only the user removes it.
        const missing = toHostError(error).code === "not-found";
        patch(id, {
          state: "failed",
          problem: missing
            ? "字体文件已不在本机，可以从列表移除后重新导入。"
            : "字体无法加载，可能已损坏或格式不受支持。",
        });
        say(
          missing
            ? `字体「${name}」的文件已不在本机，已改用默认字体。可以从列表移除后重新导入。`
            : `字体「${name}」无法加载，已改用默认字体。`,
          "warning",
        );
        return false;
      }
      for (const handler of loadedHandlers) handler();
      return true;
    })().finally(() => loading.delete(id));
    loading.set(id, task);
    return task;
  }

  async function remove(id: string): Promise<boolean> {
    const entry = find(id);
    if (!entry) return false;
    try {
      await options.host.removeFontFile(id);
    } catch (error) {
      say(toHostError(error).message, "warning");
      return false;
    }
    fonts.value = fonts.value.filter((font) => font.id !== id);
    persist();
    say(`已移除字体「${customFontLabel(entry)}」。`, "info");
    return true;
  }

  return {
    fonts: computed(() => fonts.value),
    issue: computed(() => issue.value),
    adding: computed(() => adding.value),
    notice: computed(() => notice.value?.text ?? null),
    noticeTone: computed(() => notice.value?.tone ?? "warning"),
    add,
    ensureLoaded,
    remove,
    loadSelected(selection) {
      if (!isCustomFont(selection)) return Promise.resolve(false);
      if (!find(selection.id)) {
        say("选中的自定义字体已不在列表中，已改用默认字体。可以重新导入。", "warning");
        return Promise.resolve(false);
      }
      return ensureLoaded(selection.id);
    },
    family(id) {
      const entry = find(id);
      return entry?.state === "ready" ? customFontFamily(id) : null;
    },
    onLoaded(handler) {
      loadedHandlers.add(handler);
      return () => {
        loadedHandlers.delete(handler);
      };
    },
    clearNotice() {
      notice.value = null;
    },
  };
}
