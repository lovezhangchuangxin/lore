import { describe, expect, it } from "vitest";

import { CommandError, defineMod } from "../index";

describe("command contracts", () => {
  it("is a compile-time contract test for injected command methods", () => {
    const mod = defineMod({
      name: "command-mod",
      inject: ["commands"],
      apply(ctx) {
        const dispose = ctx.commands.register({
          id: "cmd.greet",
          title: { "zh-CN": "问候" },
          description: { "zh-CN": "打招呼" },
          run: (name: string) => `hello ${name}`,
        });
        ctx.commands.has("cmd.greet");
        ctx.commands.get("cmd.greet");
        ctx.commands.list();
        void ctx.commands.execute<string>("cmd.greet", "lore");
        void ctx.commands.run<string>("cmd.greet", "lore");
        dispose();
        ctx.commands.unregister("cmd.greet");
      },
    });
    expect(mod.inject).toEqual(["commands"]);

    const missingInject = defineMod({
      name: "missing-command-inject",
      apply(ctx) {
        // @ts-expect-error commands must be declared in inject before use
        return ctx.commands;
      },
    });
    void missingInject;
  });

  it("constructs structured command errors", () => {
    const error = new CommandError("duplicate-command", "cmd.greet", "already registered");
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "CommandError",
      code: "duplicate-command",
      commandId: "cmd.greet",
      message: "already registered",
    });
  });
});
