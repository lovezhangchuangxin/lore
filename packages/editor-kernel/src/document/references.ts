import { DocInput, language, syntaxTree } from "@codemirror/language";
import type { Text } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { PartialParse, Tree, SyntaxNode } from "@lezer/common";

import { requestDecorationRebuild } from "../decorations";
import { hasPreedit } from "../composition/history";
import { editorPresentation } from "../presentation";

function referenceKey(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

// Lezer may rebalance every block group after a change at the start of
// a document. CodeMirror's immutable text chunks stay shared. Remember only
// possible definition positions and let the parser decide what they mean.
const candidates = new WeakMap<Text, readonly number[]>();
function referencePositions(doc: Text): readonly number[] {
  const cached = candidates.get(doc);
  if (cached) return cached;
  const positions: number[] = [];
  if (doc.children) {
    let offset = 0;
    for (const child of doc.children) {
      for (const pos of referencePositions(child)) positions.push(offset + pos);
      offset += child.length + 1; // chunks are separated by a line break
    }
  } else {
    const text = doc.toString();
    for (let i = text.indexOf("]:"); i >= 0; i = text.indexOf("]:", i + 2)) positions.push(i + 1);
  }
  candidates.set(doc, positions);
  return positions;
}

// Only syntactic quote prefixes disappear in a multi-line reference label.
// A literal greater-than sign in the label must still distinguish two targets.
export function labelText(doc: Text, node: SyntaxNode, from = node.from + 1, to = node.to - 1) {
  if (doc.lineAt(from).to >= to) return doc.sliceString(from, to);
  let value = "";
  for (const mark of node.getChildren("QuoteMark")) {
    if (mark.from < from || mark.to > to) continue;
    value += doc.sliceString(from, mark.from);
    from = mark.to;
  }
  return value + doc.sliceString(from, to);
}

interface ReferenceIndex {
  next: number;
  definitions: Map<string, string>;
}
const references = new WeakMap<Tree, ReferenceIndex>();
const complete = new WeakMap<Text, ReadonlyMap<string, string>>();

function scan(doc: Text, tree: Tree, index: ReferenceIndex, limit: number) {
  const positions = referencePositions(doc);
  const end = Math.min(positions.length, index.next + limit);
  while (index.next < end) {
    const pos = positions[index.next]!;
    if (pos >= tree.length) break;
    index.next++;
    const mark = tree.resolve(pos, 1);
    const node = mark.parent;
    if (mark.name !== "LinkMark" || node?.name !== "LinkReference") continue;
    const label = node.getChild("LinkLabel");
    const url = node.getChild("URL");
    if (label && url) {
      const name = referenceKey(labelText(doc, label));
      if (!index.definitions.has(name))
        index.definitions.set(name, doc.sliceString(url.from, url.to));
    }
  }
  if (index.next === positions.length) complete.set(doc, index.definitions);
}

function paragraph(tree: Tree, pos: number) {
  let node = tree.resolve(pos, 1);
  if (node.type.isTop) node = tree.resolve(pos, -1);
  while (node.parent && !node.parent.type.isTop) node = node.parent;
  return node.name === "Paragraph" ? node : null;
}

// Carry the resolved map through edits confined to ordinary paragraphs.
// Compare both syntax trees: a fence, a new definition, or any change to
// block boundaries must invalidate the map before a link can be followed.
function sameParagraphs(update: ViewUpdate) {
  const before = syntaxTree(update.startState);
  const after = syntaxTree(update.state);
  let safe = true;
  update.changes.iterChangedRanges((from, to, start, end) => {
    if (!safe) return;
    const old = paragraph(before, from);
    const next = paragraph(after, start);
    safe =
      !!old &&
      !!next &&
      to <= old.to &&
      end <= next.to &&
      update.changes.mapPos(old.from, -1) === next.from &&
      update.changes.mapPos(old.to, 1) === next.to;
  });
  return safe;
}

// The viewport parser stops well before EOF. Resolve distant definitions
// separately, in short slices, without extending its work on later keystrokes.
export const referenceParser = ViewPlugin.define((view) => {
  let frame: number | null = null;
  let job: PartialParse | null = null;
  let parsed: Tree | null = null;
  function schedule() {
    if (frame === null) frame = window.requestAnimationFrame(parse);
  }
  function cancel() {
    if (frame !== null) window.cancelAnimationFrame(frame);
    frame = job = parsed = null;
  }
  function parse() {
    frame = null;
    const { state } = view;
    const { doc } = state;
    const parser = state.facet(language)?.parser;
    if (
      !parser ||
      hasPreedit(view) ||
      state.facet(editorPresentation) === "source" ||
      complete.has(doc)
    ) {
      cancel();
      return;
    }
    const local = syntaxTree(state);
    // When all candidates are local, only finish indexing the current tree.
    if ((referencePositions(doc).at(-1) ?? -1) < local.length) parsed = local;
    const until = performance.now() + 4;
    do {
      if (!parsed) {
        job ??= parser.startParse(new DocInput(doc));
        parsed = job.advance();
        if (!parsed) continue;
      }
      const index = references.get(parsed) ?? { next: 0, definitions: new Map<string, string>() };
      references.set(parsed, index);
      scan(doc, parsed, index, 128);
      if (complete.has(doc)) {
        cancel();
        requestDecorationRebuild(view);
        return;
      }
    } while (performance.now() < until);
    schedule();
  }
  return {
    schedule,
    update(update: ViewUpdate) {
      if (!update.docChanged) return;
      cancel();
      const previous = complete.get(update.startState.doc);
      if (previous && sameParagraphs(update)) complete.set(update.state.doc, previous);
    },
    destroy: cancel,
  };
});

export function lookupReference(view: EditorView, label: string) {
  // Requesting the plugin first also brings its document-change handling
  // up to date when this lookup occurs inside the decoration plugin.
  const worker = view.plugin(referenceParser);
  const { state } = view;
  const { doc } = state;
  const key = referenceKey(label);
  const ready = complete.get(doc);
  if (ready) return ready.get(key);
  const tree = syntaxTree(state);
  let index = references.get(tree);
  if (!index) {
    index = { next: 0, definitions: new Map() };
    references.set(tree, index);
    scan(doc, tree, index, 256);
  }
  const found = index.definitions.get(key);
  if (found === undefined && !complete.has(doc)) worker?.schedule();
  return found;
}
