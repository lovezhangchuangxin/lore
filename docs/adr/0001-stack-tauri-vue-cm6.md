# ADR-0001: 技术栈 —— Tauri 2 + Vue 3 + TypeScript + pnpm monorepo + CodeMirror 6 + Rust + Cordis 4

> 已被 ADR-0010 取代：技术栈固定为 Tauri 2，性能验证推迟到性能优化后统一测量。

## 背景

Lore 的约束：

- 开源免费、本地优先；书库是本地文件夹，内容只存 Markdown / TXT。
- 一套代码覆盖桌面与移动，两端都要好用；优先 **macOS + Android**，Windows 随后，iOS 后续，Linux 可接受较差。
- 核心是长文编辑器：中文输入法体验至关重要，百万字级作品要流畅。
- Mod 必须是完整的 JS/TS 程序，能改功能、UI 和编辑器，支持热重载。
- 排除 Electron；依赖用最新稳定版。
- 旧项目 Lore.app（Flutter）因插件扩展难、移动端适配难、中文输入法问题而放弃。

调研结论（2026-12-21，见 `docs/research/`）：

- **Rune**（OpenCode Desktop 迁入的 Rust 原生框架）：目前不适合做小说 App 的基座。未发布正式版；OpenCode Desktop 接入后 10 天内出现 12 个以上中文输入和字体问题；撤销上限 128 步 / 1MiB，长文结构未完成；插件语言是受限 JS 子集且没有编辑器扩展 API；移动端没有先例。
- **Go 框架**：Wails v3 最接近，但 2026-10 才发布稳定版，移动端仍是实验性，输入法问题与 Tauri 同类；Fyne / Gio / Cogent 在输入法、编辑器、JS 插件三方面都不满足。
- **Flutter**：桌面输入法仍有多项未关闭的问题；没有 JS 运行时，界面类插件要自建桥接层。
- **AI 编程 App**：Electron 仍占多数，但 Tauri 2 有 Cline Desktop、Qwen Code Desktop 等迁入案例；Readest 证明 Tauri 2 可以上架包括 iOS 在内的多平台。
- **开源小说软件**：没有“开源 + 本地明文 + 中文长篇 + 强插件”的直接竞品；Tauri 2 的主要风险是 WebView 层的中文输入法问题，已列为首轮真机验证项。

## 决定

| 层         | 选型                                                                                                |
| ---------- | --------------------------------------------------------------------------------------------------- |
| 应用框架   | **Tauri 2**（桌面 + 移动同一套，选型时为 2.13.x）                                                   |
| 前端       | **Vue 3 + TypeScript + Vite**                                                                       |
| 编辑器     | **CodeMirror 6**（直接用 `@codemirror/*` 子包，自封装 `EditorKernel`；不用停更的 `vue-codemirror`） |
| Mod 运行时 | **Cordis 4**（先用上游 `cordis@4`，见 ADR-0002）                                                    |
| 仓库       | **pnpm monorepo**（包名 `@loreapp/*`）+ Cargo workspace                                             |
| 核心服务   | **Rust**：文件、编码、原子写、监听、SQLite 索引、快照、自动化网关                                   |
| 平台顺序   | macOS → Android → Windows → iOS → Linux（基本可用即可）                                             |

关键约定：

1. 界面层只通过 `@loreapp/host` 访问 Tauri / Rust 核心；其他代码不直接引用 Tauri API。
2. `EditorKernel` 是纯 TS、不依赖 Vue 的编辑器内核，负责 EditorState、CM6 扩展、事务、撤销和输入法保护；Vue 组件只负责挂载和销毁。
3. 一章一个 CM6 文档，不把整本书放进一个文档；目录用虚拟列表；索引和字数在 Rust 侧完成。
4. 优先单主窗口，避开多窗口切换导致的输入法候选框错位；额外窗口只作为桌面端可选功能。
5. 首轮真机验证做输入法和性能测试，作为是否继续使用 Tauri 2 的判断依据（`docs/design/ime-matrix.md`）。

## 理由

- **一个框架覆盖五个平台**（macOS、Windows、Linux、Android、iOS），Rust 核心共享；Tauri 2 有真实的跨端上架案例。
- **Web 技术栈是 Mod 生态的前提**：Mod 用 JS 写，可操作 DOM、Vue 组件和 CM6；自绘框架做不到同样灵活。
- 主要平台用两种 WebView 引擎：Windows 和 Android 是 Chromium，macOS 和 iOS 是 WebKit；Linux 用 WebKitGTK，差异可以接受。
- Rust 适合文件编解码、原子写、文件监听、全文搜索等本地重活，CLI 和自动化网关也能复用。

## 后果

**好处**：桌面和移动共用大部分代码；安装包比 Electron 小得多；直接使用成熟编辑器与浏览器输入路径；Mod 作者只需会 TS/JS。

**代价**：

- WebView 由系统提供。Windows 10 可能需要补装 WebView2，旧 Android 设备的 WebView 版本可能偏旧，macOS 的 WKWebView 绑定系统版本；需要最低版本检测。Cordis 用到 `Promise.withResolvers`，基线是 Android System WebView 119+、WKWebView / Safari 17.4+（ADR-0008）。
- 已知的 Tauri / WebView 中文输入法问题需要逐个处理：部分在 wry、tao 层打补丁，引擎层的只能在应用层绕过（如输入法代理输入层）。
- 极端滚动、动效和系统手势的上限不如原生；由 `docs/design/native-feel.md` 控制取舍。
- 移动端仍有少量 Kotlin/Swift 代码（文件选择、分享接收、TTS 等）。
- 如果首轮真机验证中中文输入法失败且绕过成本过高，需要重新评估应用框架。

## 备选方案与否决理由

| 方案                 | 理由                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------- |
| Electron + Capacitor | 体积、内存大，已明确排除                                                              |
| Rune                 | 未发布正式版；中文输入问题多；长文能力不完整；插件 API 受限；移动端无先例；列为观察项 |
| Wails v3（Go）       | 移动端实验性；输入法问题同源；生态和维护者规模更小                                    |
| Fyne / Gio / Cogent  | 自绘界面在输入法、编辑器、JS 插件三方面都不满足                                       |
| Flutter              | 旧项目失败的原因没有改变：没有 JS 运行时，插件要自建桥接，桌面输入法问题仍在          |
| 三端原生             | 三套代码，Mod 无法统一                                                                |

## 重评触发条件

满足任一条件就新写 ADR 重新评估应用框架：

1. 首轮真机验证中中文输入法失败：macOS 或 Android 上，即使用输入法代理输入层也无法做到候选框跟随、不丢字、可撤销。
2. Tauri 2 移动端出现无法绕过的阻断问题（如上架受阻、关键能力缺失）。
3. Rune 发布稳定版且 API 稳定；连续 3 个月无新的中文输入问题报告；提供编辑器扩展和第三方插件机制；有非 OpenCode 的长文或移动端上架案例。
4. 产品方向根本改变（例如放弃移动端）。

## 参考

`docs/research/agent-app-frameworks.md`、`docs/research/oss-novel-software.md`、`docs/design/ime-matrix.md`、`docs/design/native-feel.md`、`docs/design/performance-budgets.md`
