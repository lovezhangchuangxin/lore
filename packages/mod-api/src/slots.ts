import { z } from "zod";

import type { SlotComponent, SlotKindOf, SlotName } from "@loreapp/ui-slots";

import { LocalizedTextSchema, type LocalizedText } from "./schemas";

/** Metadata attached to `app.panels` entries so shells can render a tab list. */
export const PanelMetaSchema = z.object({
  title: LocalizedTextSchema,
  icon: z.string().min(1).optional(),
});
export type PanelMeta = z.infer<typeof PanelMetaSchema>;

export type ShellLayoutKind = "desktop" | "mobile";
export type SlotSaveState = "saved" | "dirty" | "saving" | "error";

/**
 * Public slots shared by the PC and mobile shells. Shells decide where an
 * entry is rendered; Mods only register against these semantic names.
 * See docs/architecture/frontend.md §4.
 */
declare module "@loreapp/ui-slots" {
  interface SlotMap {
    "app.root.wrapper": {
      kind: "hoc";
      props: Record<string, never>;
      value: SlotComponent;
    };
    "shell.topbar.actions": {
      kind: "list";
      props: { shell: ShellLayoutKind };
      value: SlotComponent;
    };
    "library.page.sections": {
      kind: "list";
      props: { vaultPath: string | null };
      value: SlotComponent;
    };
    "book.page.sections": {
      kind: "list";
      props: { bookRelPath: string; bookName: string };
      value: SlotComponent;
    };
    "app.panels": {
      kind: "keyed";
      props: {
        shell: ShellLayoutKind;
        activeTabId: string | null;
        wordCount: number;
        saveState: SlotSaveState | null;
      };
      value: SlotComponent;
      meta: PanelMeta;
    };
    "statusbar.items": {
      kind: "keyed";
      props: {
        shell: ShellLayoutKind;
        tabId: string | null;
        wordCount: number;
        saveState: SlotSaveState | null;
      };
      value: SlotComponent;
      meta: PanelMeta;
    };
    "editor.toolbar.actions": {
      kind: "list";
      props: { tabId: string };
      value: SlotComponent;
    };
    "editor.overlay": { kind: "list"; props: { tabId: string }; value: SlotComponent };
    "editor.gutter": { kind: "list"; props: { tabId: string }; value: SlotComponent };
    "editor.context-menu": {
      kind: "keyed";
      props: { tabId: string };
      value: SlotComponent;
      meta: PanelMeta;
    };
    "settings.section": {
      kind: "list";
      props: Record<string, never>;
      value: SlotComponent;
    };
    "reading.page.overlay": { kind: "list"; props: { tabId: string }; value: SlotComponent };
    "reading.toolbar": { kind: "list"; props: { tabId: string }; value: SlotComponent };
  }
}

type PublicSlot = {
  [K in SlotName]: { readonly name: K; readonly kind: SlotKindOf<K> };
}[SlotName];

export const PUBLIC_SLOTS = [
  { name: "app.root.wrapper", kind: "hoc" },
  { name: "shell.topbar.actions", kind: "list" },
  { name: "library.page.sections", kind: "list" },
  { name: "book.page.sections", kind: "list" },
  { name: "app.panels", kind: "keyed" },
  { name: "statusbar.items", kind: "keyed" },
  { name: "editor.toolbar.actions", kind: "list" },
  { name: "editor.overlay", kind: "list" },
  { name: "editor.gutter", kind: "list" },
  { name: "editor.context-menu", kind: "keyed" },
  { name: "settings.section", kind: "list" },
  { name: "reading.page.overlay", kind: "list" },
  { name: "reading.toolbar", kind: "list" },
] as const satisfies readonly PublicSlot[];

/** Pick the best matching locale string from a localized text map. */
export function localizeText(
  text: LocalizedText,
  locale: string = typeof navigator === "undefined" ? "zh-CN" : navigator.language,
): string {
  const exact = text[locale];
  if (exact) {
    return exact;
  }
  const base = locale.split("-")[0]?.toLowerCase();
  for (const [key, value] of Object.entries(text)) {
    if (base && key.toLowerCase().split("-")[0] === base) {
      return value;
    }
  }
  return text["zh-CN"] ?? text.en ?? Object.values(text)[0] ?? "";
}
