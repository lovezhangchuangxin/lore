import { Prec, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type {
  EditorDecorationProvider,
  EditorReaderHandle,
  EditorScrollAnchor,
  EditorViewKind,
} from "@loreapp/mod-api";

import type { createEditorConfiguration } from "./configuration";
import {
  createDecorationAggregator,
  requestDecorationRebuild,
  type DecorationSource,
} from "./decorations";
import { editorTheme } from "./presentation";

type Typography = Readonly<Record<string, string>>;

/** Last confirmed text of an open document and how the editor shows it. */
export interface ReaderDocument {
  readonly text: string;
  readonly kind: EditorViewKind;
}

/** What a mirror shares with the writing view: configuration, decorations, text. */
export interface ReaderHost {
  readonly config: ReturnType<typeof createEditorConfiguration>;
  /** Syntax and Mod decoration sources for a view kind, in application order. */
  readonly providers: (kind: EditorViewKind) => readonly EditorDecorationProvider[];
  /** Text and kind of an open document as the kernel last confirmed them, or `null`. */
  readonly document: (id: string) => ReaderDocument | null;
  /** The user scrolled the mirror: what it shows at its top now. */
  scrolled?(anchor: EditorScrollAnchor): void;
}

// A mirror is looked at, not operated: it stays out of the tab order and its
// links and text take no pointer, so nothing in it can navigate or select.
// The scroller still takes the wheel, which scrolls the editor along with it.
const readerBase: readonly Extension[] = [
  EditorView.lineWrapping,
  editorTheme,
  Prec.high(EditorView.contentAttributes.of({ tabindex: "-1" })),
  EditorView.theme({ ".cm-content": { pointerEvents: "none" } }),
];

export interface TextChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** The smallest single replacement that turns `from` into `to`. */
export function minimalChange(from: string, to: string): TextChange {
  const limit = Math.min(from.length, to.length);
  let start = 0;
  while (start < limit && from.charCodeAt(start) === to.charCodeAt(start)) start += 1;
  let end = 0;
  while (
    end < limit - start &&
    from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)
  ) {
    end += 1;
  }
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

/**
 * What a view shows at the top of its viewport, in document coordinates:
 * heights count from the first line, so the scroll offset at the very top
 * lands in the padding above the document.
 */
export function scrollAnchorOf(view: EditorView): EditorScrollAnchor {
  const into = view.scrollDOM.scrollTop - view.documentPadding.top;
  if (into < 0) return { pos: 0, into: 0, pad: -into };
  const block = view.lineBlockAtHeight(into);
  return {
    pos: block.from,
    into: block.height > 0 ? Math.min(1, (into - block.top) / block.height) : 0,
    pad: 0,
  };
}

/**
 * The scroll offset that puts `anchor` at the top of `view`. A block that is
 * rendered has an exact place; any other only has estimated heights above it.
 */
function scrollTopFor(view: EditorView, anchor: EditorScrollAnchor): number {
  const block = view.lineBlockAt(anchor.pos);
  const rendered = anchor.pos >= view.viewport.from && anchor.pos < view.viewport.to;
  const coords = rendered ? view.coordsAtPos(anchor.pos) : null;
  const top = coords === null ? block.top : coords.top - view.documentTop;
  return Math.max(0, top + anchor.into * block.height + view.documentPadding.top - anchor.pad);
}

/** How long after a wheel event a scroll in the mirror is still the user's. */
const WHEEL_MEMORY_MS = 200;

/**
 * Report the user's own scrolling of the mirror. The host's following and
 * CodeMirror's own adjustments write the scroll offset too; those must not
 * echo back to the editor as if the reader had scrolled, or the two would
 * keep nudging each other. A scroll is the user's only right after a wheel
 * event on the mirror, or while a pointer is held down on it (dragging the
 * scrollbar), and never while a follow is writing the offset.
 */
function trackUserScroll(
  target: EditorView,
  input: () => void,
  driven: () => boolean,
  scrolled: (anchor: EditorScrollAnchor) => void,
): () => void {
  const scroller = target.scrollDOM;
  let wheeledAt = Number.NEGATIVE_INFINITY;
  let held = false;
  const wheel = () => {
    wheeledAt = performance.now();
    input();
  };
  const hold = () => {
    held = true;
    input();
  };
  const release = () => {
    held = false;
  };
  const onScroll = () => {
    if (driven()) return;
    if (!held && performance.now() - wheeledAt > WHEEL_MEMORY_MS) return;
    scrolled(scrollAnchorOf(target));
  };
  scroller.addEventListener("wheel", wheel, { passive: true });
  scroller.addEventListener("pointerdown", hold, { passive: true });
  scroller.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("pointerup", release);
  return () => {
    scroller.removeEventListener("wheel", wheel);
    scroller.removeEventListener("pointerdown", hold);
    scroller.removeEventListener("scroll", onScroll);
    window.removeEventListener("pointerup", release);
  };
}

/** CodeMirror's measure request, as far as following needs it. */
interface FollowRequest {
  key: string;
  read(target: EditorView): number;
  write(top: number, target: EditorView): void;
}

/**
 * A measure request that lines `view` up with `anchor` exactly, once the
 * block is rendered. It only corrects by a paragraph or so, so CodeMirror's
 * own scroll anchoring, which keeps the block at the top in place across
 * measurements, stays quiet.
 */
export function followRequest(
  view: EditorView,
  anchor: EditorScrollAnchor,
  current: () => boolean,
  /** Called right before the view's scroll offset is written. */
  onWrite?: () => void,
): FollowRequest {
  let rounds = 0;
  const request: FollowRequest = {
    key: "lore-reader-follow",
    read(target: EditorView) {
      return scrollTopFor(target, anchor);
    },
    write(top: number, target: EditorView) {
      // Superseded: the reader scrolled the view meanwhile, or a newer
      // position arrived. Moving it now would undo that.
      if (rounds >= 8 || !current()) return;
      const before = target.scrollDOM.scrollTop;
      onWrite?.();
      target.scrollDOM.scrollTop = top;
      // Lined up, or clamped at the end of the document: nothing more to measure.
      if (Math.abs(target.scrollDOM.scrollTop - before) < 1) return;
      rounds += 1;
      // Measure the viewport that shows, and check again.
      if (rounds < 3) target.requestMeasure(request);
      else window.requestAnimationFrame(() => target.requestMeasure(request));
    },
  };
  return request;
}

/**
 * Scroll `view` to `anchor`. A block that is not rendered, or whose heights
 * were all just re-estimated (a new scale rewraps every line), is far away in
 * CodeMirror's eyes: its own scroll target then carries the viewport there,
 * measuring as it goes, before the request above lines it up. Scrolling there
 * by hand would be undone by the scroll anchoring, which trusts those
 * estimates. `current` tells whether the position is still the latest one;
 * every round gives up as soon as it is not.
 */
export function followAnchor(
  view: EditorView,
  anchor: EditorScrollAnchor,
  far: boolean,
  current: () => boolean,
  onWrite?: () => void,
): void {
  if (!current()) return;
  if (far || anchor.pos < view.viewport.from || anchor.pos >= view.viewport.to) {
    onWrite?.();
    view.dispatch({ effects: EditorView.scrollIntoView(anchor.pos, { y: "start", yMargin: 0 }) });
  }
  view.requestMeasure(followRequest(view, anchor, current, onWrite));
  // CodeMirror may spend its budget of measure cycles on getting there (a new
  // scale re-estimates every height) and leave the request queued, with
  // nothing left to run it. One more request in the next frame catches that,
  // unless a newer position has arrived since: that brings its own.
  window.requestAnimationFrame(() => {
    if (current()) view.requestMeasure(followRequest(view, anchor, current, onWrite));
  });
}

/**
 * Multiply every pixel length in a CSS value; em, percentages and unitless
 * numbers stay, so lines, paragraphs and indents keep their proportions.
 */
export function scalePixels(value: string, scale: number): string {
  return value.replace(/(-?\d*\.?\d+)px\b/g, (_, pixels: string) => `${Number(pixels) * scale}px`);
}

function scaled(vars: Typography, scale: number): Typography {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(vars)) out[key] = scalePixels(value, scale);
  return out;
}

/** A mirror as the editor core drives it, beyond what a Mod may do with it. */
export interface Reader extends EditorReaderHandle {
  /** The typography variables of the writing view, written onto the mirror at its scale. */
  setTypography(vars: Typography): void;
  /** Mod extensions changed: show them too, or drop them when they cannot load. */
  reconfigure(): void;
  invalidate(): void;
}

/**
 * A second, read-only CodeMirror view of one open document (ADR-0012 keeps a
 * single *writing* view; a mirror never holds the document). It is built from
 * the same configuration, decorations and typography as the writing view, so
 * it shows what another screen width makes of the same text. It has no
 * history, no composition and never the focus.
 */
export function createReader(parent: HTMLElement, host: ReaderHost): Reader {
  let view: EditorView | null = null;
  let shownId: string | null = null;
  let shownKind: EditorViewKind = "chapter";
  let shownText = "";
  let requested: Typography = {};
  let applied: Typography = {};
  let scale = 1;
  let lastAnchor: EditorScrollAnchor | null = null;
  let untrackScroll: (() => void) | null = null;
  // Counts the reader's wheel and pointer input on the mirror: a follow that
  // was queued before the latest of it must not move the mirror any more.
  let userInput = 0;
  // Set while a follow writes the scroll offset, until the next frame: the
  // scroll event that the write fires arrives in between, and is not the user's.
  let driven = false;
  function driving(): void {
    driven = true;
    window.requestAnimationFrame(() => {
      driven = false;
    });
  }

  /** Whether `anchor` is still the position to show, and the reader has not scrolled since. */
  function current(anchor: EditorScrollAnchor, input: number): boolean {
    return view !== null && lastAnchor === anchor && userInput === input;
  }

  // Providers see the document on screen, as they do in the writing view.
  const source: DecorationSource = {
    providers: () => host.providers(shownKind),
    documentId: () => shownId,
    kind: () => shownKind,
  };

  function writeTypography(target: EditorView): void {
    for (const key of Object.keys(applied)) {
      if (!(key in requested)) target.dom.style.removeProperty(key);
    }
    const vars = scaled(requested, scale);
    for (const [key, value] of Object.entries(vars)) {
      target.dom.style.setProperty(key, value);
    }
    applied = vars;
  }

  /** Line the mirror up with the position the editor last showed, if there is one. */
  function refollow(target: EditorView): void {
    const anchor = lastAnchor;
    if (anchor === null) return;
    followAnchor(target, anchor, true, () => current(anchor, userInput), driving);
  }

  function render(text: string, kind: EditorViewKind): void {
    const state = host.config.createState(
      text,
      kind,
      "reading",
      [...readerBase, createDecorationAggregator(source)],
      { "data-lore-reader": "" },
    );
    if (view === null) {
      view = new EditorView({ state, parent });
      writeTypography(view);
      untrackScroll = trackUserScroll(
        view,
        () => {
          userInput += 1;
        },
        () => driven,
        (anchor) => host.scrolled?.(anchor),
      );
      return;
    }
    view.setState(state);
  }

  function replace(text: string): void {
    const target = view;
    if (target === null) return;
    const changes = minimalChange(shownText, text);
    shownText = text;
    // Keep the paragraph the reader is looking at in place.
    const snapshot = target.scrollSnapshot();
    target.dispatch({ changes });
    target.dispatch({ effects: snapshot });
  }

  function show(id: string | null): void {
    const document = id === null ? null : host.document(id);
    const text = document?.text ?? "";
    const kind = document?.kind ?? "chapter";
    if (view !== null && id === shownId && kind === shownKind) {
      if (text !== shownText) replace(text);
      return;
    }
    shownId = document === null ? null : id;
    shownKind = kind;
    shownText = text;
    render(text, kind);
    // Another document starts at its top; the editor's scroll follows right after.
    view?.scrollDOM.scrollTo({ top: 0 });
  }

  function destroy(): void {
    untrackScroll?.();
    untrackScroll = null;
    view?.destroy();
    view = null;
    applied = {};
  }

  return {
    show,
    follow(anchor) {
      lastAnchor = anchor;
      const input = userInput;
      if (view !== null) {
        followAnchor(view, anchor, false, () => current(anchor, input), driving);
      }
    },
    setScale(next) {
      if (!Number.isFinite(next) || next <= 0 || next === scale) return;
      scale = next;
      if (view === null) return;
      writeTypography(view);
      // Smaller text rewraps every line, as a new font does in the writing
      // view. Once that is measured, the paragraph in view goes back to where
      // it was, before anything is painted.
      const anchor = lastAnchor;
      if (anchor === null) view.requestMeasure();
      else refollow(view);
    },
    setTypography(vars) {
      requested = vars;
      if (view === null) return;
      writeTypography(view);
      // A new font changes every measurement, as it does in the writing view.
      view.requestMeasure();
    },
    reconfigure() {
      const target = view;
      if (target === null) return;
      try {
        target.dispatch({ effects: host.config.modEffect(shownKind) });
      } catch (error) {
        console.error("[lore:editor] reading without Mod extensions", error);
        render(shownText, shownKind);
      }
    },
    invalidate() {
      if (view !== null) requestDecorationRebuild(view);
    },
    destroy,
  };
}
