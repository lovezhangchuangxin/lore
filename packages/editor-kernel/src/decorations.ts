import type { EditorState, Extension, Range } from "@codemirror/state";
import { StateEffect } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import {
  Decoration,
  type EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type {
  EditorDecorationContext,
  EditorDecorationProvider,
  EditorViewKind,
} from "@loreapp/mod-api";

import { hasPreedit } from "./composition/history";
import { editorPresentation, editorReadOnly } from "./presentation";
import { automaticCaret } from "./viewport";

/** A caret shows what Backspace or Delete would remove. A selection only
 * exposes syntax at its edges, keeping whole selected blocks formatted. */
export function editingSyntax(state: EditorState, from: number, to: number): boolean {
  if (state.field(automaticCaret, false)) return false;
  return state.selection.ranges.some((range) =>
    range.empty
      ? from <= range.head && range.head <= to
      : (from < range.from && range.from < to) || (from < range.to && range.to < to),
  );
}

const forceDecorationRebuild = StateEffect.define<null>();

// Keep the zero-width buffers around these replacements out of the line
// breaking algorithm. Scope this to folded syntax, never interactive widgets.
const delimiter = Decoration.mark({ class: "cm-folded-inline", inclusive: true });
const hidden = Decoration.replace({});
export function foldInlineMarker(ranges: Range<Decoration>[], from: number, to: number) {
  ranges.push(delimiter.range(from, to), hidden.range(from, to));
}

/** What the aggregate plugin needs to know about the document on screen. */
export interface DecorationSource {
  /** Providers to run, in application order. */
  readonly search?: EditorDecorationProvider;
  readonly providers: () => readonly EditorDecorationProvider[];
  readonly documentId: () => string | null;
  readonly kind: () => EditorViewKind;
}

function buildDecorations(view: EditorView, source: DecorationSource): DecorationSet {
  const raw = view.state.facet(editorPresentation) === "source";
  const context: EditorDecorationContext = {
    documentId: source.documentId() ?? "",
    kind: source.kind(),
    view,
  };
  const ranges: Range<Decoration>[] = [];
  const docLength = view.state.doc.length;
  const providers = raw ? [] : [...source.providers()];
  if (source.search) providers.push(source.search);
  for (const provider of providers) {
    // The editor service isolates Mod providers, but this plugin carries every
    // source and CodeMirror disables a plugin that throws, so guard each one.
    try {
      for (const range of provider(context)) {
        // A value from another CodeMirror copy never compares equal and would
        // make the view redo its decorations on every update.
        if (
          range.value instanceof Decoration &&
          range.from >= 0 &&
          range.from <= range.to &&
          range.to <= docLength
        ) {
          ranges.push(range);
        }
      }
    } catch (error) {
      console.error("[lore:editor] decoration provider failed", error);
    }
  }
  return Decoration.set(ranges, true);
}

/**
 * The one ViewPlugin that owns all decorations: it merges every provider into
 * a single set. While an IME composition is in progress the set is only mapped
 * through the changes and rebuilt after `compositionend`, because rebuilding
 * from parsed text mid-composition reads the composed text against stale
 * offsets and corrupts the document (IME-11, IME-12).
 */
export function createDecorationAggregator(source: DecorationSource): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private stale = false;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, source);
      }

      update(update: ViewUpdate) {
        if (hasPreedit(update.view)) {
          this.decorations = this.decorations.map(update.changes);
          this.stale = true;
          return;
        }
        const forced = update.transactions.some((tr) =>
          tr.effects.some((effect) => effect.is(forceDecorationRebuild)),
        );
        if (
          this.stale ||
          forced ||
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.startState.facet(editorPresentation) !== update.state.facet(editorPresentation) ||
          editorReadOnly(update.startState) !== editorReadOnly(update.state) ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.stale = false;
          this.decorations = buildDecorations(update.view, source);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/** Rebuild the aggregated decorations of a mounted editor. */
export function requestDecorationRebuild(view: EditorView): void {
  view.dispatch({ effects: forceDecorationRebuild.of(null) });
}
