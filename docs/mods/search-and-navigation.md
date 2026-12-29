# 搜索与导航

用宿主服务查询当前书库、核对命中、打开原文。无需自己遍历目录或维护第二份全文缓存。内置搜索与「查前文」的范围见[产品说明](../product/features/search.md)，调用契约见 [search.ts](../../packages/mod-api/src/search.ts)。

## 给道具增加别名

假设作者习惯在笔记里写「小铃」，正文写的是「铜铃」。下面的 Mod 贡献一个可选来源，并提供一条从当前章节回看上次提到铜铃的命令。清单的 `lore.mod.permissions` 声明 `["search", "navigation", "commands"]`。权限用于安装告知，`inject` 声明实际依赖。打包方式见 [Mod 入口](README.md)。

```ts
import { defineMod } from "@loreapp/mod-api";

export default defineMod({
  name: "story-bell",
  inject: ["search", "navigation", "commands"],
  apply(ctx) {
    ctx.search.registerSource({
      id: "story-bell/alias",
      title: { "zh-CN": "道具别名" },
      async run(input, signal) {
        if (input !== "小铃") return [];
        const page = await ctx.search.query("铜铃", { kind: "chapter", signal });
        return page.groups.flatMap(({ hits }) => {
          const match = hits[0];
          return match ? [{ label: "小铃 · 铜铃", match }] : [];
        });
      },
    });
    ctx.commands.register({
      id: "story-bell/previous",
      async run() {
        const page = await ctx.search.query("铜铃", { scope: "earlier" });
        const match = page.groups[0]?.hits[0];
        if (page.incomplete || !match) return false;
        return ctx.navigation.reveal(match);
      },
    });
  },
});
```

在「搜索内容」中选择「道具别名」，输入「小铃」。示例只取全库首批匹配章节各自的第一处。需要保证「最近一次」准确时，像上面的命令一样先检查 `incomplete`，有读取失败就无法确认最近一次。可在已打开的章节中用 `ctx.commands.execute("story-bell/previous")` 调用命令。

## 范围、分页与定位

- 默认查询全库的排版文字。`scope: "book"` 限当前书，`scope: "earlier"` 要求当前页面是章节，从光标或选区较小一端向前查正文。计数和片段也截在起点。每次调用重新取起点，定位以后再查会从新的位置开始。
- 查询按文件分组。`total` 和 `fileCount` 是整个查询的计数。下一页的 `skipFiles` 加上已读的分组数。要继续读某篇，用同一范围和词，指定 `path`，把 `skipHits` 设为该文件已读命中数。翻页期间若书稿或范围发生变化，应从头查询。
- 文件读取失败时仍可查看部分结果。未打开书库、范围不可用、取消或会话过期时查询可能拒绝。把来源收到的 `AbortSignal` 传给查询，并在自己的耗时操作中响应取消。只在用户选择该来源后执行 `run`，内置查前文不混入扩展结果。来源 ID 在宿主内唯一，卸载、重载、进入原版模式会撤销注册并取消在途来源请求。
- `reveal` 接受宿主给出的原始命中对象。不要克隆、序列化或根据片段自己计算偏移。对象绑定当前书库、目录树和文字版本。返回 `false` 时重新查询，避免回退到同名文件。`open` 按当前书库内的相对路径打开已知文件。`back`、`forward` 和 `returnToOrigin` 共用宿主历史。
- 搜索会读到已确认但尚未保存的文字。避免在日志、设置或外部服务中记录查询、片段和完整路径。临时导航不会撤销途中做出的编辑。
