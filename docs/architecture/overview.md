# 架构总览

## 分层

```
┌─ Tauri 2 应用（桌面 / 移动共用）
│  WebView
│  ├─ Vue 3 界面层（@loreapp/ui）
│  │    书库侧栏 · 标签页 · 状态栏 · 右侧面板 · 设置 · Mod 管理
│  ├─ @loreapp/kernel（Mod 运行时，Cordis 4）
│  │    ctx · 服务 · 内核功能 · 官方 Mod · 第三方 Mod · 热重载 · 原版模式
│  ├─ @loreapp/editor-kernel（CM6：章节写作视图 / 普通文档视图两套配置）
│  ├─ @loreapp/ui-slots + ui-renderer-vue（类型化 slot，Vue 组件渲染）
│  └─ @loreapp/host（HostBridge）：界面层访问 Tauri / Rust 核心的唯一入口
│
│  Tauri IPC（带类型的命令和事件）
│
└─ Rust 侧（apps/app/src-tauri 薄壳 + crates/*）
   ├─ lore-core        书库内容模型、md / txt 编解码、导入导出转换、原子写、快照
   ├─ lore-vault       书库扫描、书籍标记与普通目录识别、文件监听（notify）、冲突处理、增量更新
   ├─ lore-index       SQLite（FTS5）索引、字数、搜索
   ├─ lore-automation  自动化总线、自动化网关、权限、审计、MCP 服务、本地 RPC
   └─ 平台适配          文件对话框、安全存储、移动原生插件（Kotlin / Swift）

外部：Claude Desktop / Claude Code / Codex 等 MCP 客户端 · 脚本 · CLI `lore`
```

## 原则

- **文件即真相**：书库是用户的本地文件夹。小说按 `书/正文/` 存成 `.md` 章节；书内正文外的目录以及其他位置的 `.md` 是普通文档。导入 TXT 时自动拆分卷 / 章并生成 `.md`，原 TXT 不受影响，导入后不再被引用。SQLite 索引、搜索、字数都是可删除重建的缓存。
- **提交与核对分离**：所有结构变更经 `VaultMutation` 与统一回执确认发布，目录扫描、标签刷新和提示展示失败不会把已写入的操作变成“需要重试”；确认与清理绑定到具体来源、文件身份和恢复记录，未知数据保留并提示另存。
- **书的 `.lore/` 属于书**：书籍标记、恢复日志以及后续的快照、高亮配套放在书目录的 `.lore/`，随书移动和同步；普通目录不创建 `.lore/`。
- **Rust 负责重活与校验**：编码探测、无损保存、原子写、文件监听、索引与搜索、快照、自动化网关和权限检查都在 Rust；WebView 出问题不影响落盘。
- **WebView 负责界面和 Mod 运行时**：Vue 管界面，CM6 管文本，Cordis 管 Mod；Mod 能改界面和编辑器。
- **一条数据通路**：界面和 Mod → HostBridge → Rust 命令；事件由 Rust 推送或 Mod 运行时内部广播。界面层不直接碰文件系统。写入、清理和恢复命令使用统一的请求 / 回执协议，区分已提交、明确拒绝与未确认；后续扫描或界面失败不撤销已确认的发布结果，见 [ADR-0017](../adr/0017-vault-mutation-evidence-and-draft-safety.md)。
- **两侧各自独立**：TS 侧不感知 Tauri；Rust crates 不依赖 Tauri，CLI 和测试可直接复用。
- **来源确认与草稿保全**：改名、删除、改标题先用用户当前看到的书库树和已打开文档版本生成来源凭据，宿主在提交锁内复核目标占用与相关数据；无法确认归属的草稿、损坏或未知记录、未决改名计划保留原件并提示另存。可归属但无法核对的改名计划须经二次确认并先归档原始字节为证据，才解除写入隔离；来源不明、多项或非普通文件只保留提示。字段与行为见 [rust-core.md](rust-core.md)、[frontend.md](frontend.md) 与 [mobile.md](mobile.md)。
- **一章 / 一文档一个编辑文档**：不把整本书读进内存。

## 内容模型与编辑模式

- **书（小说）**只放在书库顶层，结构为书 → 卷（可选）→ 章；`正文/` 下的 `.md` 是章节，使用章节语法（标题、粗体、斜体、段落）。写作视图直接显示格式效果（所见即所得），不设单独的 Markdown 预览；右侧“预览”是手机阅读预览。
- **普通目录和普通文档**可在书库根目录、任意普通目录或书目录的 `正文/` 以外创建；普通目录可任意嵌套。普通文档的完整 Markdown（CommonMark + GFM）所见即所得编辑是后续目标；当前阶段先提供基础原文编辑，原始 HTML 按文本显示，frontmatter 不特殊解析。
- 两类文件按路径决定编辑模式，共用 CM6 / EditorKernel 基础，但使用独立的解析器、装饰配置和验收项（ADR-0006、0007）。
- 导入导出按目标区分：TXT 导入为书会拆分卷 / 章，导入为普通文档保持单文档；Markdown 导入为普通目录保留完整 Markdown，导入为书规范化到章节语法。规则见 [data-model.md](data-model.md)。

## 关键流程

**打开并编辑一章**

```
点章节 → 界面 → ctx.documents.open() → 内核经注入的 DocumentStore（界面用 VaultStorage 适配）→ Rust open_file（二进制帧带请求标识、路径、版本、文件身份与 kind，HostBridge 核对）
→ editor 服务把 open 事件转给 EditorKernel，由它建立 EditorState 并挂载章节写作视图
→ 打字在 CM6 内部完成（不走 IPC，不触发 Vue 重渲染）
→ 停止输入后，documents 服务经 DocumentStore.save() → VaultStorage.save 提交 checked 基线与文件身份 → Rust save_file（Request / Reply 与 WriteOutcome：同步暂存、核对 mtime / 原始字节哈希 / 文件身份、原子替换）→ 回执写入文档状态并显示“已保存”
```

普通文档走同样的 HostBridge / EditorKernel 流程；当前阶段挂载原文编辑配置，完整 Markdown 解析后续接入。

**外部修改了文件**

```
文件管理器或外部 Agent 改了 .md
→ 桌面 Rust 文件监听收到变化，防抖后通知界面（移动端回前台重扫）
→ 该章没有未保存修改：自动重载并刷新树 / 索引；有修改：保留本地、写恢复日志并提示冲突
```

外部自动重载等待输入法组字提交并在读盘后复查；恢复日志 / 注册 / 监听失败会显示提示并降级。冲突出口为“覆盖磁盘 / 加载磁盘版本”（外部删除后可重建，父目录需存在），本地恢复记录模式还可“另存为新文档”并保留原冲突标签、原稿和草稿；覆盖失败显示实际拒绝原因并保留冲突状态。编码 / 放弃与恢复提示由用户决定；冲突合并留待后续。

**AI 或外部 Agent 修改**

```
外部 Agent（MCP / CLI）→ Rust 自动化网关（校验令牌和权限）
→ Rust 能处理的直接执行；编辑器或界面操作转给 WebView
→ propose_edit：返回 diff → 用户接受 → CM6 事务 → 保存 → 记录来源 → 可回退
```

## 进程与线程

- **Rust 主进程**：窗口与事件循环；异步命令跑在 tokio；索引、全文搜索、大文件解码放阻塞线程池；SQLite 用连接池；文件监听合并（防抖）事件后再发给前端。
- **WebView**：Vue 界面层、CM6、Mod 运行时和所有 Mod；不整本加载书；目录用虚拟列表；输入法组字期间冻结 Mod 装饰。
- **大块数据**：章节正文由 `open_file` 以二进制帧返回，不走 JSON；TXT 导入在 Rust 内读取源文件。
- **单实例**：桌面端只运行一个 App；CLI 和 MCP 连到它，避免同时写同一个文件。
- **移动端**：单窗口；Android 11+ 软键盘通过 IME inset 收缩内容区并同步键盘可见状态（`MainActivity` 设置 `SOFT_INPUT_ADJUST_NOTHING`，旧版本保留 `adjustResize`）；回到前台时增量重扫（移动端文件监听不可靠）；TTS、分享接收、文件选择用少量原生插件。

## 存储位置

```
<书库文件夹>/                  用户可见、可同步，离开 Lore 也能用
  书名/
    正文/第1章 xxx.md          章节（章节语法）
    正文/第一卷/第1章 xxx.md   卷（可选）
    设定/人物.md               普通文档（完整 Markdown）
    灵感.md                    书目录下的普通文档
    .lore/                     书内数据：book.json、恢复日志
                               （快照、高亮为后续约定；删除不损书稿，但会失去书籍标记和恢复能力）
  普通目录/                    任意多层级，可放普通文档
    笔记.md
  随笔.md                      书库根目录的普通文档
<应用数据目录>/
  index.sqlite                 缓存：章节 / 文档、字数、全文索引、快照索引（后续接入）
  recovery/<书库ID>/            普通文档的未保存恢复日志（按书库 ID 和相对路径隔离）
  rename/<书库ID>/             跨位置改名计划（未完成时在界面显式核对）
  rename-abandoned/<书库ID>/   已显式放弃的计划原件与持久回执
  saf-* / saf-transfer/        独立 SAF 验证包的私有记录、计划与传输暂存
  installed-mods/<包名>/<版本>/ 第三方 Mod 安装包（官方包随应用内嵌）
  modpacks/                    已安装整合包记录（后续接入）
  config.json                  设备身份与书库注册表
  credentials/                 凭据（系统钥匙串 / 安全存储，后续接入）
```

完整布局和异常布局规则见 [data-model.md](data-model.md)；其中索引、快照 / 高亮、整合包安装与凭据存储尚未实现，目标布局与实际进度见该文档和 [development/README.md](../development/README.md)。

## 扩展方式（摘要）

- **内置功能**：书库、小说与普通目录 / 文档、章节写作视图、普通文档视图、阅读、搜索、快照和设置默认启用、不可卸载，内部也按 Mod 方式接入同一套 API。
- **Mod**：底层是 Cordis 插件，在 WebView 中运行，拿到完整 `ctx`；热重载依靠 `ctx.effect` 自动清理（ADR-0002、0003）。
- **界面**：类型化 slot，共五种（single / list / keyed / chain / hoc），Vue 组件实现；主题和图标可注册；`hoc` 可以包裹现有界面。
- **编辑器**：通过 `ctx.editor` 注册 CM6 扩展、命令和装饰数据；章节写作视图与普通文档视图分开配置，输入法组字期间冻结装饰。普通文档的 Markdown 解析器已定为 `@lezer/markdown`（ADR-0009，接入普通文档视图时启用；章节语法当前由 `editor-kernel` 自带逐行解析器实现）。
- **垂直功能也是 Mod**：专注、字数目标、统计、AI 助手、额外主题由官方 Mod 提供，与第三方同一套 API。
- **AI 自动化**：所有能力只在自动化总线定义一次，MCP 和 CLI 是适配层，App 内 AI 用工具注册表（ADR-0005）。
- **分发**：Mod 商店、签名和自动更新属于可选云端服务，由 `distribution.md`（待写）补充；离线可用 `.modpack` 安装。
