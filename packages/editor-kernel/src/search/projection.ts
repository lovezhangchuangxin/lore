import { GFM, parser } from "@lezer/markdown";
import { decodeHTMLStrict } from "entities";
import type { EditorViewKind } from "@loreapp/mod-api";
import { labelText, referenceKey } from "../document/labels";
import { parseChapterLine, type MarkerRange } from "../syntax";

const markdown = parser.configure(GFM);
type Fold = MarkerRange & { value?: string };
export interface Heading extends MarkerRange {
  title: string;
  level: number;
  line: number;
}
export interface SearchProjection {
  readonly text: string;
  readonly headings: readonly Heading[];
  /** Gaps in source order. Adjacent visible text can straddle multiple markers. */
  readonly gaps: readonly (Fold & { start: number; end: number })[];
}

function chapterFolds(source: string, folds: Fold[], headings: Heading[]) {
  let offset = 0,
    line = 1;
  for (const text of source.split("\n")) {
    const { markers, heading } = parseChapterLine(text, offset, offset === 0);
    for (const marker of markers) folds.push(marker);
    if (heading)
      headings.push({
        from: offset,
        to: offset + text.length,
        title: "",
        level: heading === "title" ? 1 : heading === "h2" ? 2 : 3,
        line,
      });
    offset += text.length + 1;
    line++;
  }
}

function documentFolds(source: string, folds: Fold[], headings: Heading[]) {
  const tree = markdown.parse(source);
  const doc = { sliceString: (from: number, to: number) => source.slice(from, to) };
  const references = new Set<string>();
  tree.iterate({
    enter({ name, node }) {
      if (name === "LinkReference") {
        const label = node.getChild("LinkLabel");
        if (label && node.getChild("URL")) references.add(referenceKey(labelText(doc, label)));
        return false;
      }
    },
  });
  let line = 1,
    offset = 0;
  tree.iterate({
    enter({ name, from, to, node }) {
      const space = source[to] === " " || source[to] === "\t" ? 1 : 0;
      if (name.startsWith("ATXHeading") || name.startsWith("SetextHeading")) {
        for (; offset < from; offset++) if (source[offset] === "\n") line++;
        headings.push({ from, to, line, title: "", level: Number(name.at(-1)) });
      }
      switch (name) {
        case "Link":
        case "Autolink":
        case "Image": {
          const [open, close, paren] = node.getChildren("LinkMark");
          if (!open || !close) break;
          const ref = node.getChild("LinkLabel");
          const label = ref ? labelText(doc, ref) : "";
          if (
            !node.getChild("URL") &&
            !paren &&
            !references.has(referenceKey(label || labelText(doc, node, open.to, close.from)))
          )
            break;
          folds.push({ from, to: open.to }, { from: close.from, to });
          break;
        }
        case "EmphasisMark":
        case "StrikethroughMark":
        case "CodeMark":
          folds.push({ from, to });
          break;
        case "ListMark": {
          const lineStart = source.lastIndexOf("\n", from - 1) + 1;
          const start = source.slice(lineStart, from).trim() ? from : lineStart;
          const numbered =
            node.parent?.parent?.name === "OrderedList" && node.nextSibling?.name !== "Task";
          folds.push({
            from: start,
            to: to + space,
            value: numbered ? source.slice(from, to) : "",
          });
          break;
        }
        case "CodeBlock": {
          let start = source.lastIndexOf("\n", from - 1) + 1;
          while (start < to) {
            if (source.startsWith("    ", start)) folds.push({ from: start, to: start + 4 });
            const next = source.indexOf("\n", start);
            if (next < 0) break;
            start = next + 1;
          }
          break;
        }
        case "HeaderMark":
        case "QuoteMark":
        case "TaskMarker":
          folds.push({ from, to: to + space });
          break;
        case "Escape":
          folds.push({ from, to: from + 1 });
          break;
        case "Entity":
          folds.push({ from, to, value: decodeHTMLStrict(source.slice(from, to)) });
          break;
        case "HardBreak":
          folds.push({ from, to: to - 1 });
          break;
        case "HorizontalRule":
        case "LinkReference":
          folds.push({ from, to });
          return false;
        case "TableHeader":
        case "TableRow": {
          // Keep cells separate without inventing line numbers for the next paragraph.
          const divider = node.parent?.getChild("TableDelimiter");
          if (!divider) break;
          const columns = source
            .slice(divider.from, divider.to)
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|").length;
          let pos = from,
            column = 0,
            filled = false;
          for (let child = node.firstChild; child; child = child.nextSibling) {
            if (child.name === "TableDelimiter") {
              if (!filled && child.from !== from) column++;
              filled = false;
            } else if (child.name === "TableCell") {
              if (column >= columns) break;
              folds.push({ from: pos, to: child.from, value: column ? "\t" : "" });
              pos = child.to;
              column++;
              filled = true;
            }
          }
          folds.push({ from: pos, to });
          break;
        }
        case "TableDelimiter":
          if (node.parent?.name === "Table") folds.push({ from, to });
          break;
        case "HTMLBlock":
        case "HTMLTag":
          return false;
      }
    },
  });
  folds.sort((a, b) => a.from - b.from || b.to - a.to);
}

export function projectText(source: string, kind: EditorViewKind, raw = false): SearchProjection {
  if (raw) return { text: source, headings: [], gaps: [] };
  const folds: Fold[] = [],
    headings: Heading[] = [];
  if (kind === "chapter") chapterFolds(source, folds, headings);
  else documentFolds(source, folds, headings);
  const gaps = [];
  let text = "",
    last = 0;
  for (const fold of folds) {
    if (fold.from < last || fold.to <= fold.from) continue;
    text += source.slice(last, fold.from);
    const start = text.length;
    text += fold.value ?? "";
    gaps.push({ ...fold, start, end: text.length });
    last = fold.to;
  }
  text += source.slice(last);
  const result = { text, gaps, headings };
  for (const h of headings) {
    h.title = text.slice(displayPosition(result, h.from), displayPosition(result, h.to)).trim();
  }
  return result;
}

function previous(p: SearchProjection, position: number, axis: "from" | "start") {
  let low = 0,
    high = p.gaps.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (p.gaps[mid]![axis] <= position) low = mid + 1;
    else high = mid;
  }
  return p.gaps[low - 1];
}

/** Map a cutoff in the editor to the visible text, excluding a partial entity. */
export function displayPosition(p: SearchProjection, position: number): number {
  const gap = previous(p, position, "from");
  if (!gap) return position;
  return position < gap.to ? gap.start : gap.end + position - gap.to;
}

/** At a collapsed marker, starts belong to the right and ends to the left. */
export function sourceRange(p: SearchProjection, start: number, end: number): MarkerRange {
  const left = previous(p, start, "start"),
    right = previous(p, end - 1, "start");
  const from = !left ? start : start < left.end ? left.from : left.to + start - left.end;
  const to = !right ? end : end <= right.end ? right.to : right.to + end - right.end;
  return { from, to };
}
