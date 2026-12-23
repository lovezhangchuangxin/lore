import { describe, expect, it } from "vitest";

import { SlotError, SlotRegistry } from "../index";

declare module "../index" {
  interface SlotMap {
    "test.single": { kind: "single"; props: { label: string } };
    "test.list": { kind: "list"; props: { label: string } };
    "test.keyed": { kind: "keyed"; props: { label: string } };
    "test.chain": { kind: "chain"; props: { label: string } };
    "test.hoc": { kind: "hoc"; props: { label: string } };
  }
}

function setup(): SlotRegistry {
  const registry = new SlotRegistry();
  registry.declare("test.single", "single");
  registry.declare("test.list", "list");
  registry.declare("test.keyed", "keyed");
  registry.declare("test.chain", "chain");
  registry.declare("test.hoc", "hoc");
  return registry;
}

describe("SlotRegistry", () => {
  it("rejects registrations for undeclared slots", () => {
    const registry = new SlotRegistry();
    expect(() => registry.register({ name: "test.list", id: "a", value: "x" })).toThrowError(
      SlotError,
    );
    try {
      registry.register({ name: "test.list", id: "a", value: "x" });
    } catch (error) {
      expect(error).toBeInstanceOf(SlotError);
      expect((error as SlotError).code).toBe("unknown-slot");
    }
  });

  it("sorts list entries by order and registration sequence", () => {
    const registry = setup();
    registry.register({ name: "test.list", id: "late", order: 10, value: "late" });
    registry.register({ name: "test.list", id: "early", order: -5, value: "early" });
    registry.register({ name: "test.list", id: "tie", order: 10, value: "tie" });
    registry.register({ name: "test.list", id: "default", value: "default" });

    expect(registry.snapshot("test.list").map((entry) => entry.id)).toEqual([
      "early",
      "default",
      "late",
      "tie",
    ]);
  });

  it("enforces unique ids and a single entry per single slot", () => {
    const registry = setup();
    const dispose = registry.register({ name: "test.single", value: "first" });
    expect(registry.snapshot("test.single")).toHaveLength(1);
    expect(() => registry.register({ name: "test.single", value: "second" })).toThrowError(
      /already registered/,
    );
    dispose();
    registry.register({ name: "test.single", value: "replacement" });
    expect(registry.snapshot("test.single")[0]?.value).toBe("replacement");

    registry.register({ name: "test.list", id: "a", value: 1 });
    expect(() => registry.register({ name: "test.list", id: "a", value: 2 })).toThrowError(
      /already registered/,
    );
  });

  it("requires ids for non-single kinds", () => {
    const registry = setup();
    expect(() => registry.register({ name: "test.list", value: "x" })).toThrowError(/non-empty id/);
    expect(() => registry.register({ name: "test.keyed", id: "", value: "x" })).toThrowError(
      /non-empty id/,
    );
  });

  it("publishes frozen snapshots and notifies subscribers on change", () => {
    const registry = setup();
    let calls = 0;
    const unsubscribe = registry.subscribe(() => {
      calls += 1;
    });
    const before = registry.snapshot("test.list");
    expect(Object.isFrozen(before)).toBe(true);

    const dispose = registry.register({ name: "test.list", id: "a", value: 1 });
    const after = registry.snapshot("test.list");
    expect(calls).toBe(1);
    expect(before).toHaveLength(0);
    expect(after).toHaveLength(1);
    expect(Object.isFrozen(after)).toBe(true);
    expect(Object.isFrozen(after[0])).toBe(true);

    dispose();
    dispose();
    expect(calls).toBe(2);
    expect(registry.snapshot("test.list")).toHaveLength(0);

    unsubscribe();
    registry.register({ name: "test.list", id: "b", value: 2 });
    expect(calls).toBe(2);
  });

  it("removes entries when the declaring slot is undeclared", () => {
    const registry = new SlotRegistry();
    const undeclare = registry.declare("test.list", "list");
    const dispose = registry.register({ name: "test.list", id: "a", value: 1 });
    undeclare();
    expect(registry.isDeclared("test.list")).toBe(false);
    expect(registry.snapshot("test.list")).toHaveLength(0);
    expect(() => registry.register({ name: "test.list", id: "b", value: 2 })).toThrowError(
      /not declared/,
    );
    dispose();
  });

  it("runs chain transforms in order and isolates keyed ids", () => {
    const registry = setup();
    registry.register({
      name: "test.chain",
      id: "b",
      order: 2,
      value: (value: unknown) => `${String(value)}-b`,
    });
    registry.register({
      name: "test.chain",
      id: "a",
      order: 1,
      value: (value: unknown) => `${String(value)}-a`,
    });
    expect(registry.applyChain("test.chain", "start")).toBe("start-a-b");
    expect(() => registry.applyChain("test.list", "start")).toThrowError(/not a declared chain/);

    registry.register({ name: "test.keyed", id: "stats", value: "StatsPanel" });
    registry.register({ name: "test.keyed", id: "assistant", value: "AssistantPanel" });
    expect(registry.snapshot("test.keyed").map((entry) => entry.id)).toEqual([
      "stats",
      "assistant",
    ]);
  });

  it("records owner and applies hoc order deterministically", () => {
    const registry = setup();
    registry.register({ name: "test.hoc", id: "inner", order: 2, owner: "mod-a", value: "B" });
    registry.register({ name: "test.hoc", id: "outer", order: 1, owner: "mod-b", value: "A" });
    const entries = registry.snapshot("test.hoc");
    expect(entries.map((entry) => `${entry.id}:${entry.kind}:${entry.owner}`)).toEqual([
      "outer:hoc:mod-b",
      "inner:hoc:mod-a",
    ]);
  });

  it("rejects unknown slot kinds and extra single entries with custom ids", () => {
    const registry = setup();
    expect(() =>
      (registry.declare as (name: string, kind: string) => () => void)("test.single", "list"),
    ).toThrowError(/already declared/);
    expect(() =>
      (registry.declare as (name: string, kind: string) => () => void)("test.kind", "bogus"),
    ).toThrowError(/unknown slot kind/);

    registry.register({ name: "test.single", id: "first", value: "one" });
    expect(() =>
      registry.register({ name: "test.single", id: "second", value: "two" }),
    ).toThrowError(/already registered/);
  });

  it("validates chain entries at registration and attributes runtime failures", () => {
    const registry = setup();
    expect(() =>
      registry.register({ name: "test.chain", id: "bad", value: "not-callable" }),
    ).toThrowError(/must be callable/);
    registry.register({
      name: "test.chain",
      id: "boom",
      owner: "mod-chain",
      value: () => {
        throw new Error("transform failed");
      },
    });
    expect(() => registry.applyChain("test.chain", "start")).toThrowError(
      /test.chain#boom \(owner=mod-chain\): transform failed/,
    );
    const empty = setup();
    expect(empty.applyChain("test.chain", "unchanged")).toBe("unchanged");
  });
});
