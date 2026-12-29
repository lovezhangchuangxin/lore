# AGENTS.md — 协作者入口

先读 [docs/README.md](docs/README.md)。本文件只放硬规则和入口。

## 项目

Lore：开源、本地优先、Mod 驱动的小说创作、阅读与 Markdown 知识库。技术栈：**Tauri 2 + Vue 3 + TypeScript + pnpm monorepo + CodeMirror 6 + Rust + Cordis 4**；桌面与移动共用代码，优先 **macOS + Android**。

## 规则

1. 只用 Tauri 2，不用 Electron / Flutter / Rune。
2. 文件即真相：Markdown / TXT 是唯一内容源，SQLite 只是可重建缓存；小说为「书 → 卷（可选）→ 章」，`.lore/` 存书籍标记、快照、高亮与恢复日志；其他目录与 `.md` 是普通目录 / 文档。章节语法、导入导出、内容模型见 ADR-0006/0007 与 `data-model.md`。
3. 内核极简：人物卡、关系图、时间线、伏笔、专注模式、AI 助手等结构化功能一律做 **Mod**；普通 Markdown 文档与目录树留在内核。
4. 术语只叫 **Mod**、**整合包（Modpack）**、**原版模式（Vanilla）**。
5. Mod 是完整能力的可信 JS，不做能力沙箱；用官方 / 认证 / 社区标签、签名、安装告知、原版模式和版本回退管理风险。
6. Mod 运行在 WebView，不是 Node.js：不提供 Node 内置模块；共享模块由宿主对象表提供，官方与第三方同产物格式、加载器与 CSP；文件 / 网络 / 原生能力走宿主服务、Rust 或 WASM。
7. Vue 仅通过 `EditorKernel`（纯 TS，不依赖 Vue）操作 CM6；`EditorView` / `EditorState` 不进 `reactive` / `ref`；章节与文档均所见即所得，不设 Markdown 预览。
8. 改动涉及编辑器、快捷键、焦点、窗口、菜单、Mod 装饰时，按 `docs/design/ime-matrix.md` 回归中文输入法。
9. 源码与测试按 `docs/development/conventions.md`：`src/` 只放生产代码，单测进 `__tests__/`，小包保持扁平；Rust 单元测试用 `#[cfg(test)] mod tests`（测试多时可拆 `tests.rs`），集成测试放 crate 根 `tests/`。
10. 首次对外发布前，全项目允许破坏性变更，不承诺兼容历史开发版。直接更新契约和调用方，无实际需求不留兼容层。遇到无法识别的持久化数据，保留原件并提示，禁止静默覆盖或删除。见 [ADR-0015](docs/adr/0015-pre-release-compatibility.md)。

## 文档

| 内容                 | 入口                                                                     |
| -------------------- | ------------------------------------------------------------------------ |
| 产品 / 设计          | `docs/product/`、`docs/design/`                                          |
| 架构 / 决策          | `docs/architecture/`、`docs/adr/`                                        |
| Mod 开发与运行环境   | `docs/mods/README.md`                                                    |
| 开发、命令与验证     | `docs/development/`（`getting-started.md`、`conventions.md`、`spikes/`） |
| 执行计划与跨会话接续 | [docs/plans/README.md](docs/plans/README.md)                             |
| 调研（会过时）       | `docs/research/`                                                         |

- 跨模块、分阶段或跨会话的任务先读计划索引和相关活动计划，核对 Git 与实际代码，再从未验收步骤接续。阶段完成、改方案、遇阻或暂停时同步进度和下一步。完成后更新长期文档与验证记录并归档。
- ADR 编号不复用；快速开发阶段可直接重写为当前内容并更新索引。
- 契约以 schema、类型和测试为准；文档只写行为与原因，不重复字段清单。
- 新文档登记到所在目录 `README.md`；文件名 kebab-case，正文中文优先。

## 常用命令

```bash
pnpm install                        # 安装依赖（prepare 同时安装 git hooks：pre-commit / commit-msg）
pnpm gen:fixtures                   # 生成 tmp/fixtures 测试书库
pnpm dev                            # 桌面端 Tauri dev
pnpm dev:mods                       # 监听 mods/*，触发 Mod 热重载
pnpm tauri android dev              # Android 真机 / 模拟器
LORE_SAF_SPIKE=1 pnpm tauri android build --debug --apk --split-per-abi --target aarch64 --ci  # 独立 SAF 验证包
node apps/app/scripts/android-saf.mjs inspect  # 核对已授权测试树，先按验证记录设置 SAF_PATH
(cd apps/app/src-tauri/gen/android && LORE_SAF_SPIKE=1 ./gradlew :app:testArm64DebugUnitTest --tests app.lore.desktop.SafStreamTest)  # SAF 流与超时单测
pnpm build                          # 前端构建 + 官方 Mod 构建
pnpm build:mods                     # 仅构建 mods/*
pnpm check                          # 全量检查（format/lint/deps/typecheck/test/Rust）
pnpm lint:deps                      # 检查 TS / Vue 依赖解析和架构边界
pnpm test                           # 前端单测
pnpm test:rust                      # Rust 测试（同时导出 ts-rs 类型）
cargo test -p lore-index --release fixture_budget -- --ignored --nocapture  # 先生成样本，再测首建、单章更新和查询
pnpm test:e2e                       # Playwright（模拟 Tauri IPC，需要 Chrome）
pnpm lint && pnpm format            # oxlint / oxfmt 写入
pnpm format:rust && pnpm lint:rust  # cargo fmt / clippy
```

新增包或命令时同步更新这里和 `getting-started.md`。
