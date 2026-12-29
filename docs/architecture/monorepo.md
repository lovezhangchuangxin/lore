# 仓库结构

npm 包使用 `@loreapp` 组织。以下目录按职责排列，标注“规划”的包尚未创建。各包内部结构见[开发约定](../development/conventions.md#当前布局)，工具链选型见 [ADR-0009](../adr/0009-scaffold-toolchain.md)。

## 目录

```
lore/
├── apps/
│   └── app/                    @loreapp/app（私有）— Tauri 2 应用
│       ├── src/                Vue 3 界面层入口
│       └── src-tauri/          Tauri 配置、命令、移动工程（薄壳）
├── packages/
│   ├── kernel/                 @loreapp/kernel — Mod 运行时：Cordis 接入、服务、生命周期、热重载
│   ├── mod-api/                @loreapp/mod-api — Mod 作者用的类型、辅助函数、schema（清单、整合包、slot）
│   ├── ui-slots/               @loreapp/ui-slots — 不依赖框架的 slot 核心
│   ├── ui-renderer-vue/        @loreapp/ui-renderer-vue — slot 的 Vue 3 渲染层
│   ├── ui/                     @loreapp/ui — 界面外壳、组件、设计变量、主题、图标与运行时装配
│   ├── mod-build/              @loreapp/mod-build — 统一的 Mod 构建预设（tsdown）
│   ├── editor-kernel/          @loreapp/editor-kernel — CM6 封装（纯 TS；写作视图单实例 + 每文档 EditorState，章节 / 普通文档视图；另可建只读镜像）
│   ├── reading/                @loreapp/reading — 分页与书库外文件阅读（规划，现有正文由 editor-kernel 直接读写）
│   ├── host/                   @loreapp/host — HostBridge；唯一引用 Tauri API 的包
│   └── i18n/                   @loreapp/i18n — 多语言（规划）
├── mods/                       官方 Mod（@loreapp/mod-*），和第三方用同一套清单与构建；已有 word-count、dialogue、preview
├── crates/
│   ├── lore-core/              文件路径、md / txt 编解码、原子写与 IPC 回执
│   ├── lore-vault/             书库扫描、导入、文件操作、恢复日志、文件监听、冲突处理
│   ├── lore-mods/              官方 Mod 构建输入、只读列表与入口读取
│   ├── lore-index/             按书库隔离的 SQLite 缓存与排版文字检索
│   ├── lore-automation/        自动化总线、网关、权限、审计、MCP 核心逻辑（规划）
│   └── lore-cli/               `lore` 与 `lore mcp` 命令（规划）
├── e2e/                        Playwright 界面流程测试（模拟 Tauri IPC）
├── docs/                       见 docs/README.md
├── scripts/  tools/
├── package.json  pnpm-workspace.yaml  Cargo.toml  tsconfig.base.json
```

`src-tauri` 按 Tauri 约定放在 `apps/app/` 下，只做命令声明、状态装配和平台配置；逻辑放在 `crates/*`。规划中的 `lore` 命令行只提供 Rust 二进制 `crates/lore-cli`，不发 npm 包。

## 依赖规则

| 规则                                                                                                                                                                                                             | 原因                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 只有 `@loreapp/host` 可以引用 `@tauri-apps/api` 和 Tauri 插件                                                                                                                                                    | 界面层与 Tauri 解耦，方便测试和以后替换                                   |
| `editor-kernel` 只依赖 `@codemirror/*`、`@lezer/common`、`@lezer/markdown`、`entities` 与 `mod-api` 类型                                                                                                         | 章节逐行解析，普通文档使用 Markdown 语法树，两者都可脱离 Vue 与 host 测试 |
| `ui` 和 `apps/app/src` 通过 `editor-kernel` 操作编辑器，不直接引用 `@codemirror/*` 或 `@lezer/*`                                                                                                                 | 编辑器视图和状态由纯 TS 内核持有                                          |
| `ui-slots` 不依赖任何框架；Vue 相关只在 `ui-renderer-vue`                                                                                                                                                        | 核心可测试，渲染层可替换                                                  |
| `mod-api` 只放 schema、类型与薄辅助，不依赖 Vue、host、kernel、ui；`editor` 契约只用 `import type` 引 `@codemirror/state` / `@codemirror/view`（它们本就是共享模块）                                             | Mod 作者的最小公开面，内核作为实现细节                                    |
| `kernel` 不直接引用 Vue、Vue 组件、host、ui、ui-renderer-vue、editor-kernel，界面通过服务和事件与内核交互；也不引用 `@codemirror/*`——CodeMirror 视图在 `editor-kernel`，`kernel` 只经 `EditorBackend` 接口驱动它 | 内核管生命周期和状态，Vue 管渲染                                          |
| `ui-renderer-vue` 只依赖 `vue` 与 `ui-slots`，不引用 host / kernel / 编辑器内核                                                                                                                                  | 渲染层保持可替换、可单测                                                  |
| 官方 Mod 只引用 `mod-api` 及共享的 `vue`、`@codemirror/state`、`@codemirror/view`、`@codemirror/language`。通过 `mod-api` 使用 Cordis，构建配置可引用 `mod-build`                                                | 与第三方用同一套 API，避免多份 Vue / Cordis 导致响应式或生命周期异常      |
| `lore-core`、`lore-vault`、`lore-index`、`lore-automation` 不依赖 `tauri`                                                                                                                                        | 可被 CLI、测试复用                                                        |

`pnpm lint:deps` 通过 [dependency-cruiser 配置](../../.dependency-cruiser.mjs)检查前端依赖，`pnpm check:rust-deps` 检查 Rust crate。两者及[规则回归测试](../development/getting-started.md#4-检查与测试)均由 `pnpm check` 执行。

## 命名

- 基础设施：`@loreapp/<name>`；应用：`@loreapp/app`（私有）。
- 官方 Mod：`@loreapp/mod-<kebab-name>`，放在 `mods/<name>/`。
- 官方整合包 ID 以 `loreapp.` 开头（如 `loreapp.web-novel-daily`），不发布为 npm 包。
- 第三方 Mod 用任意合法 npm 包名，在 `package.json` 里声明 `lore.mod`。

## 工具链

- [package.json](../../package.json) 约束 Node.js 与 pnpm 版本。[pnpm-workspace.yaml](../../pnpm-workspace.yaml) 的 `catalog` 管前端依赖，`overrides` 让宿主和 Mod 使用同一份 CodeMirror View。
- [Cargo.toml](../../Cargo.toml) 管 Rust 版本下限和工作区依赖。[rust-toolchain.toml](../../rust-toolchain.toml) 选择工具链、组件与目标。精确解析结果见各自的锁文件。
- 依赖升级单独提 PR，按 [ADR-0009](../adr/0009-scaffold-toolchain.md) 和[开发流程](../development/README.md#协作流程)回归。构建、测试与平台配置见[环境与上手](../development/getting-started.md)。

## 接口契约

`@loreapp/mod-api` 用 Zod 定义 Mod 清单、整合包与面板元数据，导出 TypeScript 类型和 JSON Schema。Rust 的接口类型由 ts-rs 在 `cargo test` 时导出到 `packages/host/src/generated/`。行为约定用测试覆盖，文档只解释行为和原因。
