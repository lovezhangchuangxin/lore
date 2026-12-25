export interface ReadBlock {
  readonly kind: "title" | "h2" | "h3" | "p" | "empty";
  readonly text: string;
}

/**
 * Paragraph lines for the mobile reading mode. Chapter files are one line per
 * paragraph, so a blank line is an intentional empty paragraph and stays;
 * only the file's final line terminator is dropped.
 */
export function parseReadBlocks(text: string): ReadBlock[] {
  const blocks: ReadBlock[] = [];
  const lines = text.split(/\r?\n/);
  if (text.endsWith("\n")) {
    lines.pop();
  }
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line.length === 0) {
      blocks.push({ kind: "empty", text: "" });
      continue;
    }
    if (line.startsWith("### ")) blocks.push({ kind: "h3", text: line.slice(4) });
    else if (line.startsWith("## ")) blocks.push({ kind: "h2", text: line.slice(3) });
    else if (index === 0 && line.startsWith("# ")) {
      blocks.push({ kind: "title", text: line.slice(2) });
    } else blocks.push({ kind: "p", text: line });
  }
  return blocks;
}
