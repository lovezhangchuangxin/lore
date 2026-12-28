import { markdown, markdownKeymap } from "@codemirror/lang-markdown";
import { forceParsing, syntaxTree } from "@codemirror/language";
import { Prec, type Extension, type Range } from "@codemirror/state";
import { EditorView, keymap, type Decoration } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { GFM } from "@lezer/markdown";
import { decodeHTMLStrict } from "entities";
import type { EditorDecorationContext } from "@loreapp/mod-api";

import { foldInlineMarker } from "../decorations";
import { hasPreedit } from "../composition/history";
import { editorReadOnly } from "../presentation";
import { linkInfo, resolveRelativePath, type DocumentResources } from "./links";
import { createDocumentRanges } from "./ranges";
import { referenceParser } from "./references";
import { decorateTableRow, tableEditing } from "./table";
import { documentTheme } from "./theme";
import { ImageWidget, TaskWidget, TextWidget } from "./widgets";

// Keep the parser, list continuation and quote handling. Do not install HTML
// completion or paste handlers that rewrite pasted text into links.
export const documentExtensions: Extension = [
  markdown({ extensions: GFM, addKeymap: false, completeHTMLTags: false, pasteURLAsLink: false })
    .language,
  documentTheme,
  referenceParser,
  tableEditing,
  Prec.high(
    keymap.of(
      markdownKeymap.map((binding) => ({
        key: binding.key,
        run: (view: EditorView) => {
          if (editorReadOnly(view.state) || hasPreedit(view)) return false;
          // A jump to the end of a long note can outrun background parsing.
          // Give the Markdown command one frame to find the current list/quote.
          const head = view.state.selection.main.head;
          if (syntaxTree(view.state).length < head) forceParsing(view, head, 12);
          return !!binding.run?.(view);
        },
      })),
    ),
  ),
];

const inlineStyles: Record<string, string> = {
  StrongEmphasis: "cm-md-strong",
  Emphasis: "cm-md-em",
  Strikethrough: "cm-md-strike",
  InlineCode: "cm-md-inline-code",
};

export function documentSyntaxProvider(
  { view, documentId }: EditorDecorationContext,
  resources: DocumentResources = {},
): Range<Decoration>[] {
  const decorations = createDocumentRanges(view);
  const {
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
  } = decorations;

  function link(node: SyntaxNode) {
    const info = linkInfo(view, node);
    if (!info) return;
    const { from, to, label, url } = info;
    const show = editing(node.from, node.to);
    if (node.name === "Image" && !show) {
      replace(
        node.from,
        node.to,
        new ImageWidget(decodeHTMLStrict(label), url, documentId, resources),
      );
      return false;
    }
    const path = resolveRelativePath(documentId, url);
    const attributes: Record<string, string> = { title: url };
    if (resources.openDocument && path && /\.md$/i.test(path)) {
      attributes["data-lore-path"] = path;
      attributes.role = "link";
      attributes.tabindex = "0";
      attributes.title = reading ? path : "按住 ⌘ 或 Ctrl 点击打开 " + path;
    }
    mark(from, to, "cm-md-link", attributes, true);
    if (show) {
      mark(node.from, from, "cm-syntax-marker");
      mark(to, node.to, "cm-syntax-marker");
    } else {
      foldInlineMarker(ranges, node.from, from);
      if (doc.lineAt(to).to >= node.to) foldInlineMarker(ranges, to, node.to);
      else replace(to, node.to);
    }
  }
  syntaxTree(state).iterate({
    from: first.from,
    to: last.to,
    enter(ref) {
      const { from, to, name } = ref;
      const node = ref.node;
      const inline = inlineStyles[name];
      if (inline) {
        const open = node.firstChild;
        const close = node.lastChild;
        if (open && close && open.to < close.from) {
          mark(open.to, close.from, inline);
          marker(open.from, open.to);
          marker(close.from, close.to);
        }
        if (name === "InlineCode") return false;
        return;
      }
      if (name.startsWith("ATXHeading") || name.startsWith("SetextHeading")) {
        const level = name.slice(-1);
        const setext = name.startsWith("Setext");
        const end = setext && node.lastChild ? node.lastChild.from - 1 : to;
        lines(from, end, (line) =>
          style(line, "cm-md-heading cm-md-h" + level, { role: "heading", "aria-level": level }),
        );
        return;
      }
      switch (name) {
        case "HeaderMark":
          if (node.parent?.name.startsWith("Setext")) collapsed(node);
          else if (from === node.parent?.from) marker(from, followingSpace(to));
          else marker(from, to);
          break;
        case "HorizontalRule":
          if (!editing(from, to)) {
            style(doc.lineAt(from), "cm-md-rule", { role: "separator" });
            replace(from, to);
          }
          break;
        case "Blockquote":
          lines(from, to, (line) => style(line, "cm-md-quote"));
          break;
        case "QuoteMark":
          marker(from, followingSpace(to));
          break;
        case "ListMark": {
          const line = doc.lineAt(from);
          let depth = 0;
          for (let parent = node.parent; parent; parent = parent.parent) {
            if (parent.name === "ListItem") depth++;
          }
          const prefix = state.sliceDoc(line.from, from);
          const start = prefix.trim() ? from : line.from;
          const task = node.nextSibling?.name === "Task";
          const bullet = node.parent?.parent?.name === "BulletList";
          const end = followingSpace(to);
          if (editing(start, end)) {
            style(line, "cm-md-list");
            mark(start, to, "cm-syntax-marker");
          } else {
            const indent = (depth - 1) * 1.45;
            const gutter = task ? 1.45 : bullet ? 1.2 : 0.85 + (to - from - 1) * 0.65;
            style(line, "cm-md-list", {
              style: "--lore-md-indent:" + indent + "em;--lore-md-gutter:" + gutter + "em",
            });
            if (task) replace(start, end);
            else if (bullet)
              replace(start, end, new TextWidget(depth % 2 ? "•" : "◦", "cm-md-list-marker"));
            else {
              replace(start, from);
              mark(from, to, "cm-md-list-marker");
              replace(to, end);
            }
          }
          break;
        }
        case "TaskMarker": {
          const checked = state.sliceDoc(from + 1, from + 2).toLowerCase() === "x";
          if (editing(from, followingSpace(to))) mark(from, to, "cm-syntax-marker");
          else replace(from, followingSpace(to), new TaskWidget(checked, reading));
          if (checked && node.parent)
            mark(followingSpace(to), node.parent.to, "cm-md-task-complete");
          break;
        }
        case "FencedCode":
        case "CodeBlock": {
          const start = doc.lineAt(from).number;
          const end = doc.lineAt(to).number;
          lines(from, to, (line) => {
            let classes = "cm-md-code";
            if (line.number === start) classes += " cm-md-code-start";
            if (line.number === end) classes += " cm-md-code-end";
            style(line, classes);
            if (name === "CodeBlock" && line.text.startsWith("    "))
              marker(line.from, line.from + 4);
          });
          break;
        }
        case "CodeMark":
          if (node.parent?.name === "FencedCode") {
            if (node.nextSibling?.name === "CodeInfo") {
              style(doc.lineAt(from), "cm-md-code-info");
              marker(from, to);
            } else collapsed(node);
          }
          break;
        case "Link":
        case "Image":
        case "Autolink":
          return link(node);
        case "URL":
          if (
            node.parent?.name !== "Link" &&
            node.parent?.name !== "Image" &&
            node.parent?.name !== "Autolink"
          ) {
            mark(from, to, "cm-md-link");
          }
          break;
        case "LinkReference":
          collapsed(node);
          return false;
        case "Escape":
          marker(from, from + 1);
          break;
        case "Entity": {
          const raw = state.sliceDoc(from, to);
          const decoded = decodeHTMLStrict(raw);
          if (decoded !== raw && !editing(from, to)) replace(from, to, new TextWidget(decoded));
          break;
        }
        case "HardBreak":
          marker(from, to - 1);
          break;
        case "TableHeader":
        case "TableRow":
          return decorateTableRow(node, decorations);
        case "TableDelimiter":
          if (node.parent?.name === "Table") collapsed(node, "cm-md-table-divider");
          break;
        case "HTMLBlock":
        case "HTMLTag":
          return false;
      }
    },
  });
  return ranges;
}
