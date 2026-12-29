import { it, expect, vi } from "vitest";
import { Kernel } from "../kernel";

it("社区来源卸载后中止调用，原版模式与热重载不会重复注册", async () => {
  const kernel = new Kernel();
  const changed = vi.fn();
  const stop = kernel.search.subscribe(changed);
  let aborted = false;
  await kernel.loadMod({
    name: "aliases",
    inject: ["search"],
    apply(ctx) {
      ctx.search.registerSource({
        id: "aliases",
        title: { "zh-CN": "别名" },
        run(_term, signal) {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
          return new Promise(() => {});
        },
      });
    },
  });
  expect(kernel.search.list()).toEqual([{ id: "aliases", title: "别名" }]);
  const pending = kernel.search.suggest("aliases", "铜铃", new AbortController().signal);
  await kernel.setVanilla(true);
  expect(aborted).toBe(true);
  expect(await pending).toEqual([]);
  expect(kernel.search.list()).toEqual([]);
  await kernel.setVanilla(false);
  await kernel.reloadMod("aliases");
  expect(kernel.search.list()).toHaveLength(1);
  await kernel.unloadMod("aliases");
  expect(kernel.search.list()).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(6);
  stop();
  await kernel.dispose();
});

it("错误归属来源 Mod，其他来源与内置服务仍然可用", async () => {
  const reports = vi.fn();
  const kernel = new Kernel({ onError: reports });
  await kernel.loadMod({
    name: "bad-source",
    inject: ["search"],
    apply(ctx) {
      ctx.search.registerSource({
        id: "bad",
        title: { en: "Bad" },
        run() {
          throw new Error("provider");
        },
      });
    },
  });
  const stop = kernel.ctx.search.registerSource({ id: "ok", title: { en: "Good" }, run: () => [] });
  const signal = new AbortController().signal;
  await expect(kernel.search.suggest("bad", "a", signal)).rejects.toThrow("扩展搜索失败");
  expect(reports).toHaveBeenCalledWith(
    expect.objectContaining({ modId: "bad-source", event: "search.source" }),
  );
  await expect(kernel.search.suggest("ok", "a", signal)).resolves.toEqual([]);
  expect(await kernel.ctx.navigation.open("missing.md")).toBe(false);
  await expect(kernel.ctx.search.query("a")).rejects.toThrow("尚未连接工作台");
  stop();
  await kernel.dispose();
});
