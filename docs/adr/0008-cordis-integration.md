# ADR-0008: Cordis 验证结论与 Mod API 封装

## 背景

`cordis@4.0.0-rc.16` 已在 Chromium / WebKit / Node 验证通过（见 [验证报告](../development/spikes/2026-12-22-cordis.md)），核心包无 Node 内置模块依赖，可直接用于 WebView。

## 决定

### 1. 采用上游 Cordis

- 使用 npm 上游 `cordis@4.0.0-rc.16`，在 `@loreapp/kernel` 锁定精确版本；不自研薄内核，也不使用 dsh 补丁版。
- 升级 Cordis 单独提 PR，先跑 monorepo 回归测试。

### 2. `@loreapp/kernel` 集成规则

- 用 `ctx.use()` 挂载 Mod（不用已弃用的 `ctx.plugin()`），用 `fiber.settle()` 检查状态；`PENDING` / `FAILED` 立即清理并上报。
- 监听 `ctx[Context.components]` 的 `error` 事件，统一记录加载、运行时、清理错误；错误报告带 Mod ID、fiber 名称和组件名。
- 热重载卸载旧 fiber 后按新 revision 重新加载，依赖 `ctx.effect` 清理注册。
- 使用 `keepNames` 保留 Mod / 组件名称。

### 3. `@loreapp/mod-api` 薄封装

- Mod 作者通过 `@loreapp/mod-api` 的 `defineMod`、schema、slot 类型编写，不直接依赖 Cordis 的 `EventEmitter`、`Fiber`、`symbols` 或实验 API。
- `Service` 子类使用 TS `private`，不用 JS `#private`。
- 计划补充 `defineEvents()` 与监听器异常隔离；当前已完成事件 API 之前的 slot / editor 基础服务。

### 4. 共享模块与构建预设

- 共享模块清单：`vue`、`cordis`、`@loreapp/mod-api`、`@codemirror/state`、`@codemirror/view`、`@codemirror/language`。
- 宿主以对象表提供唯一实例，仓库统一使用 `@loreapp/mod-build` 构建预设；具体加载、传输与 CSP 方案见 [ADR-0011](0011-mod-module-system.md)。
- slot 核心向渲染层发布不可变快照，条目记录注册方，Vue 组件错误按注册方归属到 Mod。

### 5. 浏览器基线

Cordis 使用 `Promise.withResolvers`（ES2024）：要求 Android System WebView 119+、macOS / iOS WKWebView（Safari）17.4+。

## 参考

- [ADR-0002](0002-use-cordis.md)、[ADR-0011](0011-mod-module-system.md)
- [architecture/mod-system.md](../architecture/mod-system.md)、[docs/mods/README.md](../mods/README.md)
