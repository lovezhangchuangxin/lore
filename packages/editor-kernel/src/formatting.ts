import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type Transaction } from "@codemirror/state";
import type { EditorViewKind } from "@loreapp/mod-api";

import { editorReadOnly } from "./presentation";
import { parseChapterLine } from "./syntax";

export type Emphasis = "bold" | "italic";

// One asterisk for italics, two for bold, three for both. Only edit recognized
// delimiters, so a literal * in arithmetic, escaped text or code remains text.
function recognized(
  state: EditorState,
  kind: EditorViewKind,
  from: number,
  to: number,
  width: number,
): boolean {
  if (kind === "chapter") {
    const line = state.doc.lineAt(from);
    return parseChapterLine(line.text, line.from, line.number === 1).marks.some(
      (mark) =>
        mark.from === from + width &&
        mark.to === to - width &&
        (mark.kind === "em" ? 1 : mark.kind === "strong" ? 2 : 3) === width,
    );
  }
  const tree = ensureSyntaxTree(state, to, 12);
  if (!tree) return false;
  // ***text*** is parsed as Emphasis wrapping StrongEmphasis. Check each
  // matching pair, not just the raw characters on either side of the text.
  for (let offset = 0; offset < width;) {
    let node = tree.resolveInner(from + offset, 1).parent;
    while (node && node.name !== "Emphasis" && node.name !== "StrongEmphasis") node = node.parent;
    if (!node || node.from !== from + offset || node.to !== to - offset) return false;
    offset += node.name === "Emphasis" ? 1 : 2;
    if (offset > width) return false;
  }
  return true;
}

// Wrapping e.g. an entire heading can still produce valid emphasis while
// turning the heading into plain text. Check the original syntax as well.
const protectedNodes = new Set([
  "HeaderMark",
  "ListMark",
  "QuoteMark",
  "TaskMarker",
  "TableDelimiter",
  "HorizontalRule",
  "LinkMark",
  "LinkReference",
  "LinkLabel",
  "LinkTitle",
  "URL",
  "Image",
  "Autolink",
  "CodeBlock",
  "FencedCode",
  "InlineCode",
  "HTMLBlock",
  "HTMLTag",
  "Escape",
  "Entity",
  "EmphasisMark",
  "StrikethroughMark",
]);

function canFormat(state: EditorState, kind: EditorViewKind, from: number, to: number): boolean {
  if (kind === "chapter") {
    const line = state.doc.lineAt(from);
    return !parseChapterLine(line.text, line.from, line.number === 1).markers.some(
      (marker) => marker.from < to && marker.to > from,
    );
  }
  const tree = ensureSyntaxTree(state, to, 12);
  if (!tree) return false;
  let allowed = true;
  tree.iterate({
    from,
    to,
    enter(ref) {
      if (!allowed || ref.to <= from || ref.from >= to) return false;
      if (protectedNodes.has(ref.name)) allowed = false;
      if (ref.name === "Link" && !ref.node.getChild("URL")) {
        // A shortcut or collapsed reference uses its own text as the key.
        const label = ref.node.getChild("LinkLabel");
        if (!label || label.to - label.from <= 2) allowed = false;
      }
    },
  });
  return allowed;
}

/** Toggle a single selected span. Preserve the direction of the selection,
 * surrounding whitespace and the original Markdown delimiter where possible. */
export function emphasisTransaction(
  state: EditorState,
  kind: EditorViewKind,
  format: Emphasis,
): Transaction | null {
  const range = state.selection.main;
  if (editorReadOnly(state) || range.empty || state.selection.ranges.length !== 1) return null;
  const line = state.doc.lineAt(range.from);
  if (range.to > line.to) return null;
  const text = state.sliceDoc(range.from, range.to);
  const content = text.trim();
  if (!content) return null;
  const start = range.from + text.indexOf(content);
  const end = start + content.length;
  let from = start,
    to = end,
    width = 0,
    symbol = "*";
  // Accept selecting either the visible text or the whole marked span.
  outer: for (const n of [3, 2, 1]) {
    for (const padding of [n, 0]) {
      const left = start - padding;
      const right = end + padding;
      if (left < line.from || right > line.to || right - left <= 2 * n) continue;
      const token = state.sliceDoc(left, left + n);
      if (token !== "*".repeat(n) && !(kind === "document" && token === "_".repeat(n))) continue;
      if (state.sliceDoc(right - n, right) !== token || !recognized(state, kind, left, right, n))
        continue;
      from = left;
      to = right;
      width = n;
      symbol = token[0]!;
      break outer;
    }
  }
  if (!canFormat(state, kind, from + width, to - width)) return null;
  const next = width ^ (format === "bold" ? 2 : 1);
  const insert = symbol.repeat(next);
  const anchor = from + next;
  const head = to - 2 * width + next;
  const transaction = state.update({
    changes: [
      { from, to: from + width, insert },
      { from: to - width, to, insert },
    ],
    selection:
      range.anchor < range.head
        ? EditorSelection.single(anchor, head)
        : EditorSelection.single(head, anchor),
    scrollIntoView: true,
    userEvent: "input.format",
  });
  // The chapter grammar requires punctuation or whitespace at both edges.
  // Never invent spaces or leave unrenderable markers in the author's text.
  if (next && !recognized(transaction.state, kind, from, head + next, next)) return null;
  // Removing emphasis must not expose a heading, fence or list marker.
  if (!next && !canFormat(transaction.state, kind, anchor, head)) return null;
  return transaction;
}
