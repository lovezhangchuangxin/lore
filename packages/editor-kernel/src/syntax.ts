/**
 * Chapter syntax parser for the writing view (ADR-0006).
 *
 * Everything outside the chapter subset is treated as plain text. Offsets in
 * the result are document offsets (line offset + column).
 */

export type HeadingKind = "title" | "h2" | "h3";
export type InlineKind = "strong" | "em" | "strong-em";

export interface MarkerRange {
  from: number;
  to: number;
}

export interface InlineMark {
  from: number;
  to: number;
  kind: InlineKind;
}

export interface LineDecorations {
  heading: HeadingKind | null;
  /** Syntax markers (`# `, `**`, `*`, escaped `\`) to hide when not touched. */
  markers: MarkerRange[];
  /** Ranges that should be rendered as bold / italic. */
  marks: InlineMark[];
}

const PUNCTUATION = /[\p{P}\p{S}]/u;

function isWhitespace(ch: string): boolean {
  return /\s/.test(ch);
}

function isBoundary(ch: string | undefined): boolean {
  return ch === undefined || isWhitespace(ch) || PUNCTUATION.test(ch);
}

function headingPrefix(
  text: string,
  isDocFirstLine: boolean,
): { kind: HeadingKind; length: number } | null {
  if (isDocFirstLine && text.startsWith("# ")) {
    return { kind: "title", length: 2 };
  }
  if (text.startsWith("### ")) {
    return { kind: "h3", length: 4 };
  }
  if (text.startsWith("## ")) {
    return { kind: "h2", length: 3 };
  }
  return null;
}

function findClose(text: string, from: number, runLength: number): number {
  const token = "*".repeat(runLength);
  let j = from;
  while (j <= text.length - runLength) {
    if (text[j] === "\\" && text[j + 1] === "*") {
      j += 2;
      continue;
    }
    if (
      text.startsWith(token, j) &&
      text[j - 1] !== "*" &&
      text[j + runLength] !== "*" &&
      j > from &&
      isBoundary(text[j + runLength])
    ) {
      return j;
    }
    j += 1;
  }
  return -1;
}

/**
 * Parse one line of chapter text.
 *
 * @param text line text without the trailing newline
 * @param lineFrom document offset where the line starts
 * @param isDocFirstLine true only for line 1 of the document
 */
export function parseChapterLine(
  text: string,
  lineFrom: number,
  isDocFirstLine: boolean,
): LineDecorations {
  const markers: MarkerRange[] = [];
  const marks: InlineMark[] = [];
  const heading = headingPrefix(text, isDocFirstLine);
  let i = 0;
  if (heading) {
    markers.push({ from: lineFrom, to: lineFrom + heading.length });
    i = heading.length;
  }

  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\" && text[i + 1] === "*") {
      // Escaped asterisk shows as a literal `*`; hide only the backslash.
      markers.push({ from: lineFrom + i, to: lineFrom + i + 1 });
      i += 2;
      continue;
    }
    if (ch !== "*") {
      i += 1;
      continue;
    }

    let runLength = 0;
    while (text[i + runLength] === "*") {
      runLength += 1;
    }
    if (runLength > 3 || !isBoundary(text[i - 1])) {
      i += runLength;
      continue;
    }

    const contentStart = i + runLength;
    const closeIndex = findClose(text, contentStart, runLength);
    if (closeIndex === -1) {
      i += runLength;
      continue;
    }

    const kind: InlineKind = runLength === 3 ? "strong-em" : runLength === 2 ? "strong" : "em";
    markers.push({ from: lineFrom + i, to: lineFrom + contentStart });
    markers.push({ from: lineFrom + closeIndex, to: lineFrom + closeIndex + runLength });
    marks.push({ from: lineFrom + contentStart, to: lineFrom + closeIndex, kind });
    i = closeIndex + runLength;
  }

  return { heading: heading?.kind ?? null, markers, marks };
}

export interface ChapterLineToken {
  lineFrom: number;
  heading: HeadingKind | null;
  markers: MarkerRange[];
  marks: InlineMark[];
}

/** Parse a whole document; used by tests and non-viewport consumers. */
export function parseChapterDocument(text: string): ChapterLineToken[] {
  const tokens: ChapterLineToken[] = [];
  const lines = text.split("\n");
  let offset = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    // A trailing newline creates a last empty line that the editor still renders.
    const parsed = parseChapterLine(line, offset, index === 0);
    tokens.push({ lineFrom: offset, ...parsed });
    offset += line.length + 1;
  }
  return tokens;
}
