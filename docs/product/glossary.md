# 术语表

文档、界面文案和代码命名都以这里为准；新增术语先改这里。

## 产品与数据

| 术语 | 英文 / 代码 | 含义 |
|---|---|---|
| **Lore** | Lore | 本应用名。npm 组织 `@loreapp`，命令行 `lore` |
| **书库** | Vault | 用户选定的本地文件夹，放小说和普通目录 / 文档；每本书的 `.lore/` 在书目录内，应用设置、Mod 和缓存不在这里 |
| **书（小说）** | Book | 书库顶层的书目录，结构为 书 → 卷（可选）→ 章；目录内有 `正文/` 和隐藏的 `.lore/`，也可以放普通目录和文档 |
| **书 / 卷 / 章** | Book / Volume / Chapter | 小说的规范结构；卷可省略；一章一个 `.md` 文件，使用受限 Markdown 子集 |
| **普通目录** | Folder | 可任意嵌套的目录，用于知识库 / 资料；里面的 `.md` 是普通文档 |
| **普通文档** | Document | 不在书的 `正文/` 下的 `.md` 文件；支持完整 Markdown（CommonMark + GFM），用文档视图编辑 |
| **TXT 导入** | — | 读取 TXT 生成 `.md`；导入为书时拆分卷 / 章，导入为普通文档时作为单个文档；原 TXT 不被修改，导入后应用不再引用或跟踪它 |
| **正文** | — | 每本书放正文章节的文件夹，如 `玄鉴仙族/正文/第1章 初入.md` |
| **写作视图** | Writing View | 章节的所见即所得编辑视图：标题、粗体、斜体直接显示效果，支持缩进、网格、高亮等 |
| **文档视图** | Document View | 普通文档的所见即所得编辑视图，支持完整 Markdown；与章节的写作视图分开配置 |
| **章节语法** | Chapter Markdown | 章节 `.md` 允许的 Markdown 子集：标题（`#`–`###`）、粗体、斜体、段落；其他语法按普通文本处理（见 ADR-0006） |
| **源码模式** | Source Mode | 查看和手工编辑 Markdown 原文的视图（章节和普通文档都可用）；日常编辑使用各自的所见即所得视图 |
| **阅读模式** | Reading Mode | 独立的只读渲染和分页阅读界面 |
| **手机预览** | Phone Preview | 按手机尺寸、外形和滚动 / 翻页模式查看当前章阅读效果的面板；不是 Markdown 预览 |
| **快照** | Snapshot | Rust 侧保存的章节历史版本，可恢复；存放在所在书目录的 `.lore/` 里，随书移动和同步，不属于缓存 |
| **派生缓存** | Derived Cache | SQLite 索引、字数、搜索索引等，随时可以删除重建 |

## Mod 体系

| 术语 | 英文 / 代码 | 含义 |
|---|---|---|
| **Mod** | Mod | 给 Lore 加功能、改界面、改编辑器的 JS/ESM 包，运行在 Cordis 上。**对外文案不叫插件、扩展** |
| **整合包** | Modpack | 一组固定精确版本的 Mod + 可选推荐设置；一键安装，可导出分享 |
| **Mod 商店** | Mod Market | 浏览、搜索、安装 Mod 和整合包的地方（不叫“创意工坊”）；可选的云端服务，离线不影响本地功能 |
| **官方 / 认证 / 社区 Mod** | Official / Verified / Community | 三档信任标签：第一方维护；第三方经审核签名；任何人发布、无审核 |
| **原版模式** | Vanilla Mode | 不加载第三方 Mod 的启动模式；可选择同时停用官方 Mod |
| **Mod 清单** | `lore.mod` | `package.json` 的顶层 npm 字段加 `lore.mod` 字段；字段以 `@loreapp/mod-api` 的 schema 为准 |
| **权限（声明）** | Permissions | Mod 清单里声明的所需能力（如读写书库、联网），只用于安装提示和审核，**不在运行时拦截** |
| **热重载** | Hot Reload | 不重启应用就能启用、禁用或替换 Mod，并自动清理旧注册 |
| **slot** | Slot | 应用界面上预留给 Mod 插内容的位置，入参类型由应用定义；共 single / list / keyed / chain / hoc 五种（hoc 用于包裹现有组件） |

## 编辑器

| 术语 | 英文 / 代码 | 含义 |
|---|---|---|
| **编辑器内核** | EditorKernel（`@loreapp/editor-kernel`） | 封装 CodeMirror 6 的纯 TS 内核，不依赖 Vue |
| **组字** | Composition | 输入法里拼音已打、字还没上屏的状态 |
| **装饰** | Decoration | 叠加在编辑器上的高亮、网格线等视觉元素；输入法组字期间暂停更新 |

## 内核与架构

| 术语 | 英文 / 代码 | 含义 |
|---|---|---|
| **内核（产品）** | Kernel | 应用自带的最低限度功能：书库与文件、章节写作、普通 Markdown 文档、阅读、搜索、快照、设置 |
| **内置功能** | Built-in | 内核里的基础功能，内部同样按 Mod 方式接入同一套 API；默认启用、不可卸载，与可禁用、卸载的官方 Mod 区分 |
| **Mod 运行时** | `@loreapp/kernel` | Cordis 接入、宿主服务、Mod 生命周期、热重载和错误处理 |
| **Cordis** | `cordis` | 提供 `ctx`、服务、`inject`、事件和可逆副作用的插件框架（MIT） |
| **可逆副作用** | Effect / Disposer | 通过 `ctx.effect()` 等注册的资源，Mod 卸载或热重载时自动撤销 |
| **宿主** | Host | 加载 Mod 的应用本体（Rust 核心 + Mod 运行时），与 Mod 相对 |
| **宿主桥** | HostBridge（`@loreapp/host`） | 界面层访问 Tauri / Rust 核心的唯一入口；只有它引用 Tauri API |
| **Rust 核心** | `crates/*` | 文件、编码、原子写、监听、索引、快照、自动化网关 |
| **自动化总线** | Automation Bus | Rust 侧定义的全部带类型命令、查询和事件，是唯一契约来源；MCP、CLI 和工具注册表都是它的适配层 |
| **自动化网关** | Automation Gateway | `lore-automation` 中把总线暴露给 MCP / CLI、并校验令牌和权限的 Rust 组件 |
| **工具注册表** | Tool Registry | 宿主和 Mod 向 AI 提供工具的注册表 |
| **propose_edit** | — | AI 修改文档的默认方式：先给 diff，用户接受后提交，可撤销 |
| **dsh** | DeepSeek Harness | 参考的开源 Agent 项目；它的 Cordis 插件设计见调研文档 |
| **Rune** | Rune | OpenCode Desktop 的 Rust 原生界面框架；已评估，目前不采用（见 ADR-0001） |

## 工程约定

- 第一方包和官方 Mod 使用 `@loreapp/*` 与 `@loreapp/mod-*`，第三方不得占用。
- **ADR**：`docs/adr/` 中的决策记录，编号只增不改。
- **契约**：字段、类型和校验规则写在代码里（类型、schema、测试），并可由代码生成 JSON Schema 和接口参考；文档不重复字段清单。
