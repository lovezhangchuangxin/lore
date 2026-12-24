import type { DocumentStatus } from "@loreapp/mod-api";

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

export function saveStateLabel(tab: Pick<DocumentStatus, "saveState">): string {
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
