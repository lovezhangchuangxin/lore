import { describe, expect, it } from "vitest";

import { Kernel } from "@loreapp/kernel";
import { PUBLIC_SLOTS, type SlotKind, type SlotName } from "@loreapp/mod-api";
import wordCountMod from "@loreapp/mod-word-count";

describe("@loreapp/mod-word-count", () => {
  it("registers a status bar item and a side panel through the public slots", async () => {
    const kernel = new Kernel({ onError: () => undefined });
    const slots = kernel.ctx.slots as unknown as {
      declare(name: SlotName, kind: SlotKind): () => void;
    };
    for (const slot of PUBLIC_SLOTS) {
      slots.declare(slot.name, slot.kind);
    }
    await kernel.loadMod(wordCountMod as never, { official: true });

    const statusItems = kernel.ctx.slots.snapshot("statusbar.items");
    const panels = kernel.ctx.slots.snapshot("app.panels");
    expect(statusItems.map((entry) => entry.id)).toEqual(["word-count"]);
    expect(statusItems[0]?.owner).toBe("@loreapp/mod-word-count");
    expect(panels.map((entry) => entry.id)).toEqual(["word-count"]);
    expect(panels[0]?.meta).toMatchObject({ icon: "字" });

    await kernel.unloadMod("@loreapp/mod-word-count");
    expect(kernel.ctx.slots.snapshot("statusbar.items")).toHaveLength(0);
    expect(kernel.ctx.slots.snapshot("app.panels")).toHaveLength(0);
    await kernel.dispose();
  });
});
