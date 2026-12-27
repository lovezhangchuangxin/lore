import type { DocumentId, DocumentStatus } from "@loreapp/mod-api";

export const CHAPTER_A = "示例书/正文/第1章 初入.md";
export const CHAPTER_B = "示例书/正文/第2章 夜雨.md";
export const CHAPTER_C = "示例书/正文/第3章 输入法测试.md";

export function statusOf(tabs: readonly DocumentStatus[], id: DocumentId): DocumentStatus {
  const status = tabs.find((tab) => tab.id === id);
  if (!status) {
    throw new Error(`tab not open: ${id}`);
  }
  return status;
}

export function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}
