import type { SyntaxNode } from "@lezer/common";

export function referenceKey(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

// Only syntactic quote prefixes disappear in a multi-line reference label.
// A literal greater-than sign in the label must still distinguish two targets.
export function labelText(
  doc: { sliceString(from: number, to: number): string },
  node: SyntaxNode,
  from = node.from + 1,
  to = node.to - 1,
) {
  const raw = doc.sliceString(from, to);
  if (!raw.includes("\n")) return raw;
  let value = "";
  for (const mark of node.getChildren("QuoteMark")) {
    if (mark.from < from || mark.to > to) continue;
    value += doc.sliceString(from, mark.from);
    from = mark.to;
  }
  return value + doc.sliceString(from, to);
}
