# 架构决策记录（ADR）

记录做过的决定：为什么选它、放弃了什么、什么条件下重评。

**规则：编号只增不改。**

- ADR 编号不复用；本地快速开发阶段可直接重写已有 ADR 为当前有效内容，不保留已废弃方案，同步更新下方索引。
- 状态和日期只记在索引表里，正文不写元数据。

## 什么时候写

- 选型、架构边界、协议或格式、信任模型、对外命名等改起来很贵的决定；
- 讨论中“A 还是 B”最后选了其中一个，且需要让后来者知道原因。
- 功能内部的做法（文件放哪、界面怎么组织、失败怎么处理）不写 ADR，连同一句理由写进对应的 architecture / design / product 文档；改起来不贵的“A 还是 B”属于这一类。

## 模板

```markdown
# ADR-NNNN: 标题

## 背景

## 决定

## 理由

## 后果

## 备选方案与否决理由

## 重评触发条件

## 参考
```

## 索引

状态：`proposed` 提案中；`accepted` 已生效；`superseded` 已被新 ADR 取代。

| 编号                                                     | 标题                                                                                  | 状态       | 日期       | 结论                                                                                                                                                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [0001](0001-stack-tauri-vue-cm6.md)                      | 技术栈：Tauri 2 + Vue 3 + TypeScript + pnpm monorepo + CodeMirror 6 + Rust + Cordis 4 | superseded | 2026-12-22 | 不用 Electron / Flutter / Rune；桌面移动统一 Tauri 2；优先 macOS + Android（被 ADR-0010 取代）                                                                             |
| [0002](0002-use-cordis.md)                               | 采用上游 Cordis 4 作为 Mod 运行时                                                     | accepted   | 2026-12-22 | 先用上游，验证不合适就自研薄内核                                                                                                                                           |
| [0003](0003-full-trust-mods.md)                          | Mod 信任模型：完整能力的可信 JS + 三档标签                                            | accepted   | 2026-12-22 | 不做能力沙箱；用官方 / 认证 / 社区、签名、原版模式和回退来管理风险                                                                                                         |
| [0004](0004-mod-naming-and-modpacks.md)                  | Mod 命名与整合包                                                                      | accepted   | 2026-12-22 | 对外只叫 Mod；一组 Mod 叫整合包；不是游戏化                                                                                                                                |
| [0005](0005-ai-automation-mcp-cli.md)                    | AI 操作 App：内部自动化总线 + MCP + CLI                                               | accepted   | 2026-12-22 | MCP 对外主入口，CLI 补充，App 内 AI 走工具注册表；写入默认先审 diff                                                                                                        |
| [0006](0006-chapter-format-and-wysiwyg.md)               | 章节格式：章节语法 + 所见即所得                                                       | accepted   | 2026-12-22 | 章节用 `.md` 和章节语法（标题、粗体、斜体等），其他语法按文本；每行一段，空行是空段；写作视图所见即所得；预览是手机预览                                                    |
| [0007](0007-vault-content-model.md)                      | 书库内容模型：小说与普通目录 / 文档                                                   | accepted   | 2026-12-22 | 书结构为书 → 卷（可选）→ 章；书有 `.lore/`；书内正文外及其他位置的 `.md` 是完整 Markdown 普通文档，用文档视图                                                              |
| [0008](0008-cordis-integration.md)                       | Cordis 验证结论与 Mod API 封装                                                        | accepted   | 2026-12-23 | 采用上游 `cordis@4.0.0-rc.16`；`mod-api` 薄封装（`defineEvents` / 监听器隔离 / 命令契约）；共享模块与加载方式见 ADR-0011；WebView 基线 119+ / 17.4+                        |
| [0009](0009-scaffold-toolchain.md)                       | 脚手架工具链选型                                                                      | accepted   | 2026-12-22 | TypeScript 与 Vue 工具兼容、Vite 与 tsdown 构建、Zod 与 ts-rs 契约、CodeMirror 单实例和依赖边界检查                                                                        |
| [0010](0010-tauri2-fixed-and-perf-deferred.md)           | 技术栈固定为 Tauri 2，性能验证推迟到优化之后                                          | accepted   | 2026-12-23 | 技术栈固定 Tauri 2；性能预算仍为发版验收项，首轮测量与逐 PR 门禁推迟到优化完成后统一执行                                                                                   |
| [0011](0011-mod-module-system.md)                        | Mod 模块表、工厂脚本与传输层                                                          | accepted   | 2026-12-23 | 宿主共享模块对象表 + 工厂脚本 + Blob 执行；官方只读内嵌、第三方独立安装、统一加载；CSP `script-src 'self' blob:`                                                           |
| [0012](0012-kernel-document-editor-services.md)          | 内核服务划分：`documents` / `editor` 与编辑器后端                                     | accepted   | 2026-12-23 | 文档归 kernel，`editor-kernel` 持有单视图和每文档 `EditorState`，按类型配置装饰并保护组字。公开 slot 只传身份                                                              |
| [0013](0013-data-safety-recovery-watch-conflict.md)      | 数据安全：应用配置、恢复日志、冲突检测与文件监听                                      | accepted   | 2026-12-24 | 配置条件注册、多稿按回执清理、正文、标题串行提交、mtime + 原始字节 SHA-256 校验、notify 监听与自身写入抑制、移动端前台重扫、SAF 写前备份、写后校验、完整归档备份与独立导入 |
| [0014](0014-document-identity-and-rename.md)             | 文档身份与重命名                                                                      | accepted   | 2026-12-26 | 保留书库相对路径，按数据归属迁移文件或子树，冲突拒绝、失败回滚，SAF 按路径隔离和核对改名与新建计划                                                                         |
| [0015](0015-pre-release-compatibility.md)                | 开发期的兼容范围与数据保护                                                            | accepted   | 2026-12-26 | 首次对外发布前允许全项目破坏性变更，不承诺兼容开发版。保留无法识别的原件，对外发布前明确兼容基线                                                                           |
| [0016](0016-saf-recovery-container.md)                   | SAF 私有记录与完整备份共用分段文件                                                    | accepted   | 2026-12-26 | 每版独立限长、校验，原件流式传输，旧记录保留，操作计划以持久证据核对                                                                                                       |
| [0017](0017-vault-mutation-evidence-and-draft-safety.md) | 书库写入回执、来源确认与草稿保全                                                      | accepted   | 2026-12-27 | 提交与后续展示分离；`Request` / `Reply` 与 `SourceSelection` 绑定操作；未确认、未知与损坏数据保留并提示另存或确认归档放弃；SAF 流未打开明确拒绝；公开破坏性 API 收口       |
