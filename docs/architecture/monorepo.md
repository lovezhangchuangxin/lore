# 仓库结构

脚手架已建立（2026-12-22），见 [ADR-0009](../adr/0009-scaffold-toolchain.md)。下面是目标结构，改动要同步更新本文件。npm 组织：**`@loreapp`**。当前已建：`apps/app`、`packages/host`、`packages/editor-kernel`、`packages/ui`、`packages/kernel`、`packages/mod-api`、`packages/ui-slots`、`packages/ui-renderer-vue`、`packages/mod-build`、`mods/word-count`、`mods/dialogue`、`crates/lore-core`、`crates/lore-vault`；其余包在对应阶段接入时创建。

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
│   ├── editor-kernel/          @loreapp/editor-kernel — CM6 封装（纯 TS；单视图 + 每文档 EditorState，章节 / 普通文档视图）
│   ├── reading/                @loreapp/reading — 阅读模式渲染与分页
│   ├── host/                   @loreapp/host — HostBridge；唯一引用 Tauri API 的包
│   └── i18n/                   @loreapp/i18n — 多语言
├── mods/                       官方 Mod（@loreapp/mod-*），和第三方用同一套清单与构建；已有 word-count、dialogue
├── crates/
│   ├── lore-core/              书库内容模型、md / txt 编解码、导入导出转换、`.lore/` 管理、原子写、快照
│   ├── lore-vault/             扫描、书籍标记与普通目录识别、章节解析、文件监听、冲突处理
│   ├── lore-index/             SQLite FTS5 索引、字数、搜索
│   ├── lore-automation/        自动化总线、网关、权限、审计、MCP 核心逻辑
│   └── lore-cli/               `lore` 命令（含 `lore mcp`，与 `lore-automation` 共用逻辑）
├── e2e/                        Playwright 界面流程测试（模拟 Tauri IPC）
├── docs/                       见 docs/README.md
├── scripts/  tools/
├── package.json  pnpm-workspace.yaml  Cargo.toml  tsconfig.base.json
```

`src-tauri` 按 Tauri 约定放在 `apps/app/` 下，只做命令声明、状态装配和平台配置；逻辑放在 `crates/*`。`lore` 命令行只有 Rust 二进制 `crates/lore-cli`，不发 npm 包。

## 依赖规则

| 规则                                                                                                                                                                                              | 原因                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 只有 `@loreapp/host` 可以引用 `@tauri-apps/api` 和 Tauri 插件                                                                                                                                     | 界面层与 Tauri 解耦，方便测试和以后替换                                                                                                                                                   |
| 编辑器内核                                                                                                                                                                                        | `editor-kernel` 不依赖 Vue 和 host，只用 `@codemirror/*`、Markdown 解析器（章节语法由自带逐行解析器实现；普通文档视图已定 `@lezer/markdown`，接入时启用，见 ADR-0009）与 `mod-api` 的类型 | 纯 TS 内核，可单测、可复用 |
| `ui-slots` 不依赖任何框架；Vue 相关只在 `ui-renderer-vue`                                                                                                                                         | 核心可测试，渲染层可替换                                                                                                                                                                  |
| `mod-api` 只放 schema、类型与薄辅助，不依赖 Vue、host、kernel、ui；`editor` 契约只用 `import type` 引 `@codemirror/state` / `@codemirror/view`（它们本就是共享模块）                              | Mod 作者的最小公开面，内核作为实现细节                                                                                                                                                    |
| `kernel` 不直接引用 Vue 组件、host、ui、ui-renderer-vue，界面通过服务和事件与内核交互；也不引用 `@codemirror/*`——CodeMirror 视图在 `editor-kernel`，`kernel` 只经 `EditorBackend` 接口驱动它      | 内核管生命周期和状态，Vue 管渲染                                                                                                                                                          |
| `ui-renderer-vue` 只依赖 `vue` 与 `ui-slots`，不引用 host / kernel / 编辑器内核                                                                                                                   | 渲染层保持可替换、可单测                                                                                                                                                                  |
| 官方 Mod 不依赖 `kernel` / `host` / `ui` / `ui-slots` / `ui-renderer-vue` / `cordis`，只用 `mod-api`、`vue` 与共享的 `@codemirror/*`（构建预设 `mod-build` 仅作开发工具）                         | 与第三方用同一套 API，顺便检验 API；避免多份 Vue / Cordis 导致响应式或生命周期异常                                                                                                        |
| 官方 Mod 只能引用 `mod-api` 和共享模块（`vue`、`@codemirror/state`、`@codemirror/view`、`@codemirror/language`）；`cordis` 也由宿主共享模块表提供，但 Mod 通过 `mod-api` 使用，不直接依赖内部符号 | 与第三方用同一套 API，顺便检验 API；避免多份 Vue / Cordis 导致响应式或生命周期异常                                                                                                        |
| `lore-core`、`lore-vault`、`lore-index`、`lore-automation` 不依赖 `tauri`                                                                                                                         | 可被 CLI、测试复用                                                                                                                                                                        |

用 lint 或依赖检查工具强制这些规则。

## 命名

- 基础设施：`@loreapp/<name>`；应用：`@loreapp/app`（私有）。
- 官方 Mod：`@loreapp/mod-<kebab-name>`，放在 `mods/<name>/`。
- 官方整合包 ID 以 `loreapp.` 开头（如 `loreapp.web-novel-daily`），不发布为 npm 包。
- 第三方 Mod 用任意合法 npm 包名，在 `package.json` 里声明 `lore.mod`。

## 工具链

版本在 `pnpm-workspace.yaml` 的 `catalog` 中集中固定，选型理由见 [ADR-0009](../adr/0009-scaffold-toolchain.md)。升级依赖单独提 PR，并跑输入法检查与（优化完成后的）性能检查。

| 用途           | 选型                                                                                                                                                             |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 包管理         | pnpm `12.30.1`（`packageManager` 固定，Node `>= 26.11.1`），`catalog` 管版本                                                                                     |
| 应用构建       | Vite `8.4.5` + `@vitejs/plugin-vue` `6.1.2`（Vue `3.5.48`），构建 target 对齐 WebView 基线                                                                       |
| 库和 Mod 构建  | tsdown `0.23.11`（Rolldown；`@loreapp/mod-build` 预设设置共享模块及其子路径 external、`keepNames`、sourcemap 与 `onlyImport` 校验）                              |
| 类型检查       | TypeScript `6.0.3`（TS 7 与 `vue-tsc@3.4.4` 不兼容，见 ADR-0009）+ `vue-tsc`                                                                                     |
| 测试           | Vitest `5.1.2` + happy-dom `21.0.4` + `@vue/test-utils` `2.6.0`、Playwright `1.66.1`、`cargo test --workspace`                                                   |
| 检查 / 格式化  | oxlint `1.99.0`、oxfmt `0.84.0`、`cargo fmt`、`cargo clippy`；依赖边界用 dependency-cruiser `18.9.1` 和 `scripts/check-rust-deps.mjs`                            |
| Schema         | Zod `4.6.7`（`@loreapp/mod-api` 定义 Mod 清单、整合包与面板元数据，支持生成 JSON Schema）                                                                        |
| 编辑器         | CodeMirror 6（`@codemirror/view` 由 `overrides` 固定为 `6.44.4`，避免多实例）；Markdown 解析器用 `@lezer/markdown` `1.8.3` + `@codemirror/lang-markdown` `6.5.3` |
| Rust → TS 类型 | ts-rs `12.0.1`，生成的类型放在 `packages/host/src/generated/`（`cargo test` 时导出）                                                                             |
| 发布           | changesets（npm 包）；桌面用 Tauri updater，移动用商店；Mod 用 semver + `engines.lore`                                                                           |

## 搭建顺序

0. 已完成：Cordis 验证通过（[报告](../development/spikes/2026-12-22-cordis.md)），采用上游 `cordis@4.0.0-rc.16`（ADR-0002、0008）；npm 组织 `@loreapp` 已注册。
1. 已完成（2026-12-22）：根配置（`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`Cargo.toml`、oxlint / oxfmt、依赖边界检查）。
2. 已完成空窗口验证（2026-12-22）：macOS `pnpm dev` 窗口；Android 工程已初始化，debug APK 在模拟器（Android 16 / System WebView 133）渲染欢迎页。Android 真机验证并入首轮真机验证。
3. 已完成最小流程（2026-12-22）：`host`、`editor-kernel`、`ui` 打通“打开并编辑一章”（扫描、打开、编辑、2 秒自动保存、编码转换提示）；浏览器端用模拟 Tauri IPC 验证，记录见 [脚手架平台冒烟](../development/spikes/2026-12-22-scaffold.md)。首轮真机输入法验证见 [2026-12-23-ime.md](../development/spikes/2026-12-23-ime.md)，性能验证按 ADR-0010 推迟。
4. 已完成（2026-12-23，真机输入法回归待做）：`kernel` / `mod-api` / `ui-slots` / `ui-renderer-vue` / `mod-build`、PC 与移动端外壳、官方 Mod `@loreapp/mod-word-count` 的动态加载，事件辅助 / 监听器隔离 / `commands` 服务（[frontend.md](frontend.md)、[mod-system.md](mod-system.md)、[2026-12-23-mod-loader.md](../development/spikes/2026-12-23-mod-loader.md)）；`documents` / `editor` 内核服务、单视图 + 每文档 `EditorState`、`@loreapp/mod-dialogue`（[ADR-0012](../adr/0012-kernel-document-editor-services.md)、[2026-12-23-editor-services.md](../development/spikes/2026-12-23-editor-services.md)）。
5. 未开始：下一步见 [development/README.md](../development/README.md) 的“下一步”，之后按 `architecture/` 的待写文档推进。

## 接口契约

字段、类型和校验规则写在代码里：`@loreapp/mod-api` 用 Zod（ADR-0009）定义 Mod 清单、整合包和 slot，导出 TS 类型并生成 JSON Schema；行为规则用测试覆盖。文档不重复字段清单。
