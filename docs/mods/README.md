# 写给 Mod 作者

给 Lore 写 Mod、发布 Mod、制作整合包。教程会在 API 定稿后补齐；现在可以先看 [ADR-0002](../adr/0002-use-cordis.md)、[ADR-0003](../adr/0003-full-trust-mods.md)、[ADR-0004](../adr/0004-mod-naming-and-modpacks.md) 和 [术语表](../product/glossary.md)。

## 30 秒了解

- **Mod 是什么**：一个 npm 包，入口是 ESM 模块，经 `@loreapp/mod-api` 编写并由宿主 Mod 运行时加载。它运行在应用内，可以加功能，也可以改界面、编辑器和主题。
- **没有 Mod 沙箱**：Mod 是可信代码；风险靠官方 / 认证 / 社区三档标签、签名和安装时的说明来管理。
- **热重载**：开发时改代码立即生效。所有注册都用 `ctx.effect` 等可撤销方式，不用手写清理。
- **官方 Mod 与第三方用同一套 API**：`@loreapp/mod-*` 只是保留的包名。

## 最小例子

示例只示意形状，字段和 API 以 `@loreapp/mod-api` 的 schema 与类型为准。

```ts
// src/index.ts
import { defineMod } from "@loreapp/mod-api";
import HelloStatus from "./HelloStatus.vue";

export default defineMod({
  name: "hello-mod",
  inject: ["commands", "slots", "notifications"],
  apply(ctx) {
    ctx.effect(() =>
      ctx.commands.register({
        id: "hello.say",
        title: "打个招呼",
        run: () => ctx.notifications.show("你好，Lore！"),
      }),
    );

    // slots.inject 自带清理，不必再包 ctx.effect
    ctx.slots.inject("statusbar.right", () =>
      ctx.slots.register({ name: "statusbar.right", id: "hello" }, HelloStatus),
    );
  },
});
```

```jsonc
// package.json（节选）
{
  "name": "hello-mod",
  "version": "0.1.0",
  "type": "module",
  "exports": { ".": "./dist/index.js" },
  "lore": {
    "mod": {
      "displayName": { "zh-CN": "你好 Mod", "en": "Hello Mod" },
      "description": { "zh-CN": "在状态栏显示 Hello。", "en": "Shows Hello in the status bar." },
      "engines": { "lore": "^0.1.0" },
      "platforms": ["macos", "windows", "android", "ios", "linux"],
      "permissions": ["ui:slots", "commands", "notifications"],
      "external": ["vue"], // 由应用提供的共享依赖，不打进 Mod 包
    },
  },
}
```

## 文档

Mod 清单、整合包和 slot 的字段会定义在 `@loreapp/mod-api` 的 schema 和类型中，并由代码生成 JSON Schema 与接口参考（`@loreapp/mod-api` 建立后提供）。

计划中的教程：

| 文档                   | 内容                                     | 状态 |
| ---------------------- | ---------------------------------------- | ---- |
| `getting-started.md`   | 环境、脚手架、调试与热重载               | 待写 |
| `your-first-mod.md`    | 从零写一个字数目标 Mod                   | 待写 |
| `ui-slots.md`          | 加面板、包裹现有界面、换主题             | 待写 |
| `editor-extensions.md` | 编辑器扩展、装饰、输入法注意事项         | 待写 |
| `publish-and-trust.md` | 打包、签名、上架、认证审核、版本范围写法 | 待写 |
| `modpacks.md`          | 制作和发布整合包                         | 待写 |
| `ai-tools.md`          | 注册 AI 工具和模型、接入自动化           | 待写 |

## 三条规则

1. **所有注册都要能撤销**：用 `ctx.effect()`、`ctx.slots.inject()` 等可撤销方式，不要留下清不掉的副作用；事件注册使用 `mod-api` 封装的事件 API（见 ADR-0008）。
2. **通过宿主提供的服务操作**：编辑器用 `ctx.editor`，文档用 `ctx.documents`，文件用 `ctx.vault`。直接改 DOM 会破坏输入法和热重载。
3. **输入法组字期间编辑器装饰会暂停更新**：不要让关键逻辑依赖“每次击键都立刻刷新”。
