import type { EditorViewKind } from "@loreapp/mod-api";
import { projectText, sourceRange, type SearchProjection } from "./projection";

/** ASCII folding leaves UTF-16 indices unchanged, including next to İ and emoji. */
export function searchCase(text: string) {
  return text.replace(/[A-Z]+/g, (part) => part.toLowerCase());
}

export function occurrences(text: string, query: string, matchCase: boolean): number[] {
  if (!query) return [];
  const haystack = matchCase ? text : searchCase(text);
  const needle = matchCase ? query : searchCase(query);
  const result: number[] = [];
  for (
    let at = haystack.indexOf(needle);
    at >= 0;
    at = haystack.indexOf(needle, at + needle.length)
  )
    result.push(at);
  return result;
}

export interface Matches {
  readonly source: string;
  readonly projection: SearchProjection;
  readonly positions: readonly number[];
  readonly length: number;
  readonly raw: boolean;
  readonly kind: EditorViewKind;
}
export function matches(
  source: string,
  kind: EditorViewKind,
  query: string,
  matchCase: boolean,
  raw: boolean,
): Matches {
  const projection = projectText(source, kind, raw);
  return {
    source,
    projection,
    positions: occurrences(projection.text, query, matchCase),
    length: query.length,
    raw,
    kind,
  };
}
export function rangeAt(set: Matches, index: number) {
  const offset = set.positions[index]!;
  return sourceRange(set.projection, offset, offset + set.length);
}
export function atOrAfter(positions: readonly number[], position: number) {
  let lo = 0,
    hi = positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (positions[mid]! < position) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

interface Edit {
  from: number;
  to: number;
  insert: string;
}
function changed(text: string, changes: readonly Edit[]): string {
  let result = "",
    last = 0;
  for (const edit of changes) {
    result += text.slice(last, edit.from) + edit.insert;
    last = edit.to;
  }
  return result + text.slice(last);
}

/** Compare every folded delimiter (including link destinations) and the visible result.
 * Matching projected text alone would allow a replacement to swallow an existing marker. */
function keepsFormatting(set: Matches, changes: Edit[], visible: Edit[]) {
  const updated = changed(set.source, changes);
  const after = projectText(updated, set.kind);
  if (
    after.text !== changed(set.projection.text, visible) ||
    after.gaps.length !== set.projection.gaps.length
  )
    return false;
  let delta = 0,
    i = 0;
  return set.projection.gaps.every((gap, j) => {
    while (i < changes.length && changes[i]!.to <= gap.from) {
      const edit = changes[i++]!;
      delta += edit.insert.length - (edit.to - edit.from);
    }
    const other = after.gaps[j]!;
    return (
      gap.from + delta === other.from &&
      gap.to + delta === other.to &&
      set.source.slice(gap.from, gap.to) === updated.slice(other.from, other.to)
    );
  });
}

export function replacements(set: Matches, insert: string, at: number | "all") {
  const targets = at === "all" ? set.positions : set.positions.slice(at, at + 1);
  const changes: Edit[] = [],
    visible: Edit[] = [];
  for (const start of targets) {
    const end = start + set.length;
    const { from, to } = sourceRange(set.projection, start, end);
    if (
      !set.raw &&
      (to - from !== set.length ||
        set.source.slice(from, to) !== set.projection.text.slice(start, end))
    )
      continue;
    changes.push({ from, to, insert });
    visible.push({ from: start, to: end, insert });
  }
  if (!set.raw && changes.length && !keepsFormatting(set, changes, visible)) {
    // When e.g. deleting the entire contents of **a**, retry independently
    // of the unsafe token. Bound the number of parses even for a dense file.
    const safe: Edit[] = [],
      projected: Edit[] = [];
    let budget = Math.min(24, Math.max(2, Math.floor(500_000 / set.source.length)));
    function check(lo: number, hi: number) {
      if (lo >= hi || budget-- <= 0) return;
      const range = changes.slice(lo, hi),
        display = visible.slice(lo, hi);
      if (keepsFormatting(set, range, display)) {
        for (let i = 0; i < range.length; i++) {
          safe.push(range[i]!);
          projected.push(display[i]!);
        }
      } else if (hi - lo > 1) {
        const mid = (lo + hi) >>> 1;
        check(lo, mid);
        check(mid, hi);
      }
    }
    const mid = changes.length >>> 1;
    if (mid) {
      check(0, mid);
      check(mid, changes.length);
    }
    // Two separately valid edits can create a new pair of delimiters together.
    if (safe.length && keepsFormatting(set, safe, projected))
      return { changes: safe, skipped: targets.length - safe.length };
    changes.length = 0;
  }
  return { changes, skipped: targets.length - changes.length };
}
