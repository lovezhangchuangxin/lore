# 架构

这里说明系统怎么搭、模块怎么分、各部分的行为约定；字段和校验规则以代码为准，决策背景在 `adr/`。

| 文档                           | 内容                                                                                                       | 状态 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- | ---- |
| [overview.md](overview.md)     | 分层总览：界面层与 Mod 运行时 / 宿主桥 / Rust 核心 / 自动化总线与网关                                      | 已有 |
| [monorepo.md](monorepo.md)     | 仓库目录、包名 `@loreapp/*`、依赖规则                                                                      | 已有 |
| [mod-system.md](mod-system.md) | Mod 运行时：Cordis 接入、服务、slot、编辑器扩展、热重载、原版模式、整合包                                  | 已有 |
| `ai-automation.md`             | 自动化总线、工具注册表、MCP、CLI、propose_edit                                                             | 待写 |
| [data-model.md](data-model.md) | 书库 / 小说 / 普通目录与文档、章节写作视图与文档视图、`.lore/`、TXT / MD 导入导出转换、索引与快照          | 已有 |
| `rust-core.md`                 | Rust 模块、命令清单、编码、原子写、文件监听、桌面与 Android 保存差异                                       | 待写 |
| [frontend.md](frontend.md)     | Vue 界面层、PC / 移动端外壳、能力层 slot、EditorKernel 边界、状态流、布局                                  | 已有 |
| `security.md`                  | 信任边界、凭据与代理请求、自动化权限、审计                                                                 | 待写 |
| `mobile.md`                    | Android 适配、原生插件、键盘与安全区、SAF 下的保存策略                                                     | 待写 |
| `distribution.md`              | Mod 商店、索引、签名、撤销名单、更新源；第一阶段只用静态索引和离线整合包，云端服务可选，离线不影响本地功能 | 待写 |
