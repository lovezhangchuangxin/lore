# Lore 文档中心

文件名用英文 kebab-case，正文中文优先，术语以 [product/glossary.md](product/glossary.md) 为准。

## 按目的找文档

| 我想…                            | 去这里                                                           | 这一层管什么                   |
| -------------------------------- | ---------------------------------------------------------------- | ------------------------------ |
| 了解产品定位、不做什么           | [product/vision.md](product/vision.md)                           | 为什么做、给谁（方向）         |
| 查术语（Mod、整合包、原版模式…） | [product/glossary.md](product/glossary.md)                       | 文档、界面文案和代码命名的依据 |
| 看目标用户与场景                 | [product/users-and-scenarios.md](product/users-and-scenarios.md) | 用户与使用场景                 |
| 知道做成什么样才算过关           | [design/README.md](design/README.md)                             | 验收标准，发版必过             |
| 了解系统怎么搭、行为约定         | [architecture/README.md](architecture/README.md)                 | 解释与约定                     |
| 接续开发任务、查实施进度         | [plans/README.md](plans/README.md)                               | 活动计划、接手方法与归档       |
| 写一个 Mod                       | [mods/README.md](mods/README.md)                                 | 面向 Mod 作者                  |
| 配环境、参与开发                 | [development/README.md](development/README.md)                   | 面向贡献者                     |
| 知道过去为什么这么定             | [adr/README.md](adr/README.md)                                   | 约束后续决策                   |
| 看界面布局示意                   | [arts/README.md](arts/README.md)                                 | 参考素材（非像素级设计稿）     |
| 看调研证据（可能过时）           | [research/README.md](research/README.md)                         | 仅作证据                       |
| 读用户手册（后期）               | [user/README.md](user/README.md)                                 | 面向用户                       |

一句话：`product/` 定方向，`design/` 定验收，`architecture/` 讲约定，`adr/` 约束决策，`plans/` 跟踪实施，`arts/` 是参考示意图，`research/` 只作证据。

## 约定

- 全项目遵循[开发期兼容约定](adr/0015-pre-release-compatibility.md)。首次对外发布前可以直接调整自有格式与接口，已有数据仍须保护。具体改法见[开发约定](development/conventions.md#开发期变更)。
- 文档开头不写状态、日期等元数据；需要时只记在所在目录的索引表里（如 ADR 索引）。
- 新增文档必须在所在目录的 `README.md` 登记。
- 调研文档带日期，会过时；结论写进 ADR 或 architecture。
- **契约写在代码里**：字段、类型、校验规则以代码中的类型、schema 和测试为准，可生成 JSON Schema 与接口参考；文档只解释行为和原因，不复述字段清单。

## 当前阶段

项目处于 pre-alpha 阶段。试用请先看[书库与文件操作](product/features/library.md)、[写作与阅读](product/features/editor.md)、[搜索与快速跳转](product/features/search.md)和[普通文档](product/features/documents.md)。功能进度、待办和验证记录见[开发索引](development/README.md)。
