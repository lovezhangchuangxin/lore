import { defineMod } from "@loreapp/mod-api";

import { createPreviewPanel } from "./panel";
import { STYLES } from "./styles";

export default defineMod({
  name: "@loreapp/mod-preview",
  inject: ["slots", "editor"],
  apply(ctx) {
    // The artifact is a script without a stylesheet: bring one, and take it away on unload.
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLES;
      document.head.append(style);
      return () => style.remove();
    }, "preview.styles()");

    ctx.slots.register({
      name: "app.panels",
      id: "phone-preview",
      order: 60,
      meta: { title: { "zh-CN": "预览", en: "Preview" }, icon: "smartphone" },
      value: createPreviewPanel(ctx.editor),
    });
  },
});
