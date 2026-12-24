# 开发

面向贡献者和 AI 协作者。脚手架已建立（2026-12-22），环境与命令见 [getting-started.md](getting-started.md)，选型理由见 [ADR-0009](../adr/0009-scaffold-toolchain.md)。

## 当前状态（2026-12-24）

Phase 1：Mod 运行时与界面骨架。

- 基础：Tauri 2 + Vue 3 + Vite 壳、`@loreapp/host`、`@loreapp/editor-kernel`、`@loreapp/ui`、`crates/lore-core`、`crates/lore-vault`、`crates/lore-mods`；支持扫描书库、打开章节、所见即所得编辑、2 秒自动保存、编码转换提示。输入法首轮验证通过，技术栈固定 Tauri 2（[ADR-0010](../adr/0010-tauri2-fixed-and-perf-deferred.md)）；性能预算验证推迟到优化完成后。
- 界面与 Mod：PC 三栏与移动端书架 / 书页面 / 章节页两套外壳（`useWorkbench` 只管书库状态和快照绑定，其余走 slots）；`@loreapp/kernel` 提供 Cordis 封装、错误上报、共享模块表、注册脚本加载、热重载、原版模式、`slots`、`commands`、`documents`、`editor` 与隔离事件分发；`@loreapp/mod-api` 提供 `defineEvents` / 命令契约并保留薄 API、`@loreapp/ui-slots`、`@loreapp/ui-renderer-vue`、`@loreapp/mod-build` 就绪。官方 Mod `@loreapp/mod-word-count` 以构建产物动态加载（状态栏 + 面板）；Rust `list_mods` / `read_mod_file` 读取应用数据 `mods/`，官方身份记录在 `mods/.official.json`；CSP `script-src 'self' blob:`。验证见 [spikes/2026-12-23-mod-loader.md](spikes/2026-12-23-mod-loader.md)。
- 文档与编辑器服务（[ADR-0012](../adr/0012-kernel-document-editor-services.md)）：打开文档的状态在内核 `documents` 服务里，编辑器是单 `EditorView` + 每文档 `EditorState`，切标签保留撤销记录和滚动位置；保存冲突可选“覆盖磁盘 / 加载磁盘版本”；恢复上次打开的标签；移动端可关标签。官方 Mod `@loreapp/mod-dialogue`（对话分色）经 `ctx.editor` 加装饰、经 `ctx.documents` 读状态，是首个从共享模块表取 `@codemirror/view` 的 Mod。关闭窗口、桌面退出菜单 / 快捷键（macOS / Windows）与 Android 根页返回退出前先 flush，失败时留在应用并提示；验证见 [spikes/2026-12-23-editor-services.md](spikes/2026-12-23-editor-services.md) 与 [spikes/2026-12-23-exit-flush.md](spikes/2026-12-23-exit-flush.md)。
- 基础文件操作与普通文档（[library.md](../product/features/library.md)、[documents.md](../product/features/documents.md)）：Rust 侧可新建书 / 卷 / 章 / 普通目录 / 普通文档、重命名、删除、导入 TXT 为书（拆卷拆章、编码探测、兜底与前言处理）、导入 TXT / Markdown 为普通文档；路径校验、防覆盖与暂存目录覆盖常规失败路径的清理（不含进程被强杀后的恢复）。扫描返回普通目录 / 文档树；Host、`documents` 与 `EditorCore` 贯通 `kind`，普通文档先提供基础原文编辑、自动保存、重命名 / 删除时的标签保存关闭重开与移动端目录 / 文档页面。桌面和移动端均有新建 / 导入 / 更多操作入口。验证见 [spikes/2026-12-24-files-import-documents.md](spikes/2026-12-24-files-import-documents.md)。
- 数据安全三件套（[ADR-0013](../adr/0013-data-safety-recovery-watch-conflict.md)、[rust-core.md](../architecture/rust-core.md)、[mobile.md](../architecture/mobile.md)）：应用数据目录 `config.json` 宽容迁移 / 未来版本只读 / 损坏备份 / 进程锁，注册设备与书库 ID（注册失败降级本地标识并提示）；章节恢复日志写书 `.lore/recovery/`，普通文档写 `recovery/<书库ID>/`，编辑防抖原子写，启动恢复会话 / 打开文档发现与磁盘不一致时提示来源设备与时间，由用户选择恢复 / 丢弃 / 稍后；稍后处理保留未决日志，关闭 / 重命名 / 本地编辑 / 外部自动重载不静默删除或覆盖，重开或再次重载重新提示；提示只针对活动标签，恢复日志失败显示状态错误；保存同时校验 mtime 与内容哈希，覆盖可重建被外部删除的文件（父目录存在时）；`lore-vault` 使用 `notify` 去重防抖监听并抑制自身写入（改标题也登记），外部修改无未保存修改自动重载（等待组字提交并在读盘后复查）、有修改保留本地并写恢复日志提示冲突，外部删除按冲突处理；桌面启动监听（generation 防竞态，失败提示），移动端回前台重扫（加载 / 动作中记下补跑）；桌面与移动外壳接入恢复提示。验证见 [spikes/2026-12-24-data-safety.md](spikes/2026-12-24-data-safety.md)（单测 245 / Rust 81 / e2e 57 与 Android 目标检查通过；历史 macOS 真机回归与 Android 真机复测通过；IME 逐项矩阵、SAF、孤立日志扫描与冲突合并待补）。
- 下一步：
  1. 内核高亮（先内存，再 `.lore/highlights/` 持久化），并补测 IME-11 的高亮部分；
  2. 普通文档完整 Markdown 文档视图与高亮；Markdown 目录 / 导入为书、导出与全局目标选择器；
  3. 数据安全后续：冲突合并、启动时孤立恢复日志扫描、快照；索引 / 搜索（`lore-index`）接入同一监听 / 重扫接口；现有删除是递归删除，不迁移尚未实现的快照 / 高亮路径数据；
  4. Android 原生能力：SAF 选书库文件夹与多书库切换、SAF 下临时文档 / 替换与恢复日志兜底的真机验证、导入的真实文件选择回归、接收分享的 TXT、朗读（按需）；
  5. 性能优化与统一测量（虚拟列表、Rust 索引 / 字数等），恢复性能门禁。

已确定：许可证 MIT；npm 组织 `@loreapp` 已注册；工具链见 ADR-0009。

## 文档

| 文档                                     | 内容                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [conventions.md](conventions.md)         | 目录结构、测试与 fixture 约定、当前布局                                                                       |
| [getting-started.md](getting-started.md) | 环境要求（Node、pnpm、Rust、Tauri 前置、macOS 和 Android 工具链）、安装依赖、运行应用和移动端、当前脚手架说明 |

计划中的文档：

| 文档             | 内容                                                                            |
| ---------------- | ------------------------------------------------------------------------------- |
| `testing.md`     | 单元测试、组件测试、端到端测试、输入法真机矩阵、性能测试的做法                  |
| `release.md`     | 版本号、桌面更新、移动商店、Mod API 版本策略、发布检查单（IME、性能、原生手感） |
| `ai-workflow.md` | AI 协作者的工作方式：文档先行、ADR 与代码契约的更新规则                         |

## 验证记录

| 文档                                                                                       | 内容                                                                        | 结果                                                                                                                                     |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| [spikes/README.md](spikes/README.md)                                                       | 验证记录索引                                                                | —                                                                                                                                        |
| [spikes/2026-12-22-cordis.md](spikes/2026-12-22-cordis.md)                                 | Cordis 4 运行时验证（上游 `cordis@4.0.0-rc.16`）                            | 通过，采用                                                                                                                               |
| [spikes/2026-12-22-scaffold.md](spikes/2026-12-22-scaffold.md)                             | 脚手架平台冒烟（静态检查、浏览器端流程、macOS 窗口、Android 模拟器）        | 通过；输入法见 2026-12-23-ime.md，性能验证推迟                                                                                           |
| [spikes/2026-12-23-ime.md](spikes/2026-12-23-ime.md)                                       | 首轮中文输入法真机验证（macOS + Android）                                   | 通过（无阻断问题；Android 旋转取消未提交组字为已接受差异）                                                                               |
| [spikes/2026-12-23-mod-loader.md](spikes/2026-12-23-mod-loader.md)                         | Mod 共享模块表、工厂脚本动态加载、热重载、原版模式与平台验证                | 通过（macOS + Android 模拟器；限制见报告）                                                                                               |
| [spikes/2026-12-23-editor-services.md](spikes/2026-12-23-editor-services.md)               | `documents` / `editor` 内核服务、每文档撤销与滚动、Mod 装饰聚合（ADR-0012） | 单测 / e2e 通过；macOS 与 Android 真机输入法回归通过                                                                                     |
| [spikes/2026-12-23-exit-flush.md](spikes/2026-12-23-exit-flush.md)                         | 关闭窗口 / 桌面退出 / Android 根页返回前 flush 与失败保护                   | 单测 / e2e 通过；桌面与 Android 真机人工走查待补                                                                                         |
| [spikes/2026-12-24-files-import-documents.md](spikes/2026-12-24-files-import-documents.md) | 基础文件操作、TXT / Markdown 导入、普通目录 / 文档树与普通文档基础编辑      | 单测 / e2e / Android 目标 cargo check 通过；真机输入法与手工走查待补                                                                     |
| [spikes/2026-12-24-data-safety.md](spikes/2026-12-24-data-safety.md)                       | 应用配置 / 书库 ID、恢复日志、hash+mtime 冲突、文件监听与恢复 / 冲突界面    | 单测 245 / Rust 81 / e2e 57 通过；Android 目标检查通过；历史 macOS 真机回归与 Android 真机复测通过；IME、SAF、孤立日志扫描与冲突合并待补 |

## 现在就要遵守的流程

1. **文档先行**：大改动先更新 ADR 或 `architecture/` 里的行为约定，再写代码；字段和类型直接写进 schema、类型和测试。
2. **ADR 保持当前有效**：本地快速开发阶段可直接重写已有 ADR 为最新决定，不保留已废弃方案叙述；编号不复用，同步更新 `docs/adr/README.md` 索引。
3. **相关改动要跑对应验收**：
   - 涉及编辑器、快捷键、焦点、窗口、菜单、Mod 装饰 → 对照 `docs/design/ime-matrix.md` 回归，并在 PR 中写明；
   - 涉及编辑器内核、索引、启动路径、Mod 运行时 → 性能自测**暂缓**：性能测量与门禁推迟到性能优化完成后统一执行（[ADR-0010](../adr/0010-tauri2-fixed-and-perf-deferred.md)），但仍要遵守性能预算的设计约束；
   - 涉及系统外壳、菜单、对话框 → 对照 `docs/design/native-feel.md` 的“必须使用系统原生能力”。
4. **保持边界**：界面层只通过 `@loreapp/host` 访问 Tauri；`editor-kernel` 不依赖 Vue；Rust crates 不依赖 Tauri。
5. **提交信息**：建议 Conventional Commits（`feat:`、`fix:`、`docs:` 等），scope 用包名短名，如 `feat(editor-kernel): ...`。
6. **新文档要登记**到所在目录的 `README.md`。

## 验证项与先后

**Cordis 验证（[已完成](spikes/2026-12-22-cordis.md)：通过，采用上游 `cordis@4.0.0-rc.16`）**

1. 原清单：服务、`inject`、`EventEmitter` + `mixin`、`cascade`、`emit` / `emitAsync`、`ctx.effect`、动态加载 Mod 并用临时 slot 注册 Vue 组件；结果和封装注意事项见验证报告。

**首轮真机验证**

2. **输入法（macOS + Android 真机）**：已完成，无阻断问题，记录见 [spikes/2026-12-23-ime.md](spikes/2026-12-23-ime.md)；技术栈固定为 Tauri 2。新外壳涉及焦点 / 挂载时机改动时回归 IME-08、09、10、15。
3. **性能**：推迟到性能优化（目录树虚拟列表、编辑器与 Rust 后台任务等）完成后统一测量，对照 `docs/design/performance-budgets.md`；预算仍为发版验收项。

**脚手架之后**

4. **Mod 流程**：状态栏 slot 与侧栏 / 面板已由 `@loreapp/mod-word-count` 以构建产物动态加载打通；Kernel 单测与 e2e 覆盖共享模块表、热重载换 revision 无残留、原版模式挂起 / 恢复第三方 Mod；macOS 与 Android 模拟器验证见 [spikes/2026-12-23-mod-loader.md](spikes/2026-12-23-mod-loader.md)。`ctx.editor` 装饰扩展和 `ctx.documents` 已由 `@loreapp/mod-dialogue` 打通，e2e 覆盖了在着色对话内组字（[spikes/2026-12-23-editor-services.md](spikes/2026-12-23-editor-services.md)）；真机回归已通过 IME-12、切标签路径（IME-08 / 09 / 10 / 15）与 EP-25，结果见该记录末尾。
5. **移动端原生功能**（Android 应用跑通后）：用 SAF（Storage Access Framework）选书库文件夹、接收分享的 TXT、朗读（按需）。

每次验证写成 `docs/development/spikes/YYYY-MM-DD-<name>.md`：假设、步骤、环境（系统 / WebView / 输入法版本）、结果、结论和后续事项。

> 首轮输入法验证已完成，不再冻结编辑器改动；涉及编辑器、焦点、窗口、菜单或 Mod 装饰的改动按 `docs/design/ime-matrix.md` 回归并写明。IME-11 的高亮部分待高亮实现后补测；`documents` / `editor` 服务（2026-12-23）之后的真机回归已完成（见 [spikes/2026-12-23-editor-services.md](spikes/2026-12-23-editor-services.md)）。

## 环境

环境版本、安装步骤和命令见 [getting-started.md](getting-started.md)；WebView 基线为 Android System WebView 119+、macOS / iOS 的 WKWebView 17.4+（ADR-0008）。
