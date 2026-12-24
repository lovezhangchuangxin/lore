import { PanelMetaSchema, localizeText, type SlotEntry } from "@loreapp/mod-api";

import { ICONS, type IconName } from "../icons";

export interface PanelView {
  readonly id: string;
  readonly title: string;
  /** Known shell icon; null when the Mod gave no icon or an unknown glyph. */
  readonly iconName: IconName | null;
  /** Raw fallback glyph from `PanelMeta.icon` (null when omitted or used as iconName). */
  readonly glyph: string | null;
}

/** Normalize optional panel metadata once for desktop and mobile docks. */
export function panelView(entry: SlotEntry): PanelView {
  const parsed = PanelMetaSchema.safeParse(entry.meta);
  const meta = parsed.success ? parsed.data : null;
  const icon = meta?.icon ?? null;
  const iconName = icon !== null && icon in ICONS ? (icon as IconName) : null;
  return {
    id: entry.id,
    title: meta ? localizeText(meta.title, "zh-CN") : entry.id,
    iconName,
    glyph: icon !== null && iconName === null ? icon : null,
  };
}
