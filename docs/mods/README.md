# 写给 Mod 作者

给 Lore 写 Mod、发布 Mod、制作整合包。教程会在 API 定稿后补齐；现在可以先看 [ADR-0002](../adr/0002-use-cordis.md)、[ADR-0003](../adr/0003-full-trust-mods.md)、[ADR-0004](../adr/0004-mod-naming-and-modpacks.md)、[ADR-0011](../adr/0011-mod-module-system.md) 和 [术语表](../product/glossary.md)。

## 30 秒了解

- **Mod 是什么**：一个 npm 包。作者写标准 TypeScript / ESM，用 `@loreapp/mod-build` 编译为注册脚本 + CJS 工厂（`globalThis.__LORE_MOD_LOADER__.register(...)`）；共享模块（`vue`、`@loreapp/mod-api` 等）通过 `require(...)` 使用宿主提供的唯一实例，其余依赖打入产物。Mod 运行在应用内，可扩展功能、界面、编辑器或主题。
- **没有 Mod 沙箱**：Mod 是可信代码；风险靠官方 / 认证 / 社区标签、签名和安装说明管理。
- **热重载**：开发时重建 `dist/` 立即生效；所有注册都用 `ctx.effect` 等可撤销方式。
- **官方与第三方同构**：使用同一套 API 和产物格式；`@loreapp/mod-*` 只是保留的包名。

## 最小例子

示例只示意形状，字段和 API 以 `@loreapp/mod-api` 的 schema 与类型为准。

```ts
// src/index.ts
import { defineMod } from "@loreapp/mod-api";
import HelloStatus from "./HelloStatus.vue";

export default defineMod({
  name: "hello-mod",
  inject: ["slots"],
  apply(ctx) {
    // 注册挂在 Mod 自己的 fiber 上，禁用或热重载时自动清理
    ctx.slots.register({
      name: "statusbar.items",
      id: "hello",
      meta: { title: { "zh-CN": "你好 Mod", en: "Hello Mod" } },
      value: HelloStatus,
    });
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
      "external": ["vue"], // 由宿主共享模块表提供的依赖，不打进 Mod 包
    },
  },
}
```

用 `@loreapp/mod-build` 的 `createModConfig()` 构建，产物是 `dist/index.js` 注册脚本（CSS / 资源注入随后续能力补齐）；`exports` 指向构建产物。共享模块只支持宿主表中的精确模块名（`vue`、`cordis`、`@loreapp/mod-api`、`@codemirror/state`、`@codemirror/view`、`@codemirror/language`），子路径导入会在构建期报错。

## 文档

Mod 清单、整合包、面板元数据、公开 slot 定义与命令 / 事件类型在 `@loreapp/mod-api` 的 schema 和类型中，`getJsonSchemas()` 可生成 JSON Schema；完整接口参考与教程待 API 定稿后补齐。`commands` 服务、`defineEvents` 事件辅助与监听器隔离已可用；事件对象由宿主 Service 暴露并经 `ctx.<service>.events` 访问，监听器才会随当前 Mod 的 fiber 清理。示例里只使用当前已有的 `slots`。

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
