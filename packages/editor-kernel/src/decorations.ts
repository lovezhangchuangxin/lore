import type { Extension, Range } from "@codemirror/state";
import { StateEffect } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type {
  EditorDecorationContext,
  EditorDecorationProvider,
  EditorViewKind,
} from "@loreapp/mod-api";

const forceDecorationRebuild = StateEffect.define<null>();

/** What the aggregate plugin needs to know about the document on screen. */
export interface DecorationSource {
  /** Providers to run, in application order. */
  readonly providers: () => readonly EditorDecorationProvider[];
  readonly documentId: () => string | null;
  readonly kind: () => EditorViewKind;
}

function buildDecorations(view: EditorView, source: DecorationSource): DecorationSet {
  const context: EditorDecorationContext = {
    documentId: source.documentId() ?? "",
    kind: source.kind(),
    view,
  };
  const ranges: Range<Decoration>[] = [];
  const docLength = view.state.doc.length;
  for (const provider of source.providers()) {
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

// Composition can end without a following document change (for example when
// an IME commits its preedit text as-is). Nudge the plugin once composition is
// finished so any deferred decoration rebuild happens.
const compositionEndRebuild = EditorView.domEventHandlers({
  compositionend(_event, view) {
    window.setTimeout(() => {
      if (view.dom.isConnected) {
        requestDecorationRebuild(view);
      }
    }, 0);
    return false;
  },
});

/**
 * The one ViewPlugin that owns all decorations: it merges every provider into
 * a single set. While an IME composition is in progress the set is only mapped
 * through the changes and rebuilt after `compositionend`, because rebuilding
 * from parsed text mid-composition reads the composed text against stale
 * offsets and corrupts the document (IME-11, IME-12).
 */
export function createDecorationAggregator(source: DecorationSource): Extension {
  const aggregate = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private stale = false;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, source);
      }

      update(update: ViewUpdate) {
        if (update.view.composing) {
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
          update.viewportChanged
        ) {
          this.stale = false;
          this.decorations = buildDecorations(update.view, source);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
  return [aggregate, compositionEndRebuild];
}

/** Rebuild the aggregated decorations of a mounted editor. */
export function requestDecorationRebuild(view: EditorView): void {
  view.dispatch({ effects: forceDecorationRebuild.of(null) });
}
