# 仓库结构（规划）

仓库还没有搭脚手架。下面是目标结构，搭的时候以此为准，改动要同步更新本文件。npm 组织：**`@loreapp`**。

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
│   ├── ui/                     @loreapp/ui — 组件、设计变量、主题、图标
│   ├── editor-kernel/          @loreapp/editor-kernel — CM6 封装（纯 TS；章节写作视图 / 普通文档视图）
│   ├── reading/                @loreapp/reading — 阅读模式渲染与分页
│   ├── host/                   @loreapp/host — HostBridge；唯一引用 Tauri API 的包
│   └── i18n/                   @loreapp/i18n — 多语言
├── mods/                       官方 Mod（@loreapp/mod-*），和第三方用同一套清单与构建
├── crates/
│   ├── lore-core/              书库内容模型、md / txt 编解码、导入导出转换、`.lore/` 管理、原子写、快照
│   ├── lore-vault/             扫描、书籍标记与普通目录识别、章节解析、文件监听、冲突处理
│   ├── lore-index/             SQLite FTS5 索引、字数、搜索
│   ├── lore-automation/        自动化总线、网关、权限、审计、MCP 核心逻辑
│   └── lore-cli/               `lore` 命令（含 `lore mcp`，与 `lore-automation` 共用逻辑）
├── docs/                       见 docs/README.md
├── scripts/  tools/
├── package.json  pnpm-workspace.yaml  Cargo.toml  tsconfig.base.json
```

`src-tauri` 按 Tauri 约定放在 `apps/app/` 下，只做命令声明、状态装配和平台配置；逻辑放在 `crates/*`。`lore` 命令行只有 Rust 二进制 `crates/lore-cli`，不发 npm 包。

## 依赖规则

| 规则 | 原因 |
|---|---|
| 只有 `@loreapp/host` 可以引用 `@tauri-apps/api` 和 Tauri 插件 | 界面层与 Tauri 解耦，方便测试和以后替换 |
| 编辑器内核 | `editor-kernel` 不依赖 Vue 和 host，只用 `@codemirror/*`、Markdown 解析器（`@lezer/markdown` 或同类，具体选型搭脚手架时定）与 `mod-api` 的类型 | 纯 TS 内核，可单测、可复用 |
| `ui-slots` 不依赖任何框架；Vue 相关只在 `ui-renderer-vue` | 核心可测试，渲染层可替换 |
| `kernel` 不直接引用 Vue 组件，界面通过服务和事件与内核交互 | 内核管生命周期和状态，Vue 管渲染 |
| 官方 Mod 只能引用 `mod-api` 和共享模块（`vue`、`@codemirror/state`、`@codemirror/view`、`@codemirror/language`）；`cordis` 也由宿主 import map 共享，但 Mod 通过 `mod-api` 使用，不直接依赖内部符号 | 与第三方用同一套 API，顺便检验 API；避免多份 Vue / Cordis 导致响应式或生命周期异常 |
| `lore-core`、`lore-vault`、`lore-index`、`lore-automation` 不依赖 `tauri` | 可被 CLI、测试复用 |

用 lint 或依赖检查工具强制这些规则。

## 命名

- 基础设施：`@loreapp/<name>`；应用：`@loreapp/app`（私有）。
- 官方 Mod：`@loreapp/mod-<kebab-name>`，放在 `mods/<name>/`。
- 官方整合包 ID 以 `loreapp.` 开头（如 `loreapp.web-novel-daily`），不发布为 npm 包。
- 第三方 Mod 用任意合法 npm 包名，在 `package.json` 里声明 `lore.mod`。

## 工具链（计划）

带“或”的是待定项，搭脚手架时定。

| 用途 | 选型 |
|---|---|
| 包管理 | pnpm workspace，`packageManager` 固定版本 |
| 构建 | Vite（Vue）+ tsdown 或 tsup（库和 Mod bundle）；统一 Mod 构建预设设置共享模块 external、`keepNames`、sourcemap（ADR-0008） |
| 测试 | Vitest、Playwright（界面与编辑器）、`cargo test` |
| 检查 | oxlint 或 eslint、Prettier、`cargo fmt`、`cargo clippy` |
| Rust → TS 类型 | tauri-specta 或 ts-rs，生成的类型放进 `@loreapp/host` |
| 发布 | changesets（npm 包）；桌面用 Tauri updater，移动用商店；Mod 用 semver + `engines.lore` |

具体版本在搭脚手架当天取最新稳定版并写进 `package.json`；升级单独提 PR，并跑输入法和性能检查。

## 搭建顺序

0. 已完成：Cordis 验证通过（[报告](../development/spikes/2026-12-22-cordis.md)），采用上游 `cordis@4.0.0-rc.16`（ADR-0002、0008）；npm 组织 `@loreapp` 已注册。
1. 根配置：`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`Cargo.toml`、lint 和格式化。
2. `apps/app`：Tauri 2 + Vue 3 + Vite 跑通空窗口（先 macOS），再跑通 Android。
3. `host`、`editor-kernel`、`ui`：打通“打开并编辑一章”的最小流程，同时做输入法和性能自测（首轮真机验证）。
4. 接入已经验证过的 Cordis 内核，加上 `ui-slots` + `ui-renderer-vue`：一个官方 Mod 往状态栏和侧栏注册内容。
5. 之后按 `architecture/` 的待写文档推进。

## 接口契约

字段、类型和校验规则写在代码里：`@loreapp/mod-api` 用 schema（zod 或 valibot）定义 Mod 清单、整合包和 slot，导出 TS 类型并生成 JSON Schema；行为规则用测试覆盖。文档不重复字段清单。
