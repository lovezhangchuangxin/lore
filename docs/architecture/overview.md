# 架构总览

## 分层

```
┌─ Tauri 2 应用（桌面 / 移动共用）
│  WebView
│  ├─ Vue 3 界面层（@loreapp/ui）
│  │    书库侧栏 · 标签页 · 状态栏 · 右侧面板 · 章节排版 · Mod 插槽
│  ├─ @loreapp/kernel（Mod 运行时，Cordis 4）
│  │    ctx · 服务 · 内核功能 · 官方 Mod · 第三方 Mod · 热重载 · 原版模式
│  ├─ @loreapp/editor-kernel（CM6：章节写作视图 / 普通文档视图两套配置）
│  ├─ @loreapp/ui-slots + ui-renderer-vue（类型化 slot，Vue 组件渲染）
│  └─ @loreapp/host（HostBridge）：界面层访问 Tauri / Rust 核心的唯一入口
│
│  Tauri IPC（带类型的命令和事件）
│
└─ Rust 侧（apps/app/src-tauri 薄壳 + crates/*）
   ├─ lore-core        路径与文本编解码、原子写、IPC 回执
   ├─ lore-vault       书库扫描、导入、文件操作、文件监听、恢复与冲突处理
   ├─ lore-mods        官方 Mod 构建输入与 Mod 文件读取
   ├─ lore-index       SQLite 搜索缓存、字面匹配与上下文
   ├─ lore-automation  自动化总线、网关、权限和审计（规划）
   └─ 平台适配          文件对话框、移动原生插件

规划中的外部接入：MCP 客户端 · 脚本 · CLI `lore`
```

## 原则

- **文件即真相**。书库是本地文件夹，正文与笔记写在 Markdown 文件中。导入保留源文件，后续编辑只写入书库。SQLite 搜索缓存可由文件重建。
- **提交与核对分离**：所有结构变更经 `VaultMutation` 与统一回执确认发布，目录扫描、标签刷新和提示展示失败不会把已写入的操作变成“需要重试”；确认与清理绑定到具体来源、文件身份和恢复记录，未知数据保留并提示另存。
- **书的 `.lore/` 属于书**：书籍标记、恢复日志以及后续的快照、高亮配套放在书目录的 `.lore/`，随书移动和同步；普通目录不创建 `.lore/`。
- **Rust 负责文件与校验**。编码探测、无损保存、原子写和文件监听由 Rust 实现。跨文件检索也在 Rust 后台执行。快照与自动化网关仍在规划中。
- **WebView 负责界面和 Mod 运行时**：Vue 管界面，CM6 管文本，Cordis 管 Mod；Mod 能改界面和编辑器。
- **一条数据通路**：界面和 Mod → HostBridge → Rust 命令；事件由 Rust 推送或 Mod 运行时内部广播。界面层不直接碰文件系统。写入、清理和恢复命令使用统一的请求 / 回执协议，区分已提交、明确拒绝与未确认；后续扫描或界面失败不撤销已确认的发布结果，见 [ADR-0017](../adr/0017-vault-mutation-evidence-and-draft-safety.md)。
- **两侧各自独立**：TS 侧不感知 Tauri；Rust crates 不依赖 Tauri，CLI 和测试可直接复用。
- **来源确认与草稿保全**：改名、删除、改标题先用用户当前看到的书库树和已打开文档版本生成来源凭据，宿主在提交锁内复核目标占用与相关数据；无法确认归属的草稿、损坏或未知记录、未决改名计划保留原件并提示另存。可归属但无法核对的改名计划须经二次确认并先归档原始字节为证据，才解除写入隔离；来源不明、多项或非普通文件只保留提示。字段与行为见 [rust-core.md](rust-core.md)、[frontend.md](frontend.md) 与 [mobile.md](mobile.md)。
- **一章 / 一文档一个编辑文档**：不把整本书读进内存。

## 内容模型与编辑模式

- **小说**位于书库顶层。只有 `<书>/正文/*.md` 和 `<书>/正文/<卷>/*.md` 按章节语法显示，支持标题、强调和逐段排版。
- **普通文档**使用 CommonMark 与 GFM。原始 HTML 按文字显示，frontmatter 没有专门的处理。
- 宿主按路径给出文件类型。两类文件共用一个编辑器，桌面直接读写排版后的正文，手机用只读状态防止误输入。语法、装饰和主题按类型配置。详见[写作与阅读](../product/features/editor.md)。
- TXT 可拆章导入为书，单个 TXT 或 Markdown 可导入为文档。Markdown 目录、导入为书和导出尚在规划，见[转换规则](data-model.md#4-导入与导出转换)。

## 关键流程

**打开并编辑一章**

```
点章节 → 界面 → ctx.documents.open() → 内核经注入的 DocumentStore（界面用 VaultStorage 适配）→ Rust open_file（二进制帧带请求标识、路径、版本、文件身份与 kind，HostBridge 核对）
→ editor 服务把 open 事件转给 EditorKernel，由它建立 EditorState 并挂载章节写作视图
→ CM6 处理输入，界面订阅必要的命令和文档状态
→ 停止输入后，documents 服务经 DocumentStore.save() → VaultStorage.save 提交 checked 基线与文件身份 → Rust save_file（Request / Reply 与 WriteOutcome：同步暂存、核对 mtime / 原始字节哈希 / 文件身份、原子替换）→ 回执写入文档状态并显示“已保存”
```

普通文档走同样的 HostBridge / EditorKernel 流程。宿主根据书库中的位置确定类型，编辑器据此切换语法和样式。

**外部修改了文件**

```
文件管理器或外部 Agent 改了 .md
→ 桌面 Rust 文件监听收到变化，防抖后通知界面（移动端回前台重扫）
→ 干净文档自动重载并刷新目录树；有修改：保留本地、写恢复日志并提示冲突
```

外部自动重载等待输入法组字提交并在读盘后复查；恢复日志 / 注册 / 监听失败会显示提示并降级。冲突出口为“覆盖磁盘 / 加载磁盘版本”（外部删除后可重建，父目录需存在），本地恢复记录模式还可“另存为新文档”并保留原冲突标签、原稿和草稿；覆盖失败显示实际拒绝原因并保留冲突状态。编码 / 放弃与恢复提示由用户决定；冲突合并留待后续。

**AI 或外部 Agent 修改（规划）**

```
外部 Agent（MCP / CLI）→ Rust 自动化网关（校验令牌和权限）
→ Rust 能处理的直接执行；编辑器或界面操作转给 WebView
→ propose_edit：返回 diff → 用户接受 → CM6 事务 → 保存 → 记录来源 → 可回退
```

## 进程与线程

- **Rust 主进程**负责窗口与事件循环。桌面使用单实例，再次打开时聚焦已有窗口。文件操作放到阻塞线程池，桌面文件监听合并变化后通知前端。`open_file` 以二进制帧返回正文，TXT 导入在 Rust 内读取源文件。
- **WebView**运行 Vue、CM6 与所有 Mod。按打开的文件维护编辑状态，组字期间冻结装饰。目录虚拟列表仍在规划。
- **移动端**使用单窗口。Android 通过 IME inset 调整显示区域，回到前台重扫。键盘与原生接入见[移动端架构](mobile.md)。
- **后续规划**包括字数索引、CLI 与 MCP 接入、移动端分享接收和朗读。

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
  search/<书库 ID>.sqlite      搜索缓存，可删除重建
  recovery/<书库ID>/            普通文档的未保存恢复日志（按书库 ID 和相对路径隔离）
  rename/<书库ID>/             跨位置改名计划（未完成时在界面显式核对）
  rename-abandoned/<书库ID>/   已显式放弃的计划原件与持久回执
  saf-* / saf-transfer/        独立 SAF 验证包的私有记录、计划与传输暂存
  installed-mods/<包名>/<版本>/ 第三方 Mod 安装包（官方包随应用内嵌）
  modpacks/                    已安装整合包记录（后续接入）
  config.json                  设备身份与书库注册表
  credentials/                 凭据（系统钥匙串 / 安全存储，后续接入）
```

完整布局和异常布局规则见 [data-model.md](data-model.md)；其中快照 / 高亮、整合包安装与凭据存储尚未实现，目标布局与实际进度见该文档和 [development/README.md](../development/README.md)。

## 扩展方式（摘要）

- **内置功能**包括书库、小说与普通目录、章节和文档的编辑与阅读、[搜索与快速跳转](../product/features/search.md)。快照和完整设置页仍在规划中。
- **Mod**：底层是 Cordis 插件，在 WebView 中运行，拿到完整 `ctx`；热重载依靠 `ctx.effect` 自动清理（ADR-0002、0003）。
- **界面**：类型化 slot，共五种（single / list / keyed / chain / hoc），Vue 组件实现；主题和图标可注册；`hoc` 可以包裹现有界面。
- **编辑器**：通过 `ctx.editor` 注册 CM6 扩展、命令和装饰数据；章节写作视图与普通文档视图分开配置，输入法组字期间冻结装饰。普通文档通过 CM6 语言扩展接入 `@lezer/markdown`（ADR-0009），章节语法由 `editor-kernel` 自带的逐行解析器实现。
- **后续扩展**。专注模式、字数目标、AI 助手等功能通过 Mod 提供。自动化总线与 CLI、MCP 的关系见 ADR-0005。Mod 商店、签名、更新和离线整合包属于分发规划。
