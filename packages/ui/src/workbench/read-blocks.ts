export interface ReadBlock {
  readonly kind: "title" | "h2" | "h3" | "p";
  readonly text: string;
}

/** Lightweight block model for the mobile reading mode. */
export function parseReadBlocks(text: string): ReadBlock[] {
  const blocks: ReadBlock[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length === 0) continue;
    if (line.startsWith("### ")) blocks.push({ kind: "h3", text: line.slice(4) });
    else if (line.startsWith("## ")) blocks.push({ kind: "h2", text: line.slice(3) });
    else if (line.startsWith("# ")) blocks.push({ kind: "title", text: line.slice(2) });
    else blocks.push({ kind: "p", text: line });
  }
  return blocks;
}
