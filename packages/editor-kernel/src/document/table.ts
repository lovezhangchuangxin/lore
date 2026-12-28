import { invertedEffects, isolateHistory } from "@codemirror/commands";
import { EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, WidgetType, type EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import { hasPreedit } from "../composition/history";
import { editorPresentation, editorReadOnly } from "../presentation";
import type { DocumentRanges } from "./ranges";
import { TextWidget } from "./widgets";

// GFM pads short rows visually: 甲 in a three-column table has no physical
// insertion point for column 3. Show the missing pipes as a hint. Add them
// with the first input so clicking alone never dirties the file or history.
const targetCell = StateEffect.define<string>();
const fillCell = StateEffect.define<string>();
const pendingCell = StateField.define<{ pipes: string; from: number; to: number } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(fillCell)) return null;
      else if (effect.is(targetCell)) {
        const from = tr.newSelection.main.head;
        return effect.value &&
          tr.state.facet(editorPresentation) === "formatted" &&
          !editorReadOnly(tr.state)
          ? { pipes: effect.value, from, to: from }
          : null;
      }
    if (!value) return null;
    // A reading round trip keeps the caret unless the reader navigates.
    // In source mode the insertion point is the literal Markdown offset.
    if (tr.reconfigured && tr.state.facet(editorPresentation) === "source") return null;
    if (tr.isUserEvent("input.type.compose")) {
      return { ...value, to: tr.changes.mapPos(value.to, 1) };
    }
    return tr.selection || tr.docChanged ? null : value;
  },
});

/** Changing offsets during composition corrupts both native preedit and
 * EditContext. Join the pipes to the committed input before reporting text. */
export function finishTableComposition(state: EditorState) {
  const cell = state.field(pendingCell, false);
  if (!cell || cell.from >= cell.to || editorReadOnly(state)) return null;
  return state.update({
    changes: { from: cell.from, insert: cell.pipes },
    effects: fillCell.of(cell.pipes),
    userEvent: "input.type.compose",
  });
}

export const tableEditing: Extension = [
  pendingCell,
  // Undoing the first input must also bring back its virtual column, so
  // typing again doesn't append to the previous physical cell instead.
  invertedEffects.of((tr) => {
    if (tr.docChanged) {
      for (const effect of tr.effects) {
        if (effect.is(fillCell)) return [targetCell.of(effect.value)];
        if (effect.is(targetCell)) return [fillCell.of(effect.value)];
      }
    }
    return [];
  }),
  EditorState.transactionFilter.of((tr) => {
    const cell = tr.startState.field(pendingCell);
    if (!cell || !tr.docChanged || editorReadOnly(tr.startState)) return tr;
    const { from, pipes } = cell;
    if (tr.isUserEvent("delete")) return { selection: { anchor: from } };
    if (!tr.isUserEvent("input") || tr.isUserEvent("input.type.compose")) return tr;
    let insert = false;
    tr.changes.iterChanges((start, end, _a, _b, text) => {
      insert = start === from && end === from && text.length > 0 && text.sliceString(0, 1) !== "\n";
    });
    return insert
      ? [
          tr,
          {
            sequential: true,
            changes: { from, insert: pipes },
            effects: fillCell.of(pipes),
            annotations: isolateHistory.of("full"),
          },
        ]
      : tr;
  }),
];

/** A visual blank has no text node for the browser to place a caret in.
 * Its zero-width decoration sits between the actual Markdown delimiters. */
class EmptyCellWidget extends WidgetType {
  readonly pipes: string;
  constructor(pipes: string) {
    super();
    this.pipes = pipes;
  }
  override eq(other: EmptyCellWidget): boolean {
    return this.pipes === other.pipes;
  }

  toDOM(view: EditorView): HTMLElement {
    const cell = document.createElement("span");
    cell.className = "cm-md-table-cell";
    cell.addEventListener("mousedown", (event) => event.preventDefault());
    cell.addEventListener("click", () => {
      if (editorReadOnly(view.state) || hasPreedit(view) || !cell.isConnected) return;
      const anchor = view.posAtDOM(cell);
      view.dispatch({
        selection: { anchor },
        effects: targetCell.of(this.pipes),
        userEvent: "select.pointer",
      });
      view.focus();
    });
    return cell;
  }
}

export function decorateTableRow(
  node: SyntaxNode,
  { state, doc, ranges, editing, style, mark, replace }: DocumentRanges,
) {
  const divider = node.parent?.getChild("TableDelimiter");
  if (!divider) return;
  const align = state
    .sliceDoc(divider.from, divider.to)
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((part) => {
      const spec = part.trim();
      return spec.endsWith(":") ? (spec.startsWith(":") ? "center" : "right") : "left";
    });
  const line = doc.lineAt(node.from);
  if (editing(node.from, node.to)) {
    style(line, "cm-md-table-source");
    const cell = state.field(pendingCell);
    if (cell && cell.from >= node.from && cell.from <= node.to) {
      ranges.push(
        Decoration.widget({
          widget: new TextWidget(cell.pipes, "cm-syntax-marker"),
          side: -1,
        }).range(cell.from),
      );
    }
    return false;
  }
  style(line, node.name === "TableHeader" ? "cm-md-table cm-md-table-header" : "cm-md-table", {
    style: "--lore-md-columns:" + align.length,
  });
  // A missing TableCell between two delimiters still occupies a column.
  let column = 0;
  let pos = node.from;
  const empty = (anchor: number, pipes = "") => {
    replace(pos, anchor);
    pos = anchor;
    ranges.push(Decoration.widget({ widget: new EmptyCellWidget(pipes), side: 1 }).range(anchor));
    column++;
  };
  let delimiterEnd = node.from;
  let hasCell = false;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableDelimiter") {
      if (!hasCell && child.from !== node.from && column < align.length) {
        empty(delimiterEnd + Math.floor((child.from - delimiterEnd) / 2));
      }
      delimiterEnd = child.to;
      hasCell = false;
      continue;
    }
    if (child.name !== "TableCell") continue;
    if (column >= align.length) break;
    replace(pos, child.from);
    mark(child.from, child.to, "cm-md-table-cell cm-md-cell-" + align[column], undefined, true);
    pos = child.to;
    column++;
    hasCell = true;
  }
  // A trailing unpaired backslash would escape the first added pipe.
  const trailingSlashes = /\\+$/.exec(line.text)?.[0].length ?? 0;
  let pipes = hasCell ? (trailingSlashes % 2 ? " |" : "|") : "";
  while (column < align.length) {
    empty(node.to, pipes);
    pipes += "|";
  }
  replace(pos, node.to);
}
