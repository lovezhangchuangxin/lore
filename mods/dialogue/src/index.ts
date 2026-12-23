import type { Range } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { defineComponent, h, shallowRef } from "vue";

import { defineMod, type EditorDecorationContext } from "@loreapp/mod-api";

import { findDialogueRanges } from "./dialogue";

const MARK_CLASS = "cm-lore-dialogue";
const TOGGLE_COMMAND = "@loreapp/mod-dialogue/toggle";

/** Marks every quoted dialogue on the visible lines; the editor freezes this while an IME composes. */
function dialogueDecorations({ view }: EditorDecorationContext): Range<Decoration>[] {
  const ranges: Range<Decoration>[] = [];
  const { doc } = view.state;
  const mark = Decoration.mark({ class: MARK_CLASS });
  let nextLine = 1;
  for (const visible of view.visibleRanges) {
    const last = doc.lineAt(visible.to).number;
    for (
      let number = Math.max(doc.lineAt(visible.from).number, nextLine);
      number <= last;
      number += 1
    ) {
      const line = doc.line(number);
      for (const span of findDialogueRanges(line.text)) {
        ranges.push(mark.range(line.from + span.from, line.from + span.to));
      }
    }
    nextLine = Math.max(nextLine, last + 1);
  }
  return ranges;
}

export default defineMod({
  name: "@loreapp/mod-dialogue",
  inject: ["slots", "commands", "editor"],
  apply(ctx) {
    const enabled = shallowRef(true);

    ctx.commands.register({
      id: TOGGLE_COMMAND,
      title: { "zh-CN": "切换对话分色", en: "Toggle dialogue colouring" },
      run: () => {
        enabled.value = !enabled.value;
        // The provider reads `enabled`, so the decorations must be rebuilt.
        ctx.editor.invalidateDecorations();
        return enabled.value;
      },
    });

    // Styles travel with the extension: removing it unmounts the theme with the rest.
    ctx.editor.registerExtension(
      EditorView.theme({
        [`.${MARK_CLASS}`]: { color: "var(--lore-accent, #7c3aed)" },
      }),
    );
    ctx.editor.registerDecoration((context) => (enabled.value ? dialogueDecorations(context) : []));

    const DialogueToggle = defineComponent({
      name: "DialogueToggle",
      setup() {
        return () =>
          h(
            "button",
            {
              type: "button",
              class: "lore-link-button lore-mod-dialogue-toggle",
              "aria-pressed": String(enabled.value),
              title: "给“ ”、「 」里的对话着色",
              onClick: () => {
                void ctx.commands.execute(TOGGLE_COMMAND);
              },
            },
            `对话分色：${enabled.value ? "开" : "关"}`,
          );
      },
    });

    ctx.slots.register({
      name: "statusbar.items",
      id: "dialogue",
      order: 60,
      meta: { title: { "zh-CN": "对话分色", en: "Dialogue" } },
      value: DialogueToggle,
    });
  },
});
