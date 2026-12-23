# AGENTS.md — 协作者入口

先读 [docs/README.md](docs/README.md)。本文件只放规则和地图，保持简短。

## 项目是什么

Lore：开源、本地优先、Mod 驱动的小说创作、阅读与 Markdown 知识库应用。技术栈：**Tauri 2 + Vue 3 + TypeScript + pnpm monorepo + CodeMirror 6 + Rust + Cordis 4**。桌面与移动端共用一套代码，优先 **macOS + Android**。

## 规则

1. 不用 Electron、Flutter、Rune；桌面与移动统一用 Tauri 2。
2. 文件即真相：内容只存 Markdown / TXT；SQLite 只是可重建的缓存。章节是 `.md` 文件，只使用章节语法（见 ADR-0006），其他语法按普通文本处理。TXT 导入为书时拆分卷 / 章并生成 `.md`，导入为普通文档时作为单个文档；原 TXT 不受影响，导入后应用不再引用它；导入导出按 `docs/architecture/data-model.md` 转换。
3. 内容模型：书库有小说（书 → 卷（可选）→ 章，书只放顶层；`正文/` 下只有一级子文件夹是卷）和普通目录 / 文档；普通目录可任意嵌套。书目录的 `.lore/` 存书籍标记、快照、高亮和恢复日志；书内 `正文/` 外的 `.md` 以及其他位置的 `.md` 是普通文档，用完整 Markdown 和文档视图（ADR-0007）。
4. 内核极简：人物卡、关系图、时间线、伏笔、专注模式、AI 助手等结构化功能一律做成 **Mod**，不进内核；普通 Markdown 文档和目录树属于内核。
5. 对外只叫 **Mod**；一组 Mod 叫 **整合包（Modpack）**；安全模式叫 **原版模式（Vanilla）**。
6. Mod 是拥有完整能力、可信的 JS：不做能力沙箱。风险靠“官方 / 认证 / 社区”三档标签、签名、安装时的告知、原版模式和版本回退来管理。
7. Vue 只通过 `EditorKernel`（纯 TS，不依赖 Vue）操作 CM6；`EditorView` / `EditorState` 不放进 Vue 的深层响应式对象（`reactive` / `ref`），需要持有时用 `shallowRef` 或普通变量。章节写作视图和普通文档视图都所见即所得，两套配置互不影响；不设单独的 Markdown 预览，右侧“预览”是手机阅读预览。
8. 改动涉及编辑器、快捷键、焦点、窗口、菜单或 Mod 装饰时，按 `docs/design/ime-matrix.md` 回归中文输入法。
9. AI 修改文档默认先给 diff（`propose_edit`），用户接受后以事务提交；记录来源，可一键撤销。
10. 依赖用最新稳定版，搭脚手架当天定版；升级单独提 PR 并过 `docs/design/` 的验收项，不能升级的在 PR 里写明原因。

## 文档地图

| 想了解             | 去看                       |
| ------------------ | -------------------------- |
| 定位、不做什么     | `docs/product/vision.md`   |
| 术语               | `docs/product/glossary.md` |
| 体验与验收标准     | `docs/design/`             |
| 系统结构与行为约定 | `docs/architecture/`       |
| 已做的决定         | `docs/adr/`                |
| 调研证据（会过时） | `docs/research/`           |

## 文档纪律

- ADR 编号不复用；本地快速开发阶段可直接重写已有 ADR 为当前有效内容，不保留已废弃方案，同步更新 `docs/adr/README.md` 索引。
- 接口契约写在代码里：字段、类型、校验规则以 schema、类型和测试为准。文档不重复字段清单，只能引用或由代码生成；行为和设计原因写在 `architecture/` 与 ADR。
- 新增文档要在所在目录的 `README.md` 登记。
- 文件名用英文 kebab-case，正文中文优先，术语以 `glossary.md` 为准。
- `docs/research/` 是带日期的调研快照；结论提炼进 ADR 或 architecture，字段和类型以代码为准。

## 常用命令

环境与详细说明见 [docs/development/getting-started.md](docs/development/getting-started.md)。

```bash
pnpm install                  # 安装依赖
pnpm gen:fixtures             # 生成 tmp/fixtures 下的开发 / 性能测试书库（不提交）
pnpm dev                      # 桌面端 Tauri dev（Vite + 应用窗口）
pnpm dev:mods                 # 另开终端：监听 mods/* 重建，触发 Mod 热重载
pnpm tauri android dev        # Android 真机 / 模拟器
pnpm build                    # 前端生产构建（含官方 Mod 构建与资源同步）
pnpm build:mods               # 仅构建 mods/* 下的官方 Mod
pnpm check                    # 格式、lint、依赖边界、Rust fmt/clippy、类型检查、前端单测、cargo test
pnpm test                     # 仅前端单测（Vitest）
pnpm test:rust                # 仅 Rust 测试（cargo test --workspace，同时导出 ts-rs 类型）
pnpm test:e2e                 # Playwright 界面流程测试（模拟 Tauri IPC，需本机 Chrome）
pnpm lint && pnpm format      # oxlint / oxfmt（会写入文件，可用 pnpm format:check 检查）
pnpm format:rust && pnpm lint:rust  # cargo fmt / cargo clippy
```

新增包或命令时同步更新这里和 `getting-started.md`。
