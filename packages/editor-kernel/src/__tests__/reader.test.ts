import { StateEffect, StateField, type StateEffectType } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import type {
  EditorDecorationProvider,
  EditorReaderOptions,
  EditorScrollAnchor,
} from "@loreapp/mod-api";

import { followRequest, minimalChange, scalePixels, scrollAnchorOf } from "../reader";
import { A, B, append, setup, viewOf } from "./fixtures/editor";

describe("minimalChange", () => {
  it("replaces only what differs", () => {
    expect(minimalChange("abcdef", "abXef")).toEqual({ from: 2, to: 4, insert: "X" });
    expect(minimalChange("甲乙丙", "甲乙丁")).toEqual({ from: 2, to: 3, insert: "丁" });
    expect(minimalChange("甲", "甲乙")).toEqual({ from: 1, to: 1, insert: "乙" });
    expect(minimalChange("甲乙", "甲")).toEqual({ from: 1, to: 2, insert: "" });
    expect(minimalChange("", "新")).toEqual({ from: 0, to: 0, insert: "新" });
    expect(minimalChange("不变", "不变")).toEqual({ from: 2, to: 2, insert: "" });
  });

  it("applies cleanly to the old text", () => {
    const cases: Array<[string, string]> = [
      ["# 第1章\n\n正文", "# 第1章\n\n正文。"],
      ["🙂ab", "🙂a🙂b"],
      ["a\nb\nc", "a\nc"],
    ];
    for (const [from, to] of cases) {
      const change = minimalChange(from, to);
      expect(from.slice(0, change.from) + change.insert + from.slice(change.to)).toBe(to);
    }
  });
});

function setupReader(options?: EditorReaderOptions) {
  const { parent, core } = setup();
  core.openDocument(A, "# 第1章 初入\n\n**重要**，她说。");
  core.mount(parent);
  const host = document.createElement("div");
  document.body.appendChild(host);
  onTestFinished(() => host.remove());
  const reader = core.mountReader(host, options);
  return { parent, core, host, reader };
}

// Over visible text; the title's own marker is hidden by the syntax.
const modMark: EditorDecorationProvider = () => [
  Decoration.mark({ class: "mod-mark" }).range(2, 5),
];

/** The editor's position by hand: happy-dom lays nothing out. */
function at(
  scrollTop: number,
  block: { from: number; top: number; height: number },
): EditorScrollAnchor {
  return scrollAnchorOf({
    scrollDOM: { scrollTop },
    documentPadding: { top: 20 },
    lineBlockAtHeight: () => block,
  } as unknown as EditorView);
}

describe("scalePixels", () => {
  it("shrinks pixel lengths and leaves everything else alone", () => {
    expect(scalePixels("42px 52px 160px", 0.5)).toBe("21px 26px 80px");
    expect(scalePixels("1.55", 0.5)).toBe("1.55");
    expect(scalePixels("2em 6cqw 50% 1", 0.5)).toBe("2em 6cqw 50% 1");
    expect(scalePixels("-3px 0.5px", 2)).toBe("-6px 1px");
  });
});

describe("editor reader", () => {
  it("mirrors a document read-only, laid out by the same syntax", () => {
    const { core, host, reader } = setupReader();
    reader.show(A);
    const mirror = viewOf(host);

    expect(mirror.state.doc.toString()).toBe("# 第1章 初入\n\n**重要**，她说。");
    expect(mirror.state.readOnly).toBe(true);
    expect(mirror.state.facet(EditorView.editable)).toBe(false);
    expect(mirror.dom.hasAttribute("data-lore-reader")).toBe(true);
    expect(mirror.dom.dataset.lorePresentation).toBe("reading");
    // Looked at, not operated: out of the tab order.
    expect(mirror.contentDOM.getAttribute("tabindex")).toBe("-1");
    // Title and bold come from the chapter syntax; reading hides the markers.
    expect(host.querySelector(".cm-chapter-title")).not.toBeNull();
    expect(host.querySelector(".cm-strong")).not.toBeNull();
    expect(host.querySelector(".cm-syntax-marker")).toBeNull();

    // Edits arrive when the kernel syncs; the view survives, and its position
    // with it: the change is followed by the scroll snapshot taken before it.
    const dispatched: unknown[] = [];
    const dispatch = mirror.dispatch.bind(mirror);
    vi.spyOn(mirror, "dispatch").mockImplementation((spec) => {
      dispatched.push(spec.effects);
      dispatch(spec);
    });
    append(core, "。");
    reader.show(A);
    expect(mirror.state.doc.toString()).toBe("# 第1章 初入\n\n**重要**，她说。。");
    expect(viewOf(host)).toBe(mirror);
    expect(dispatched).toHaveLength(2);
    const probe = EditorView.scrollIntoView(0);
    const effectType = (probe as unknown as { type: StateEffectType<unknown> }).type;
    expect((dispatched[1] as StateEffect<unknown>).is(effectType)).toBe(true);
    expect(core.getText(A)).toBe("# 第1章 初入\n\n**重要**，她说。。");
  });

  it("follows the kind of the document and can show nothing", () => {
    const { core, host, reader } = setupReader();
    core.openDocument(B, "# 资料\n\n| a | b |", "document");
    reader.show(B);
    expect(viewOf(host).dom.dataset.loreKind).toBe("document");
    expect(viewOf(host).state.doc.toString()).toContain("| a | b |");

    reader.show(null);
    expect(viewOf(host).state.doc.length).toBe(0);
    reader.show("未打开.md");
    expect(viewOf(host).state.doc.length).toBe(0);
  });

  it("shows the writing view's typography, including later changes", () => {
    const { core, host, reader } = setupReader();
    core.applyTypography({ "--lore-editor-font-size": "20px" });
    reader.show(A);
    expect(viewOf(host).dom.style.getPropertyValue("--lore-editor-font-size")).toBe("20px");

    core.applyTypography({ "--lore-editor-font-size": "22px" });
    expect(viewOf(host).dom.style.getPropertyValue("--lore-editor-font-size")).toBe("22px");
    core.applyTypography({});
    expect(viewOf(host).dom.style.getPropertyValue("--lore-editor-font-size")).toBe("");
  });

  it("lays the mirror out at a scale, as a phone shrunk to fit a panel needs", () => {
    const { core, host, reader } = setupReader({ scale: 0.5 });
    const typography = {
      "--lore-editor-font-size": "18px",
      "--lore-editor-line-height": "1.55",
      "--lore-editor-padding": "42px 52px 160px",
    };
    core.applyTypography(typography);
    reader.show(A);
    const style = viewOf(host).dom.style;
    // Pixels shrink with the scale; line height, being unitless, keeps the proportions.
    expect(style.getPropertyValue("--lore-editor-font-size")).toBe("9px");
    expect(style.getPropertyValue("--lore-editor-line-height")).toBe("1.55");
    expect(style.getPropertyValue("--lore-editor-padding")).toBe("21px 26px 80px");

    // Typography set later is scaled the same way.
    core.applyTypography({ ...typography, "--lore-editor-font-size": "20px" });
    expect(style.getPropertyValue("--lore-editor-font-size")).toBe("10px");

    // A new scale rewrites what is on screen; an impossible one changes nothing.
    reader.setScale(1);
    expect(style.getPropertyValue("--lore-editor-font-size")).toBe("20px");
    reader.setScale(0);
    reader.setScale(Number.NaN);
    expect(style.getPropertyValue("--lore-editor-font-size")).toBe("20px");
    reader.setScale(-1);
    expect(style.getPropertyValue("--lore-editor-line-height")).toBe("1.55");
  });

  it("carries Mod extensions and decorations", () => {
    const { core, host, reader } = setupReader();
    reader.show(A);
    const marker = StateField.define({ create: () => "mod", update: (value) => value });
    core.setExtensions([{ extension: marker }]);
    expect(viewOf(host).state.field(marker)).toBe("mod");

    core.setDecorationProviders([modMark]);
    expect(host.querySelector(".mod-mark")).not.toBeNull();
    expect(() => core.invalidateDecorations()).not.toThrow();

    core.setExtensions([]);
    core.setDecorationProviders([]);
    expect(viewOf(host).state.field(marker, false)).toBeUndefined();
  });

  it("takes the user's scrolling of the mirror to the editor, and only that", () => {
    const { parent, core, host, reader } = setupReader();
    core.openDocument(B, "# 资料\n\n第一段。\n\n第二段。");
    reader.show(B);
    const mirror = viewOf(host);
    const editor = viewOf(parent);
    const requests: Array<{ read(target: EditorView): number }> = [];
    vi.spyOn(editor, "requestMeasure").mockImplementation((request) => {
      requests.push(request as { read(target: EditorView): number });
    });
    const scrolled = (top: number) => {
      mirror.scrollDOM.scrollTop = top;
      mirror.scrollDOM.dispatchEvent(new Event("scroll"));
    };
    // Where the editor has to go for what the mirror shows now.
    const expected = () => {
      const anchor = scrollAnchorOf(mirror);
      const block = editor.lineBlockAt(anchor.pos);
      return block.top + anchor.into * block.height + editor.documentPadding.top - anchor.pad;
    };

    // The host's own following writes the offset too; that must not echo back.
    reader.follow({ pos: 12, into: 0, pad: 0 });
    scrolled(30);
    expect(requests).toHaveLength(0);

    // Dragging the scrollbar: every scroll while the pointer is held, and
    // none once it is let go.
    mirror.scrollDOM.dispatchEvent(new Event("pointerdown"));
    scrolled(60);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.read(editor)).toBe(expected());
    window.dispatchEvent(new Event("pointerup"));
    scrolled(90);
    expect(requests).toHaveLength(1);

    // So does a wheel on the phone: the editor is asked to show the same place.
    mirror.scrollDOM.dispatchEvent(new Event("wheel"));
    scrolled(120);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.read(editor)).toBe(expected());

    // Nothing reaches the editor from a mirror that is gone.
    reader.destroy();
    mirror.scrollDOM.dispatchEvent(new Event("wheel"));
    scrolled(150);
    expect(requests).toHaveLength(2);
  });

  it("reads the editor's top and lines the mirror up with it", async () => {
    const { core, host, reader } = setupReader();
    core.openDocument(B, "# 资料\n\n第一段。\n\n第二段。");
    reader.show(B);
    const mirror = viewOf(host);

    // At the very top the padding above the document is still in view.
    expect(at(0, { from: 0, top: 0, height: 40 })).toEqual({ pos: 0, into: 0, pad: 20 });
    // Half a paragraph down.
    expect(at(120, { from: 10, top: 80, height: 40 })).toEqual({ pos: 10, into: 0.5, pad: 0 });
    // Never past the end of the block.
    expect(at(200, { from: 10, top: 80, height: 40 })).toEqual({ pos: 10, into: 1, pad: 0 });

    // The mirror goes to the block's top, as far into it, above its own
    // padding. happy-dom cannot lay out, so the request is driven by hand;
    // the browser runs every round in one measure cycle (see the e2e test).
    const request = followRequest(mirror, { pos: 7, into: 0.5, pad: 6 }, () => true);
    const padding = mirror.documentPadding.top;
    const block = mirror.lineBlockAt(7);
    const expected = block.top + block.height / 2 + padding - 6;
    expect(request.read(mirror)).toBe(expected);
    const asked = { count: 0 };
    const target = {
      scrollDOM: { scrollTop: 0 },
      requestMeasure: (again: unknown) => {
        expect(again).toBe(request);
        asked.count += 1;
      },
    };
    request.write(request.read(mirror), target as unknown as EditorView);
    expect(target.scrollDOM.scrollTop).toBe(expected);
    // Lined up now: nothing more to measure.
    request.write(request.read(mirror), target as unknown as EditorView);
    expect(asked.count).toBe(1);
    // A superseded request does not touch the view at all.
    const stale = followRequest(mirror, { pos: 7, into: 0.5, pad: 6 }, () => false);
    stale.write(request.read(mirror), target as unknown as EditorView);
    expect(target.scrollDOM.scrollTop).toBe(expected);
    expect(asked.count).toBe(1);

    reader.destroy();
    expect(host.querySelector(".cm-editor")).toBeNull();
    // Destroying twice, or changing typography afterwards, is harmless.
    expect(() => {
      reader.destroy();
      core.applyTypography({});
      reader.show(null);
      reader.follow({ pos: 0, into: 0, pad: 0 });
    }).not.toThrow();
  });
});
