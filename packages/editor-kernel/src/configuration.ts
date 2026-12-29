import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type {
  EditorDecorationProvider,
  EditorExtensionEntry,
  EditorViewKind,
} from "@loreapp/mod-api";

import { chapterExtensions, chapterSyntaxProvider } from "./chapter";
import { documentLinks, type DocumentResources } from "./document/links";
import { documentExtensions, documentSyntaxProvider } from "./document/markdown";
import { presentationExtension, type EditorPresentation } from "./presentation";

export function checkExtension(extension: Extension): void {
  // Resolving also rejects extensions from a second copy of @codemirror/state.
  EditorState.create({ extensions: [extension] });
}

function checkedMods(entries: readonly EditorExtensionEntry[], kind: EditorViewKind) {
  const extensions = entries
    .filter((entry) => entry.kind === undefined || entry.kind === kind)
    .map((entry) => entry.extension);
  // Individual extensions can be valid but conflict when used together.
  checkExtension(extensions);
  return extensions;
}

/** Built-ins, Mods and the presentation mode have different lifetimes.
 * Only the latter two can be replaced in an already open state. */
export function createEditorConfiguration(resources: DocumentResources = {}) {
  const presentation = new Compartment();
  const mods = new Compartment();
  let extensions: Record<EditorViewKind, Extension> = { chapter: [], document: [] };
  const syntax: Record<EditorViewKind, EditorDecorationProvider> = {
    chapter: chapterSyntaxProvider,
    document: (context) => documentSyntaxProvider(context, resources),
  };
  const builtins: Record<EditorViewKind, Extension> = {
    chapter: chapterExtensions,
    document: [documentExtensions, documentLinks(resources)],
  };

  /** `attributes` mark views that are not the writing view, e.g. a reader. */
  function createState(
    text: string,
    kind: EditorViewKind,
    mode: EditorPresentation,
    base: Extension,
    attributes: Readonly<Record<string, string>> = {},
  ) {
    const create = (extra: Extension) =>
      EditorState.create({
        doc: text,
        // Start at the end for short files. The mounted view checks visibility.
        selection: { anchor: text.length },
        extensions: [
          base,
          EditorView.editorAttributes.of({ "data-lore-kind": kind, ...attributes }),
          builtins[kind],
          presentation.of(presentationExtension(mode)),
          mods.of(extra),
        ],
      });
    try {
      return create(extensions[kind]);
    } catch (error) {
      // A Mod can still conflict with a built-in. Keep the document accessible.
      console.error("[lore:editor] opening without Mod extensions", error);
      return create([]);
    }
  }

  return {
    syntax,
    createState,
    setExtensions(entries: readonly EditorExtensionEntry[]) {
      // Replace both groups only after both checks succeed.
      extensions = {
        chapter: checkedMods(entries, "chapter"),
        document: checkedMods(entries, "document"),
      };
    },
    modEffect: (kind: EditorViewKind) => mods.reconfigure(extensions[kind]),
    presentationEffect: (mode: EditorPresentation) =>
      presentation.reconfigure(presentationExtension(mode)),
  };
}
