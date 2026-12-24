import { defineComponent, h, shallowRef } from "vue";

import { defineMod } from "@loreapp/mod-api";

export default defineMod({
  name: "@loreapp/mod-word-count",
  inject: ["slots", "documents"],
  apply(ctx) {
    // Document data comes from the kernel service, not from slot props: the
    // shell only tells a slot which tab is on screen (ADR-0012).
    const state = shallowRef({ wordCount: 0, activeTabId: null as string | null });
    const sync = (id: string | null): void => {
      const tab = id === null ? undefined : ctx.documents.snapshot().tabs.find((t) => t.id === id);
      state.value = { wordCount: tab?.wordCount ?? 0, activeTabId: id };
    };
    ctx.documents.events.on("activate", sync);
    ctx.documents.events.on("change", (id) => {
      if (id === ctx.documents.getActiveId()) {
        sync(id);
      }
    });
    sync(ctx.documents.getActiveId());

    const WordCountStatus = defineComponent({
      name: "WordCountStatus",
      props: {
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
            props.tabId ? `目标 · ${state.value.wordCount} 字` : "目标 · 未打开章节",
          );
      },
    });

    const WordCountPanel = defineComponent({
      name: "WordCountPanel",
      setup() {
        return () =>
          h("div", { style: { padding: "16px", fontSize: "13px", lineHeight: "1.8" } }, [
            h(
              "p",
              { style: { margin: "0 0 8px", fontSize: "15px", fontWeight: "700" } },
              "当前章节字数",
            ),
            h(
              "p",
              {
                class: "lore-mod-word-count-value",
                style: { margin: "0 0 12px", fontSize: "28px" },
              },
              `${state.value.wordCount}`,
            ),
            h(
              "p",
              { style: { margin: 0, color: "var(--lore-muted)" } },
              state.value.activeTabId
                ? `正在统计：${state.value.activeTabId}`
                : "从目录打开一章后，这里会显示实时字数。",
            ),
          ]);
      },
    });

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
        icon: "type",
      },
      value: WordCountPanel,
    });
  },
});
