# 开发

面向贡献者和 AI 协作者。脚手架已建立（2026-12-22），环境与命令见 [getting-started.md](getting-started.md)，选型理由见 [ADR-0009](../adr/0009-scaffold-toolchain.md)。

## 当前状态（2026-12-22）

阶段：Phase 0，文档与验证。仓库已有最小脚手架：`apps/app`（Tauri 2 + Vue 3 + Vite）、`packages/host`、`packages/editor-kernel`、`packages/ui`、`crates/lore-core`、`crates/lore-vault`；“打开并编辑一章”的最小流程已在浏览器端以模拟 Tauri IPC 跑通，桌面壳内真实读写与真机输入法仍需以验证报告为准；平台冒烟见 [spikes/2026-12-22-scaffold.md](spikes/2026-12-22-scaffold.md)。Cordis 验证已通过（[报告](spikes/2026-12-22-cordis.md)）：采用上游 `cordis@4.0.0-rc.16`，不自研薄内核。

接下来按这个顺序走：

1. 在脚手架上完成首轮真机验证：`design/ime-matrix.md` 的 P0 场景（macOS + Android 真机）+ `design/performance-budgets.md` 的关键指标，结果写成 spike 报告；
2. 输入法和性能通过后，再接入 Mod 运行时、界面 slot 和编辑器扩展；
3. 之后按 `architecture/` 的待写文档推进。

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

| 文档                                                           | 内容                                                                 | 结果                            |
| -------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------- |
| [spikes/README.md](spikes/README.md)                           | 验证记录索引                                                         | —                               |
| [spikes/2026-12-22-cordis.md](spikes/2026-12-22-cordis.md)     | Cordis 4 运行时验证（上游 `cordis@4.0.0-rc.16`）                     | 通过，采用                      |
| [spikes/2026-12-22-scaffold.md](spikes/2026-12-22-scaffold.md) | 脚手架平台冒烟（静态检查、浏览器端流程、macOS 窗口、Android 模拟器） | 通过；输入法 / 性能真机验证待做 |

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
3. **性能**：用固定数据测 2 万 / 5 万字单章的打开与按键到帧、500 章 / 150 万字与 2000 章目录的扫描 / 展开，搜索实现后再测搜索，对照 `docs/design/performance-budgets.md`。

**脚手架之后**

4. **Mod 流程**（Mod 运行时和 `ui-slots` 完成后）：挂载一个状态栏 slot 和一个编辑器装饰扩展，验证禁用、启用、热重载后没有残留，且输入法组字时装饰会暂停（对应 IME-12）。
5. **移动端原生功能**（Android 应用跑通后）：用 SAF（Storage Access Framework）选书库文件夹、接收分享的 TXT、朗读（按需）。

每次验证写成 `docs/development/spikes/YYYY-MM-DD-<name>.md`：假设、步骤、环境（系统 / WebView / 输入法版本）、结果、结论和后续事项。

> 脚手架 PR 是首轮真机验证的载体，本轮合并豁免“合并前输入法 / 性能回归”要求；首轮验证完成前不叠加其他编辑器改动。IME-11 的高亮部分待高亮实现后补测。

## 环境

环境版本、安装步骤和命令见 [getting-started.md](getting-started.md)；WebView 基线为 Android System WebView 119+、macOS / iOS 的 WKWebView 17.4+（ADR-0008）。
