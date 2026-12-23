# ADR-0002: 采用上游 Cordis 4 作为 Mod 运行时

## 背景

Mod 系统需要五样东西：服务容器、依赖注入、带类型的事件、可撤销的注册和热重载。DeepSeek Harness（下文简称 dsh）用 Cordis 做到了“一切皆插件”：插件是带 `inject` 和 `apply(ctx)` 的函数或 Service；服务挂在 `ctx` 上；所有注册通过 `ctx.effect()` 完成，卸载时自动撤销。

我们计划用的是 npm 上游 `cordis`（MIT，最新 `4.0.0-rc.16`，2026-12-20）。它的**事件 API 已更新**：dsh 文档里常见的 `ctx.on / emit / parallel / serial / bail / waterfall` 等全局事件方法在上游已标为废弃；现在推荐在类上通过 `EventEmitter` 和 `EventEmitter.mixin()` 定义事件，分发方法为 `emit`、`emitAsync`（异步并发）、`bail`、`bailAsync`（按序直到返回非空）、`cascade`（带 `next` 的拦截链，即原来的 waterfall）。`ctx.effect` 以及 `inject` / `apply` 的写法没有变。核心包不依赖 Node 内置模块（rc.16 的 `lib` 约 77KB），可以直接在浏览器环境使用。

## 决定

**直接用上游 `cordis@4` 作为 TS 应用层的 Mod 运行时。先在一个独立的一次性验证工程里确认它合用，不合适就自研薄内核。**

1. 从 npm 安装 `cordis`，锁定精确版本；升级要跑回归测试。不使用 dsh 的 `@deepseek-ai/cordis`（带 dsh 补丁，版本也不同）。
2. monorepo 中用 `@loreapp/kernel` 封装接入：创建根 `ctx`、注册宿主服务、挂载内核功能和官方 / 第三方 Mod、管理生命周期和错误处理。业务代码不直接依赖 Cordis 内部实现。
3. Mod 通过 `@loreapp/mod-api` 提供的薄 API 编写，底层由 Cordis 加载和分发；热重载和卸载清理只靠 `ctx.effect` 和注册返回的清理函数。封装方式见 ADR-0008。
4. 不使用 `@cordisjs/include`、`cordis.yml` 这类给 Node 用的配置加载器；WebView 侧的 Mod 加载器按 ADR-0011 实现：扫描已安装 Mod、共享模块对象表 + 工厂注册脚本、启用或禁用。
5. 是否在 `@loreapp/mod-api` 里直接暴露 Cordis 原生事件 API，还是封装一层更简单的事件方法：验证后的决定是封装薄 API，见 ADR-0008。
6. **Cordis 验证（在独立工程里做，不影响主仓库）**（2026-12-22 已通过，报告见 `docs/development/spikes/2026-12-22-cordis.md`）：
   - 在 Vite + Vue 3 里创建 `Context`，注册两个自定义服务，`inject` 顺序正确；
   - 用 `EventEmitter` + `mixin` 定义事件对象，实现一个 `cascade` 拦截（如保存前处理）和一个 `emit` / `emitAsync` 事件；
   - 挂载、卸载、重新挂载一个插件，`ctx.effect` 清理干净；
   - 动态 import 一个本地 ESM Mod，并用一个临时的 slot 实现注册一个 Vue 组件；
   - 确认核心包在 WebView 中正常运行，记录打包体积、类型体验和调试难度。

不通过或明显不合适时，按相同概念自研薄内核，对外 API 不变。

## 理由

- 与 dsh 同一套思路，模型完整，省去从零设计和处理生命周期问题的时间。
- 资料和实例多，AI 协作者容易参照。
- 只要 Mod API 建在自己的 `@loreapp/mod-api` 上，Cordis 只是实现细节，将来可以替换。

## 后果

- 好处：快速得到成熟的服务、依赖、事件和清理机制，热重载和禁用逻辑自然成立。
- 代价：
  - 仍是 rc 版本，API 可能变化（比如全局事件方法刚刚被废弃），需要锁定版本、关注上游变更，并在 `mod-api` 里隔离；dsh 文档里的旧事件名只能当概念参考，写代码以上游类型声明为准。
  - 浏览器端的打包体积和稳定性要在验证中确认。

## 备选方案与否决理由

| 方案                         | 说明                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| 一开始就自研薄内核           | 完全可控，但要自己实现依赖顺序、服务生命周期、事件分发、清理和热重载；若 Cordis 验证不通过，改走此方案 |
| dsh 的 `@deepseek-ai/cordis` | 带补丁，但绑定 dsh 的版本和命名；优先用上游                                                            |
| 其他插件框架 / 自写事件总线  | 缺少“服务 + 依赖注入 + 可撤销副作用 + 分层事件”的完整模型                                              |

## 重评触发条件

验证已通过，按 ADR-0008 采用上游并封装 `@loreapp/mod-api`。重评触发条件：上游停止维护、许可变化，或出现无法锁定的破坏性变更；在 WebView 中的体积、性能或稳定性不可接受。

## 参考

`docs/research/dsh-plugin-design.md`（概念参考）、`docs/architecture/overview.md`、npm `cordis@4.0.0-rc.16` 的类型声明
