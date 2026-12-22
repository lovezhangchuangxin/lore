# 开发

面向贡献者和 AI 协作者。脚手架还没搭，下面是当前状态和计划。

## 当前状态（2026-12-22）

阶段：Phase 0，文档与验证。仓库里只有文档，还没有 `package.json`、`Cargo.toml` 或代码。Cordis 验证已通过（[报告](spikes/2026-12-22-cordis.md)）：建议直接采用上游 `cordis@4.0.0-rc.16`，不再自研薄内核。

接下来按这个顺序走：

1. 按 `architecture/monorepo.md` 的搭建顺序第 1–3 步搭脚手架：根配置 → Tauri 2 + Vue 3 空窗口（macOS、Android）→ 打通“打开并编辑一章”的最小流程；
2. 在脚手架上做首轮真机验证：`design/ime-matrix.md` 的 P0 场景 + `design/performance-budgets.md`；
3. 输入法和性能通过后，再接入 Mod 运行时、界面 slot 和编辑器扩展。

已确定：许可证 MIT；npm 组织 `@loreapp` 已注册。

## 计划中的文档

| 文档 | 内容 |
|---|---|
| `getting-started.md` | 环境要求（Node、pnpm、Rust、Tauri 前置、macOS 和 Android 工具链）、安装依赖、运行应用和移动端 |
| `conventions.md` | 代码风格、命名、提交信息、分支、PR 要求（含输入法和性能影响说明） |
| `testing.md` | 单元测试、组件测试、端到端测试、输入法真机矩阵、性能测试的做法 |
| `release.md` | 版本号、桌面更新、移动商店、Mod API 版本策略、发布检查单（IME、性能、原生手感） |
| `ai-workflow.md` | AI 协作者的工作方式：文档先行、ADR 与代码契约的更新规则 |

## 验证记录

| 文档 | 内容 | 结果 |
|---|---|---|
| [spikes/README.md](spikes/README.md) | 验证记录索引 | — |
| [spikes/2026-12-22-cordis.md](spikes/2026-12-22-cordis.md) | Cordis 4 运行时验证（上游 `cordis@4.0.0-rc.16`） | 通过，采用 |

## 现在就要遵守的流程

1. **文档先行**：大改动先更新 ADR 或 `architecture/` 里的行为约定，再写代码；字段和类型直接写进 schema、类型和测试。
2. **改变决定写新 ADR**：新写一份并把索引里的旧项标为 `superseded`；旧 ADR 只在开头加一行替代说明，其余正文不改。
3. **相关改动要跑对应验收**：
   - 涉及编辑器、快捷键、焦点、窗口、菜单、Mod 装饰 → 对照 `docs/design/ime-matrix.md` 回归，并在 PR 中写明；
   - 涉及编辑器内核、索引、启动路径、Mod 运行时 → 按 `docs/design/performance-budgets.md` 附两项自测（按键到帧、章节打开）；
   - 涉及系统外壳、菜单、对话框 → 对照 `docs/design/native-feel.md` 的“必须使用系统原生能力”。
4. **保持边界**：界面层只通过 `@loreapp/host` 访问 Tauri；`editor-kernel` 不依赖 Vue；Rust crates 不依赖 Tauri。
5. **提交信息**：建议 Conventional Commits（`feat:`、`fix:`、`docs:` 等），scope 用包名短名，如 `feat(editor-kernel): ...`。
6. **新文档要登记**到所在目录的 `README.md`。

## 验证项与先后

**Cordis 验证（[已完成](spikes/2026-12-22-cordis.md)：通过，采用上游 `cordis@4.0.0-rc.16`）**

1. 原清单：服务、`inject`、`EventEmitter` + `mixin`、`cascade`、`emit` / `emitAsync`、`ctx.effect`、动态加载 ESM Mod 并用临时 slot 注册 Vue 组件；结果和封装注意事项见验证报告。

**首轮真机验证（脚手架第 1–3 步完成后尽快做）**

2. **输入法（macOS + Android 真机）**：按 `docs/design/ime-matrix.md` 全部 P0 场景测试；不通过就触发 ADR-0001 重评。
3. **性能**：用 500 章 / 150 万字左右的数据测打开章节、按键到帧、目录滚动、搜索，对照 `docs/design/performance-budgets.md`。

**脚手架之后**

4. **Mod 流程**（Mod 运行时和 `ui-slots` 完成后）：挂载一个状态栏 slot 和一个编辑器装饰扩展，验证禁用、启用、热重载后没有残留，且输入法组字时装饰会暂停（对应 IME-12）。
5. **移动端原生功能**（Android 应用跑通后）：用 SAF（Storage Access Framework）选书库文件夹、接收分享的 TXT、朗读（按需）。

每次验证写成 `docs/development/spikes/YYYY-MM-DD-<name>.md`：假设、步骤、环境（系统 / WebView / 输入法版本）、结果、结论和后续事项。

## 预计环境

Node.js 最新 LTS + pnpm（在 `package.json` 的 `packageManager` 字段固定版本；用 pnpm 官方安装方式，不依赖 Corepack）、Rust 最新稳定版 + Cargo、Tauri 2 前置（macOS 的 Xcode 命令行工具，Android Studio / SDK / NDK）。WebView 基线：Android System WebView 119+、macOS / iOS 的 WKWebView 17.4+（ADR-0008）。具体版本和命令在 `getting-started.md` 中实测后填写，并同步到 `AGENTS.md`。
