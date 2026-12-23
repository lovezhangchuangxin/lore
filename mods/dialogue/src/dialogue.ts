export interface TextRange {
  /** Offset of the opening quote. */
  readonly from: number;
  /** Offset just after the closing quote. */
  readonly to: number;
}

/** Chinese quotation marks that enclose dialogue; outer quotes win over inner ones. */
const PAIRS: ReadonlyArray<readonly [open: string, close: string]> = [
  ["“", "”"],
  ["「", "」"],
  ["『", "』"],
];

/**
 * Offsets (UTF-16, matching CodeMirror) of the quoted dialogue in one line,
 * quotes included. Only pairs closed on the same line count: a quote that
 * opens here and closes in a later paragraph is left unmarked, as is a stray
 * closing quote.
 */
export function findDialogueRanges(line: string): TextRange[] {
  const closers = new Map(PAIRS);
  const ranges: TextRange[] = [];
  let index = 0;
  while (index < line.length) {
    const close = closers.get(line[index] ?? "");
    if (close === undefined) {
      index += 1;
      continue;
    }
    const end = line.indexOf(close, index + 1);
    if (end === -1) {
      // Unmatched opener: keep looking in case another pair closes later on this line.
      index += 1;
      continue;
    }
    ranges.push({ from: index, to: end + 1 });
    index = end + 1;
  }
  return ranges;
}
