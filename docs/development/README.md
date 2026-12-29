# 开发

环境、安装与命令见[快速开始](getting-started.md)，模块边界见[仓库结构](../architecture/monorepo.md)。首次对外发布前遵循[开发期兼容约定](../adr/0015-pre-release-compatibility.md)。

## 当前进度

Phase 1 已打通本地书库、写作与阅读、数据保护和 Mod 运行时。

- [书库](../product/features/library.md)支持新建、导入、改名与删除。桌面用本地目录，Android 默认用应用私有目录。系统目录授权（SAF）仅限[独立验证包](android-saf-refactor.md)。
- [章节与普通文档](../product/features/editor.md)直接在排版后的正文读写。手机打开已有文件默认只读，点笔原地编辑。章节按显示行绘制网格，[普通文档](../product/features/documents.md)支持 Markdown 原位编辑。
- [搜索与快速跳转](../product/features/search.md)支持卷章、小节、篇内替换、本书与全库检索、查前文和回到原稿。[Mod 接入](../mods/search-and-navigation.md)可复用内置搜索与导航。
- [数据保护](../architecture/rust-core.md)覆盖恢复日志、文件监听、冲突检测、改名恢复与草稿保全。持久化写入的来源确认与结果核对见 [ADR-0017](../adr/0017-vault-mutation-evidence-and-draft-safety.md)。
- [Mod 运行时](../mods/README.md)支持热重载和原版模式。官方 Mod `word-count`、`dialogue` 与 `preview` 分别示范界面插槽、编辑器装饰和右侧面板的手机预览，文档和编辑器服务见 [ADR-0012](../adr/0012-kernel-document-editor-services.md)。

## 下一步

跨会话任务先查[活动计划](../plans/active/README.md)。分阶段实施、验收和归档见[计划约定](../plans/README.md)。[搜索与快速跳转](../plans/active/search-and-navigation.md#进度与接续)已完成实现和双端抽查，发布前还需补齐输入法矩阵与性能复测。

- 补高亮及 IME-11 对应验证、复杂 Markdown 嵌套格式、Markdown 目录与导入为书、导出和全局目标选择器。
- 补冲突合并、未打开文件的恢复日志提示与快照。接入字数索引和虚拟列表后，按[性能预算](../design/performance-budgets.md)统一测量。
- 继续验证 [SAF 多提供方与低内存设备](spikes/2026-12-26-android-saf-refactor.md#剩余风险和下一步)，再扩展书、卷、章操作、跨目录移动和书库切换。移动端还需实测文件选择与接收分享。
- 补 [macOS 原生全屏过渡](spikes/2026-12-24-macos-fullscreen.md)的手动走查与输入法回归。

## 文档

| 文档                                               | 内容                                                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [conventions.md](conventions.md)                   | 开发期变更、目录结构、测试与 fixture 约定、当前布局                                                           |
| [android-saf-refactor.md](android-saf-refactor.md) | Android SAF 第四阶段的审查范围、真机安全边界与验收条件                                                        |
| [getting-started.md](getting-started.md)           | 环境要求（Node、pnpm、Rust、Tauri 前置、macOS 和 Android 工具链）、安装依赖、运行应用和移动端、当前脚手架说明 |

计划中的文档：

| 文档             | 内容                                                                            |
| ---------------- | ------------------------------------------------------------------------------- |
| `testing.md`     | 单元测试、组件测试、端到端测试、输入法真机矩阵、性能测试的做法                  |
| `release.md`     | 版本号、桌面更新、移动商店、Mod API 版本策略、发布检查单（IME、性能、原生手感） |
| `ai-workflow.md` | AI 协作者的工作方式：文档先行、ADR 与代码契约的更新规则                         |

## 验证记录

[按日期浏览全部验证](spikes/README.md) · [首轮真机输入法](spikes/2026-12-23-ime.md) · [书库与草稿保护](spikes/2026-12-27-data-safety-verification.md) · [章节与普通文档原位读写](spikes/2026-12-29-unified-editor.md) · [搜索与快速跳转](spikes/2026-12-29-search-and-navigation.md)

每次验证记录在 `spikes/YYYY-MM-DD-<name>.md`，写清假设、步骤、环境（系统、WebView 与输入法版本）、结果、结论与未覆盖项。

## 协作流程

1. 大改动先更新 ADR 或架构里的行为约定。字段与校验规则写进 schema、类型和测试。
2. ADR 保持当前有效，编号不复用。修改决定时同步[决策索引](../adr/README.md)，新增文档登记到所在目录的 `README.md`。
3. 改编辑器、快捷键、焦点、窗口、菜单或 Mod 装饰时按[中文输入法矩阵](../design/ime-matrix.md)回归并在 PR 中写明范围。系统外壳、菜单与对话框对照[原生手感](../design/native-feel.md)。性能门禁按 [ADR-0010](../adr/0010-tauri2-fixed-and-perf-deferred.md)暂缓，设计仍遵循预算。
4. 界面通过 `@loreapp/host` 访问 Tauri。编辑器内核不依赖 Vue，Rust 业务 crate 不依赖 Tauri。
5. 提交信息建议用 Conventional Commits，scope 用包名短名，如 `feat(editor-kernel): ...`。
