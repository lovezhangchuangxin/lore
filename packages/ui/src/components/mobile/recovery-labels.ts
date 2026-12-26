export const recoverySources = {
  draft: "编辑草稿",
  pending: "未完成写入",
  archive: "中断归档",
  damaged: "异常记录",
  imported: "导入归档",
};

export function recordSize(bytes: number): string {
  if (bytes < 1024) return bytes + " 字节";
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / 1024 ** 2).toFixed(1) + " MiB";
}
