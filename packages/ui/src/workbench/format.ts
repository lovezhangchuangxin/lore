import type { DocumentStatus } from "@loreapp/mod-api";

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function newlineLabel(newline: DocumentStatus["newline"]): string {
  switch (newline) {
    case "crlf":
      return "CRLF";
    case "cr":
      return "CR";
    default:
      return "LF";
  }
}

export function saveStateLabel(
  tab: Pick<DocumentStatus, "saveState"> & Partial<Pick<DocumentStatus, "unconfirmed">>,
): string {
  if (tab.unconfirmed) return "写入待核对";
  switch (tab.saveState) {
    case "saved":
      return "已保存";
    case "dirty":
      return "未保存";
    case "saving":
      return "保存中…";
    case "error":
      return "保存失败";
  }
}

/** Human-friendly default title for an imported file. */
export function sourceStem(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.[^.]+$/, "") || "导入内容";
}

/** Local time shown in recovery prompts. */
export function formatRecoveryTime(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    return "未知时间";
  }
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}
