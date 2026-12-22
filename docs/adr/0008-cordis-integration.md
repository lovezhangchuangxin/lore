# ADR-0008: Cordis 验证结论与 Mod API 封装

## 背景

ADR-0002 决定先验证上游 `cordis@4`，再决定直接用还是自研薄内核。2026-12-22 的独立临时工程验证已通过，报告见 `docs/development/spikes/2026-12-22-cordis.md`：Chromium 159 与 WebKit 27.2 各 96 项、Node 92 项通过（另有 3 项按环境跳过），`cordis` 压缩后约 12.7 KB（gzip），无 Node 内置模块依赖。

验证也暴露了接入时需要处理的问题：`ctx.plugin()` 已弃用，挂载改用 `ctx.use()`；错误不监听会悄悄丢失；Mod 监听器抛错会影响宿主调用；Mod 不能自带 Vue；Chromium / WebKit 的少量行为差异；`EventEmitter.mixin()` 类型需要手工补。该决定记录如何接入上游，以及 `@loreapp/mod-api` 和构建层要封什么。

## 决定

### 1. 采用上游版本并锁精确版本

- 使用 npm 上游 `cordis@4.0.0-rc.16`，在 `@loreapp/kernel` 依赖中锁定精确版本，不自研薄内核，也不使用 dsh 的补丁版。
- 升级 Cordis 版本单独提 PR，并把验证工程里的场景转成 monorepo 回归测试后再升。

### 2. `@loreapp/kernel` 的集成规则

- 挂载 Mod 用 `ctx.use()`，不用已弃用的 `ctx.plugin()`；挂载结果是 `Fiber`，加载器用 `fiber.settle()` 检查状态，拒绝 `PENDING` / `FAILED` 并清理，不留 fiber。
- 必须监听 `ctx[Context.components]` 的 `error` 事件，记录并展示所有加载、监听器、清理错误，不能只依赖控制台。
- 隔离 Mod 监听器的异常；事件分发要约定 `cascade` 的短路、抛错语义，一个坏 Mod 不能拖垮宿主流程。
- 错误上报自带 Mod ID、fiber 名称和组件名，不依赖 WebKit 里不完整的错误栈拼接。
- 热重载通过给模块 URL 加 revision 查询串得到新模块实例，再依赖 Cordis 的依赖级联完成重载。
- 使用 `keepNames` 保留 Mod / 组件名称；统一构建预设开启 sourcemap。

### 3. `@loreapp/mod-api` 封装一层薄 API

- Mod 作者通过 `@loreapp/mod-api` 编写，不直接把 Cordis 的 `EventEmitter`、`Fiber`、`symbols` 和大量 `@experimental` / `@hidden` 成员暴露出去。
- 提供 `defineMod({ inject, apply })` 之类的辅助，把 `inject` 和 `apply(ctx)` 的类型绑定；提供服务定义、`defineEvents()` 等辅助，收敛 `EventEmitter.mixin()` 的类型样板。
- `Service` 子类用 TS `private`，不用 JS `#private`（经 Proxy 调用会失败）。
- Mod 底层仍由 Cordis 加载；将来替换实现时，Mod 不直接依赖 Cordis 内部细节。

### 4. 共享模块与构建预设

扩展共享模块表，由宿主通过 import map 提供唯一实例，Mod 构建时标为 external：

| 模块                                                            | 说明                                                        |
| --------------------------------------------------------------- | ----------------------------------------------------------- |
| `vue`                                                           | Vue 3 运行时；Mod 不得自带第二份 Vue                        |
| `cordis`                                                        | 宿主运行时；Mod 通过 `mod-api` 间接使用，不直接依赖内部符号 |
| `@loreapp/mod-api`                                              | Mod API 和类型                                              |
| `@codemirror/state`、`@codemirror/view`、`@codemirror/language` | 编辑器扩展共用同一份 CM6 实例                               |

- 仓库提供统一的 Mod 构建预设，负责 shared external、`keepNames`、sourcemap 和产物校验；Mod 不各自配置。
- slot 核心向渲染层发布不可变快照，条目记录注册方，Vue 组件错误按注册方归属到 Mod。

### 5. 浏览器基线

Cordis 用到 `Promise.withResolvers`（ES2024）：要求 Android System WebView 119+，macOS / iOS 的 WKWebView（Safari）17.4+。低于基线的环境提示升级 WebView，不承诺完整运行 Mod 运行时。

### 6. 暂未覆盖，接入 Tauri 时补验

- Tauri 壳里的 import map + CSP、Mod 文件的提供方式（asset / 自定义协议 / Blob URL）、Android 真机 WebView 版本；
- 开发模式下共享模块表；
- 完整的热重载流水线（文件监听、重建、revision 缓存）；
- 多 Mod 压力和内存测量。

## 理由

- 真实引擎验证通过，再自研薄内核没有收益；上游核心小、浏览器可用、类型体验足够。
- 封装层隔离 Cordis rc 版本的不稳定 API，同时保留直接使用 Cordis 的能力和调试入口。
- 共享模块和统一构建预设避免多份 Vue / Cordis 导致的“渲染一次不更新”等隐蔽问题。

## 后果

- 好处：Mod 运行时可以直接动工；API 边界、错误处理和构建方式有验证依据；后续替换实现的成本下降。
- 代价：要维护 `mod-api` 封装层、共享模块表和构建预设；Cordis 仍是 rc 版本，升级需要跑回归；低于 WebView 119 / 17.4 的设备不能完整支持。

## 备选方案与否决理由

| 方案                                    | 否决理由                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------- |
| 自研薄内核                              | 验证已通过，上游足够好用，自研只会增加维护面                                      |
| 直接把 Cordis 原生 API 交给 Mod 作者    | 会绑定 rc 版本的实验 API、`EventEmitter.mixin` 类型样板和内部错误语义，后续难升级 |
| 让每个 Mod 自带 Vue / Cordis            | 实测响应式实例会断开，UI 不再更新，产物体积也明显变大                             |
| 只支持浏览器新基线外的旧 WebView 兼容层 | 成本高，当前目标平台的最低版本可以覆盖 119+ / 17.4+                               |

## 重评触发条件

上游发布稳定版且有不兼容变更；Cordis 在真实 Tauri WebView（尤其 Android）中暴露无法绕过的问题；Mod 作者需要直接依赖 Cordis 内部能力且封装层无法满足。届时新写 ADR。

## 参考

`docs/development/spikes/2026-12-22-cordis.md`、`docs/adr/0002-use-cordis.md`、`docs/architecture/monorepo.md`、`docs/mods/README.md`
