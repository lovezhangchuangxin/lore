import type { Line, Range } from "@codemirror/state";
import { Decoration, type EditorView, type WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import { foldInlineMarker } from "../decorations";
import { editorPresentation, editorReadOnly } from "../presentation";

/** An inline replacement from the viewport plugin must never cross a newline.
 * Keep all positions tied to source lines, even for multi-line Markdown. */
export function createDocumentRanges(view: EditorView) {
  const { state } = view;
  const { doc } = state;
  const reading = editorReadOnly(state) || state.facet(editorPresentation) === "reading";
  const ranges: Range<Decoration>[] = [];
  const first = doc.lineAt(view.viewport.from);
  const last = doc.lineAt(view.viewport.to);

  function editing(from: number, to: number): boolean {
    // At a caret boundary, show what Backspace or Delete would remove.
    return (
      !reading &&
      state.selection.ranges.some((range) =>
        range.empty ? range.from <= to && range.to >= from : range.from < to && range.to > from,
      )
    );
  }
  function lines(from: number, to: number, visit: (line: Line) => void) {
    if (from > last.to || to < first.from) return;
    const end = doc.lineAt(Math.min(last.to, to)).number;
    for (let n = doc.lineAt(Math.max(first.from, from)).number; n <= end; n++) visit(doc.line(n));
  }
  function style(line: Line, name: string, attributes?: Record<string, string>) {
    ranges.push(Decoration.line({ class: name, attributes }).range(line.from));
  }
  function mark(
    from: number,
    to: number,
    name: string,
    attributes?: Record<string, string>,
    inclusive = false,
  ) {
    // Structural marks must enclose edge widgets too, even for a cell or
    // link whose entire content is replaced by a single image or entity.
    if (to > from)
      ranges.push(Decoration.mark({ class: name, attributes, inclusive }).range(from, to));
  }
  function replace(from: number, to: number, widget?: WidgetType) {
    if (from >= to) return;
    lines(from, to, (line) => {
      const start = Math.max(line.from, from);
      const end = Math.min(line.to, to);
      if (end > start)
        ranges.push(
          Decoration.replace({ widget: start === from ? widget : undefined }).range(start, end),
        );
    });
  }
  function marker(from: number, to: number) {
    if (editing(from, to)) mark(from, to, "cm-syntax-marker");
    else if (from < to) foldInlineMarker(ranges, from, to);
  }
  function followingSpace(pos: number): number {
    return /[ \t]/.test(state.sliceDoc(pos, pos + 1)) ? pos + 1 : pos;
  }
  function collapsed(node: SyntaxNode, className = "") {
    const { from, to } = node;
    if (editing(from, to)) {
      mark(from, to, "cm-syntax-marker");
    } else {
      lines(from, to, (line) => style(line, "cm-md-folded-line " + className));
      replace(from, to);
    }
  }
  return {
    state,
    doc,
    first,
    last,
    reading,
    ranges,
    editing,
    lines,
    style,
    mark,
    replace,
    marker,
    followingSpace,
    collapsed,
  };
}

export type DocumentRanges = ReturnType<typeof createDocumentRanges>;
