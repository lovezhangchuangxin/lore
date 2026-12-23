# 开发

面向贡献者和 AI 协作者。脚手架已建立（2026-12-22），环境与命令见 [getting-started.md](getting-started.md)，选型理由见 [ADR-0009](../adr/0009-scaffold-toolchain.md)。

## 当前状态（2026-12-23）

阶段：Phase 1，Mod 运行时与界面骨架。仓库已有最小脚手架：`apps/app`（Tauri 2 + Vue 3 + Vite）、`packages/host`、`packages/editor-kernel`、`packages/ui`、`crates/lore-core`、`crates/lore-vault`；“打开并编辑一章”的最小流程已在浏览器端以模拟 Tauri IPC 跑通；平台冒烟见 [spikes/2026-12-22-scaffold.md](spikes/2026-12-22-scaffold.md)。Cordis 验证已通过（[报告](spikes/2026-12-22-cordis.md)）：采用上游 `cordis@4.0.0-rc.16`，不自研薄内核。

首轮中文输入法验证已由维护者完成，无阻断问题（记录见 [spikes/2026-12-23-ime.md](spikes/2026-12-23-ime.md)，环境与逐项细节待补），**技术栈固定为 Tauri 2**（[ADR-0010](../adr/0010-tauri2-fixed-and-perf-deferred.md)）。性能预算验证推迟到性能优化（目录树虚拟列表、编辑器和 Rust 侧后台任务等）完成后统一做，预算本身仍作为发版验收项。

界面与 Mod 约定已写入 [architecture/frontend.md](../architecture/frontend.md)（PC / 移动端两套外壳、能力层 slot）和 [architecture/mod-system.md](../architecture/mod-system.md)。已建立 `@loreapp/kernel`（Cordis 封装、错误上报、加载 / 热重载 / 原版模式、slots 服务）、`@loreapp/mod-api`（清单 / 整合包 Zod schema、公开 slot 声明、`defineMod`）、`@loreapp/ui-slots`、`@loreapp/ui-renderer-vue` 与 `@loreapp/mod-build` 构建预设；界面已拆成共享 `useWorkbench` + PC 三栏外壳 + 移动端书架 / 书页面 / 章节页外壳（右上角笔 / 眼睛切换写作与阅读）。首个官方 Mod `@loreapp/mod-word-count` 通过 slot 注册状态栏与面板（PC 右侧面板 / 移动端底部 sheet），当前由应用静态装配，动态加载与 Tauri 壳共享模块 / import map 验证待做。

接下来按这个顺序走：

1. Tauri 壳补验：共享模块（`vue` / `cordis` / `@loreapp/mod-api`）通过 import map 提供给 WebView、CSP 放行、Android WebView 加载；把 `@loreapp/mod-word-count` 从静态装配切到构建产物动态加载，验证热重载流水线；
2. 按 ADR-0008 补 `mod-api` 的事件辅助与监听器异常隔离（`defineEvents`、`cascade` 语义），补编辑器扩展 API 与 IME-12 / 装饰回归；
3. 内核功能：普通目录与普通文档 + 文档视图 → 新建 / 导入导出 → 冲突处理与恢复日志 → 高亮、快照、搜索、阅读模式；
4. 性能优化与统一测量（虚拟列表、Rust 索引 / 字数等），完成后恢复性能门禁并做性能预算验收。

已确定：许可证 MIT；npm 组织 `@loreapp` 已注册；工具链选型见 ADR-0009。

## 文档

| 文档                                     | 内容                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [getting-started.md](getting-started.md) | 环境要求（Node、pnpm、Rust、Tauri 前置、macOS 和 Android 工具链）、安装依赖、运行应用和移动端、当前脚手架说明 |

计划中的文档：

| 文档             | 内容                                                                            |
| ---------------- | ------------------------------------------------------------------------------- |
| `conventions.md` | 代码风格、命名、提交信息、分支、PR 要求（含输入法和性能影响说明）               |
| `testing.md`     | 单元测试、组件测试、端到端测试、输入法真机矩阵、性能测试的做法                  |
| `release.md`     | 版本号、桌面更新、移动商店、Mod API 版本策略、发布检查单（IME、性能、原生手感） |
| `ai-workflow.md` | AI 协作者的工作方式：文档先行、ADR 与代码契约的更新规则                         |

## 验证记录

| 文档                                                           | 内容                                                                 | 结果                                           |
| -------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------- |
| [spikes/README.md](spikes/README.md)                           | 验证记录索引                                                         | —                                              |
| [spikes/2026-12-22-cordis.md](spikes/2026-12-22-cordis.md)     | Cordis 4 运行时验证（上游 `cordis@4.0.0-rc.16`）                     | 通过，采用                                     |
| [spikes/2026-12-22-scaffold.md](spikes/2026-12-22-scaffold.md) | 脚手架平台冒烟（静态检查、浏览器端流程、macOS 窗口、Android 模拟器） | 通过；输入法见 2026-12-23-ime.md，性能验证推迟 |
| [spikes/2026-12-23-ime.md](spikes/2026-12-23-ime.md)           | 首轮中文输入法真机验证（macOS + Android）                            | 通过（无阻断问题；环境与逐项记录待补）         |

## 现在就要遵守的流程

1. **文档先行**：大改动先更新 ADR 或 `architecture/` 里的行为约定，再写代码；字段和类型直接写进 schema、类型和测试。
2. **改变决定写新 ADR**：新写一份并把索引里的旧项标为 `superseded`；旧 ADR 只在开头加一行替代说明，其余正文不改。
3. **相关改动要跑对应验收**：
   - 涉及编辑器、快捷键、焦点、窗口、菜单、Mod 装饰 → 对照 `docs/design/ime-matrix.md` 回归，并在 PR 中写明；
   - 涉及编辑器内核、索引、启动路径、Mod 运行时 → 性能自测**暂缓**：性能测量与门禁推迟到性能优化完成后统一执行（[ADR-0010](../adr/0010-tauri2-fixed-and-perf-deferred.md)），但仍要遵守性能预算的设计约束；
   - 涉及系统外壳、菜单、对话框 → 对照 `docs/design/native-feel.md` 的“必须使用系统原生能力”。
4. **保持边界**：界面层只通过 `@loreapp/host` 访问 Tauri；`editor-kernel` 不依赖 Vue；Rust crates 不依赖 Tauri。
5. **提交信息**：建议 Conventional Commits（`feat:`、`fix:`、`docs:` 等），scope 用包名短名，如 `feat(editor-kernel): ...`。
6. **新文档要登记**到所在目录的 `README.md`。

## 验证项与先后

**Cordis 验证（[已完成](spikes/2026-12-22-cordis.md)：通过，采用上游 `cordis@4.0.0-rc.16`）**

1. 原清单：服务、`inject`、`EventEmitter` + `mixin`、`cascade`、`emit` / `emitAsync`、`ctx.effect`、动态加载 ESM Mod 并用临时 slot 注册 Vue 组件；结果和封装注意事项见验证报告。

**首轮真机验证**

2. **输入法（macOS + Android 真机）**：已完成，无阻断问题，记录见 [spikes/2026-12-23-ime.md](spikes/2026-12-23-ime.md)；技术栈固定为 Tauri 2。新外壳涉及焦点 / 挂载时机改动时回归 IME-08、09、10、15。
3. **性能**：推迟到性能优化（目录树虚拟列表、编辑器与 Rust 后台任务等）完成后统一测量，对照 `docs/design/performance-budgets.md`；预算仍为发版验收项。

**脚手架之后**

4. **Mod 流程**：状态栏 slot 与侧栏 / 面板已由 `@loreapp/mod-word-count` 打通，Kernel 单测覆盖禁用 / 启用 / 热重载 / 原版模式无残留；**待做**：编辑器装饰扩展（`ctx.editor`）与 IME-12。
5. **移动端原生功能**（Android 应用跑通后）：用 SAF（Storage Access Framework）选书库文件夹、接收分享的 TXT、朗读（按需）。

每次验证写成 `docs/development/spikes/YYYY-MM-DD-<name>.md`：假设、步骤、环境（系统 / WebView / 输入法版本）、结果、结论和后续事项。

> 首轮输入法验证已完成，不再冻结编辑器改动；涉及编辑器、焦点、窗口、菜单或 Mod 装饰的改动按 `docs/design/ime-matrix.md` 回归并写明。IME-11 的高亮部分待高亮实现后补测。

## 环境

环境版本、安装步骤和命令见 [getting-started.md](getting-started.md)；WebView 基线为 Android System WebView 119+、macOS / iOS 的 WKWebView 17.4+（ADR-0008）。
