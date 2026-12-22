# 架构总览

## 分层

```
┌─ Tauri 2 应用（桌面 / 移动共用）
│  WebView
│  ├─ Vue 3 界面层（@loreapp/ui）
│  │    书库侧栏 · 标签页 · 状态栏 · 右侧面板 · 设置 · Mod 管理
│  ├─ @loreapp/kernel（Mod 运行时，Cordis 4）
│  │    ctx · 服务 · 内核功能 · 官方 Mod · 第三方 Mod · 热重载 · 原版模式
│  ├─ @loreapp/editor-kernel（CM6 状态 / 事务 / 扩展 / 输入法保护 / 高亮 / 撤销）
│  ├─ @loreapp/ui-slots + ui-renderer-vue（类型化 slot，Vue 组件渲染）
│  └─ @loreapp/host（HostBridge）：界面层访问 Tauri / Rust 核心的唯一入口
│
│  Tauri IPC（带类型的命令和事件）
│
└─ Rust Host（apps/app/src-tauri 薄壳 + crates/*）
   ├─ lore-core        领域模型、md / txt 编解码、原子写、快照
   ├─ lore-vault       书库扫描、章节解析、文件监听（notify）、冲突处理、增量更新
   ├─ lore-index       SQLite（FTS5）索引、字数、搜索
   ├─ lore-automation  自动化总线、自动化网关、权限、审计、MCP 服务、本地 RPC
   └─ 平台适配          文件对话框、安全存储、移动原生插件（Kotlin / Swift）

外部：Claude Desktop / Claude Code / Codex 等 MCP 客户端 · 脚本 · CLI `lore`
```

## 原则

- **文件即真相**：书库是用户的本地文件夹，一章一个 `.md`。导入 TXT 时自动拆分卷 / 章并生成 `.md` 文件，原 TXT 不受影响，导入后不再被引用。SQLite 索引、搜索、字数都是可删除重建的缓存。
- **Rust 负责重活与校验**：编码探测、无损保存、原子写、文件监听、索引与搜索、快照、自动化网关和权限检查都在 Rust；WebView 出问题不影响落盘。
- **WebView 负责界面和 Mod 运行时**：Vue 管界面，CM6 管文本，Cordis 管 Mod；Mod 能改界面和编辑器。
- **一条数据通路**：界面和 Mod → HostBridge → Rust 命令；事件由 Rust 推送或 Mod 运行时内部广播。界面层不直接碰文件系统。
- **两侧各自独立**：TS 侧不感知 Tauri；Rust crates 不依赖 Tauri，CLI 和测试可直接复用。
- **一章一个编辑文档**：不把整本书读进内存。

## 章节格式

章节是 Markdown 的受控子集：标题（`#`–`###`）、粗体、斜体、段落；表格、列表、引用、代码块、HTML、链接、图片、公式等不在写作视图解析，按普通文本显示。写作视图直接显示格式效果（所见即所得），不设单独的 Markdown 预览；右侧“预览”是手机阅读预览。导入导出按 `data-model.md` 的转换规则执行（ADR-0006）。

## 关键流程

**打开并编辑一章**

```
点章节 → 界面 → host.openChapter() → Rust 读文件（探测编码、核对 mtime）
→ EditorKernel 建立 EditorState 并挂载
→ 打字在 CM6 内部完成（不走 IPC，不触发 Vue 重渲染）
→ 停止输入后，documents 服务触发 host.saveChapter() → Rust 原子写 → 状态栏显示「已保存」
```

**外部修改了文件**

```
文件管理器或外部 Agent 改了 .md
→ Rust 文件监听收到变化，防抖后通知界面
→ 该章没有未保存修改：自动重载；有修改：提示冲突（保留本地 / 加载磁盘 / 合并）
```

**AI 或外部 Agent 修改**

```
外部 Agent（MCP / CLI）→ Rust 自动化网关（校验令牌和权限）
→ Rust 能处理的直接执行；编辑器或界面操作转给 WebView
→ propose_edit：返回 diff → 用户接受 → CM6 事务 → 保存 → 记录来源 → 可回退
```

## 进程与线程

- **Rust 主进程**：窗口与事件循环；异步命令跑在 tokio；索引、全文搜索、大文件解码放阻塞线程池；SQLite 用连接池；文件监听合并（防抖）事件后再发给前端。
- **WebView**：Vue 界面层、CM6、Mod 运行时和所有 Mod；不整本加载书；目录用虚拟列表；输入法组字期间冻结 Mod 装饰。
- **大块数据**：章节正文、TXT 分块用 Tauri 的二进制响应返回，不走 JSON。
- **单实例**：桌面端只运行一个 App；CLI 和 MCP 连到它，避免同时写同一个文件。
- **移动端**：单窗口；软键盘使用 `adjustResize`；回到前台时增量重扫（移动端文件监听不可靠）；TTS、分享接收、文件选择用少量原生插件。

## 存储位置

```
<书库文件夹>/                  用户可见、可同步，离开 Lore 也能用
  书名/正文/第1章 xxx.md
  ...
  .lore/                       书级数据：快照、高亮配套数据、未保存恢复日志
                               （删除不损书稿，但会失去历史和恢复能力）
<应用数据目录>/
  index.sqlite                 缓存：章节、字数、全文索引、快照索引，可删除重建
  mods/<包名>/<版本>/           已安装的 Mod
  modpacks/                    已安装整合包记录
  config.json                  应用设置
  credentials/                 凭据（系统钥匙串 / 安全存储）
```

## 扩展方式（摘要）

- **内置功能**：书库、编辑器、阅读、搜索、快照和设置默认启用、不可卸载，内部也按 Mod 方式接入同一套 API。
- **Mod**：底层是 Cordis 插件，在 WebView 中运行，拿到完整 `ctx`；热重载依靠 `ctx.effect` 自动清理（ADR-0002、0003）。
- **界面**：类型化 slot，共五种（single / list / keyed / chain / hoc），Vue 组件实现；主题和图标可注册；`hoc` 可以包裹现有界面。
- **编辑器**：通过 `ctx.editor` 注册 CM6 扩展、命令和装饰数据；输入法组字期间冻结装饰。
- **垂直功能也是 Mod**：专注、字数目标、统计、AI 助手、额外主题由官方 Mod 提供，与第三方同一套 API。
- **AI 自动化**：所有能力只在自动化总线定义一次，MCP 和 CLI 是适配层，App 内 AI 用工具注册表（ADR-0005）。
- **分发**：Mod 商店、签名和自动更新属于可选云端服务，由 `distribution.md`（待写）补充；离线可用 `.modpack` 安装。
