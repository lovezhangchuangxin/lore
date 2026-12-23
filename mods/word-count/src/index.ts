import { defineComponent, h } from "vue";

import { defineMod } from "@loreapp/mod-api";

const WordCountStatus = defineComponent({
  name: "WordCountStatus",
  props: {
    wordCount: { type: Number, default: 0 },
    tabId: { type: String, default: null },
  },
  setup(props) {
    return () =>
      h(
        "span",
        {
          class: "lore-mod-word-count-status",
          style: { color: "var(--lore-muted)", fontSize: "12px", whiteSpace: "nowrap" },
        },
        props.tabId ? `目标 · ${props.wordCount} 字` : "目标 · 未打开章节",
      );
  },
});

const WordCountPanel = defineComponent({
  name: "WordCountPanel",
  props: {
    wordCount: { type: Number, default: 0 },
    activeTabId: { type: String, default: null },
  },
  setup(props) {
    return () =>
      h("div", { style: { padding: "16px", fontSize: "13px", lineHeight: "1.8" } }, [
        h(
          "p",
          { style: { margin: "0 0 8px", fontSize: "15px", fontWeight: "700" } },
          "当前章节字数",
        ),
        h(
          "p",
          { class: "lore-mod-word-count-value", style: { margin: "0 0 12px", fontSize: "28px" } },
          `${props.wordCount}`,
        ),
        h(
          "p",
          { style: { margin: 0, color: "var(--lore-muted)" } },
          props.activeTabId
            ? `正在统计：${props.activeTabId}`
            : "从目录打开一章后，这里会显示实时字数。",
        ),
      ]);
  },
});

export default defineMod({
  name: "@loreapp/mod-word-count",
  inject: ["slots"],
  apply(ctx) {
    ctx.slots.register({
      name: "statusbar.items",
      id: "word-count",
      order: 50,
      meta: { title: { "zh-CN": "字数目标", en: "Word goal" } },
      value: WordCountStatus,
    });
    ctx.slots.register({
      name: "app.panels",
      id: "word-count",
      order: 50,
      meta: {
        title: { "zh-CN": "字数", en: "Words" },
        icon: "字",
      },
      value: WordCountPanel,
    });
  },
});
