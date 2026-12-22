# AI 编程 Agent / IDE 类产品的技术栈调研

> **调研日期**：2026-12-21（下文所有"最新 / 当前"均指截至该日）
> **目的**：为我们规划中的开源、local-first 小说创作 + 阅读 App（桌面 Win/macOS 优先，之后 iOS/Android；需要丰富的 JS/TS 插件 API）提供桌面/移动技术选型参考。
> **范围**：Tauri 2、Electron、Rust 原生框架（Rune / GPUI 等）、Flutter 在"当前热门 AI 编程 Agent / IDE"中的实际使用情况。
> **姊妹报告**：Rune 本身的可行性由另一份报告 `rune-feasibility.md` 负责；本文对 Rune 只做"谁在用"的确认。

---

## 0. 方法与置信度标注

| 等级         | 含义                                                                                                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **确认**     | 有代码 / 构建产物 / 本机安装包内容等一手证据（本文标注"本机实测"的均来自对 `/Applications` 下已安装 App 的**只读**检查：`Info.plist`、Frameworks 目录、`otool -L`、`strings`、`app.asar` 头部 JSON） |
| **高度可信** | 官方文档 / 官方博客 / 负责人公开表态，或多个独立来源一致但无一手产物                                                                                                                                 |
| **推测**     | 仅凭体积、二手拆解或单一非官方来源；或明确标注"未确认"                                                                                                                                               |

取证手段：

1. **仓库文件**：用无 blob 浅克隆（`git clone --depth 1 --filter=blob:none --no-checkout`）+ `raw.githubusercontent.com` 读取各项目的 `package.json` / `Cargo.toml` / `tauri.conf.json` / `pnpm-workspace.yaml` / README（不消耗 GitHub API 配额）。
2. **本机安装包**：被调研对象中有 12 个恰好装在本机（ChatGPT/Codex、DeepSeek Harness、MiniMax Code、OpenCode、Cursor、Devin、Kiro、Kiro CLI、TRAE SOLO、ZCode、Zed、Obsidian），直接读 `.app` 包结构与二进制符号；另下载了 Amp 的 macOS DMG（13.6 MB）解包检查。
3. **npm registry**：核对 `@anthropic-ai/claude-code`、`@openai/codex`、`@deepseek-ai/dsh` 的最新版本、`bin` 与按平台拆分的 `optionalDependencies`。
4. **官方文档 / 博客 / changelog / 负责人发言**：见各节链接。
5. Star 数为 2026-12-21 从 GitHub 仓库页面抓取（`stargazerCount`），仅用于衡量热度。

> 注意产品家族区分：**Claude Code（CLI）≠ Claude Desktop（聊天客户端，现内含 Code 标签页）**；**Codex CLI ≠ Codex/ChatGPT 桌面端**；**Gemini CLI 正在被 Antigravity 取代**。结论都限定到具体产品形态。

---

## 1. Executive summary

1. **四条技术路线并存，Electron 仍是 AI Agent 桌面端的绝对主流**：Claude Desktop、ChatGPT/Codex 桌面端、DeepSeek Harness、MiniMax Code、Cursor、Windsurf/Devin、Kiro、TRAE SOLO、Goose、Kilo Desktop 全部是 Electron（多数为本机实测）。
2. **Tauri 2 在 2025–2026 年拿下了一批"新晋 / 中型"产品**：Cline Desktop（Tauri + Next.js + Bun sidecar）、Qwen Code Desktop（由 Electron 迁到 Tauri）、Jan（2025 年由 Electron 迁到 Tauri，Jan 团队公告的理由是"把 Jan 带到移动端"）。共同模式是 **"Tauri 薄壳 + 复用 Web UI + Node/Bun sidecar 跑 TS 核心 + 本地 HTTP 服务"**。
3. **Rust 自研 GPU 原生仍是极少数先行者**：OpenCode（2026-12-17 v2.6.0 从 Electron 迁到自研 Rune）、Zed（GPUI）、Warp（自研 WarpUI）；外加 Amp 的 macOS 端是原生 SwiftUI（本机实测仅 25 MB）。
4. **"去 Electron 化"是真的，但不是主流**：头部厂商 Anthropic、OpenAI、DeepSeek、MiniMax 都继续用 Electron；OpenAI 甚至为自家 Chromium 集成层 "Owl" 维护了一套 Electron API 兼容壳。Anthropic 负责人明确表示选 Electron 是因为团队熟悉、可与 Web 共享代码、"Claude 很擅长写它"。
5. **CLI/TUI 栈高度集中在三种**：Rust + ratatui（Codex）；TypeScript + Ink/React（Gemini CLI、Qwen Code、Claude Code 自研 Ink 分支）；TypeScript + OpenTUI（Cline、Kilo、OpenCode）。分发方式趋向 **单文件原生二进制**（Rust 编译，或 Bun 编译：Claude Code 212 MB、OpenCode 226 MB 均为本机实测）。
6. **插件机制收敛为三类叠加**：MCP（除 Aider 外几乎全员）、TS/JS 插件代码（OpenCode Psychoscript、DeepSeek Cordis、Amp、Kilo、Claude Code 插件 + hooks）、ACP（编辑器 / 外部 Agent 接入协议）。
7. **"本地 Host/Server + 前端客户端"是共同架构**：DeepSeek Harness、Codex（`app-server`）、Qwen（`qwen serve`）、OpenCode（`opencode serve`）都是 UI 通过本机回环 HTTP/WS 驱动一个本地服务进程，这正是桌面 / 移动 / Web 复用同一前端、并支持手机远程控制与 Agent 驱动的基础。

**对我们选型的 3 条启示**

- **启示 A**：如果"丰富 JS 插件 + 中文长文本富文本编辑 + AI 驱动开发效率"是第一优先级，**Web UI（Electron 或 Tauri）是行业验证最充分、人才与生态最厚的路线**；Rust 自研 GPU 框架在这个领域只有 2 个量产案例，且 Rune 的桌面版发布才 4 天。
- **启示 B**：无论选哪种壳，都应采用 **"本地核心服务 + 前端客户端"** 的分层（DSH/Codex/Qwen/OpenCode 一致）。这样壳可以替换（Electron ↔ Tauri ↔ 移动 WebView），插件 API 也可以稳定在本机协议之上。
- **启示 C**：体积和内存主要由"**你捆绑了什么**"决定，而不是壳本身。本机实测 Electron 阵营 482 MB–1.4 GB（捆绑 Python/Node/CLI 运行时的 DeepSeek、Codex 最大），而纯原生壳可到 25 MB（Amp）– 354 MB（OpenCode）。若选 Tauri，必须接受系统 WebView 的平台差异，并预留 sidecar 进程。

---

## 2. 对比大表

> 表中出现的体积均为 **macOS 已安装 `.app` 的 `du -sh`**（本机实测，2026-12-21）。Star 数为 2026-12-21 抓取值。

| 产品                             | 形态                                                                                 | 桌面壳 / 框架                                                                 | UI 技术                                                         | 核心语言 / 运行时                                                                                                         | 编辑器 / 终端组件                                                                                                                             | 插件机制                                                                                                                         | 证据（置信度）                                                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude Code**                  | CLI/TUI、VS Code 扩展、JetBrains 插件、桌面端（Claude Desktop 的 Code 标签页）       | CLI 无壳（Bun 编译单文件）；桌面端 **Electron**                               | CLI：React + 自研 Ink 分支 + Yoga；桌面端：Web 前端（Chromium） | TypeScript；**Bun 运行时**（本机二进制内嵌 "Bun v1.4.0"、JavaScriptCore）；桌面端另含 Rust（napi-rs）、Swift、Go 原生模块 | 终端渲染（双缓冲 ANSI 差分）；桌面端 xterm/pty 类终端（`pty.node`）                                                                           | Claude Code 插件（skills / hooks / MCP / subagents / commands，`.claude-plugin/`）、hooks（TS/JS/脚本）、MCP、Agent SDK          | 本机 `claude` 二进制符号；npm registry 按平台 `optionalDependencies`；官方文档；HN 上 Anthropic 两位负责人表态；第三方拆解（**确认 / 高度可信**）                                   |
| **Codex**（OpenAI）              | CLI/TUI、VS Code 扩展、JetBrains 集成、桌面端（Codex app → 并入新版 ChatGPT 桌面端） | **Electron 衍生的自研 Chromium 运行时 "Owl"**（框架改名为 "Codex Framework"） | React 19 + Vite（渲染层）                                       | CLI：**Rust**（`codex-rs`）；桌面端 Electron/Node + 捆绑 `codex` 二进制（`app-server` 模式）                              | TUI：**ratatui 0.30 + crossterm**；IDE：VS Code 扩展面板（Webview）                                                                           | 插件 = skills + MCP server（可带自定义 UI）+ 生命周期 hooks（`.codex-plugin/plugin.json`）；Rust `ext` 扩展 API；TS / Python SDK | `codex-rs/tui/Cargo.toml`；本机 ChatGPT.app 1.4 GB（`openai-codex-electron`、`forge:make:owl-shell`）；OpenAI 关于不开放桌面端源码的 issue（**确认**）                              |
| **MiniMax Code**                 | CLI/TUI、桌面 App、ACP 编辑器接入、TS/Python SDK                                     | **Electron 42.8**                                                             | Next.js / React（`out/_next`）                                  | TypeScript；Node 22.19+（CLI）；桌面端在进程内嵌同一套 `@mavis/*` TS 运行时                                               | TUI：**pi-tui**（vendored pi-mono）；桌面端内置终端（node-pty）                                                                               | Plugin V1 + Hooks、MCP（远程 OAuth）、Skills、QuickJS WASM `run_code`                                                            | `packages/tui/package.json`；官方文档"基于 Electron 构建"；本机 MiniMax Code.app 853 MB（**确认**）                                                                                 |
| **DeepSeek Harness**（`dsh`）    | Web UI、桌面 App、headless / ACP / SDK（**无 TUI**）                                 | **Electron 44** + electron-builder                                            | React 19 + Vite 6                                               | TypeScript；Node ≥24（桌面端以 `ELECTRON_RUN_AS_NODE` 跑 Host 子进程，并捆绑 Python / Node / pnpm）                       | 富文本 / 编辑器：**Lexical**（`packages/client/ui-conversation`，plain-text 模式）；文档预览：**CodeMirror 6**；终端：**xterm.js** + node-pty | **Cordis "一切皆插件"**（热重载、可逆副作用）；插件是 npm 包，由捆绑的 pnpm 安装；Creator 模式可在运行时造插件；MCP              | `apps/desktop/package.json`（`electron ^44.11.5`、`electron-builder`）；`apps/desktop/README.md`；各 `packages/client/*/package.json`；本机 DeepSeek Harness.app 1.0 GB（**确认**） |
| **OpenCode**                     | CLI/TUI、桌面 App、Web UI、VS Code 扩展                                              | **Rune（Rust 自研 GPU 框架）**，v2.5.1 及之前为 Electron                      | Rust 原生 GPU 渲染；Web 端编译为 WASM（需 JSPI，WebGPU 可选）   | 服务端 / CLI：TypeScript on **Bun**（本机 226 MB，内嵌 Bun 1.4.4）；桌面端 Rust；另有可选 Rust 原生 CLI（`cli-rs`）       | TUI：**OpenTUI**；桌面端：Ghostty-VT 终端、自研代码 / diff 视图                                                                               | **Psychoscript JS 插件**（CommonJS + `plugin.toml`，能力声明默认拒绝，热重载）；服务端 TS 插件；MCP                              | `packages/desktop/Cargo.toml` 依赖 `rune` git rev；v2.6.0 changelog；本机 OpenCode 2.6.6 354 MB、无 Electron Framework（**确认**）                                                  |
| **Cursor**                       | IDE（VS Code 分支）、CLI（`cursor-agent`）                                           | **Electron**（VS Code 分支）                                                  | VS Code Workbench + 自研 React 运行时（"Glass"）                | TypeScript 为主，性能关键路径 Rust                                                                                        | Monaco                                                                                                                                        | VS Code 扩展 API（自有扩展市场）、MCP、plugins / skills / hooks                                                                  | 官方博客"built on … Visual Studio Code and Electron"；本机 Cursor.app 768 MB（**确认**；"Glass"/React 运行时细节来自第三方拆解，高度可信）                                          |
| **Windsurf / Devin Desktop**     | IDE                                                                                  | **Electron**（VS Code 分支）                                                  | VS Code Workbench + Agents 视图                                 | TypeScript                                                                                                                | Monaco                                                                                                                                        | VS Code 扩展 API、MCP                                                                                                            | 官方 changelog 明示 VS Code 1.141.2 + Electron 43.8.3；本机 Devin.app 1.1 GB，bundle id 为 `com.exafunction.windsurf`（**确认**）                                                   |
| **Cline**                        | VS Code 扩展、CLI/TUI、桌面 App                                                      | **Tauri 2**（+ Bun sidecar）                                                  | Next.js 16 静态导出 + React 19 + Radix UI                       | TypeScript；**Bun 1.4.2**（CLI、sidecar 均为 Bun 编译单文件）                                                             | TUI：**OpenTUI 0.4.3**；桌面端 xterm.js                                                                                                       | MCP + MCP 市场、skills、hooks、rules、SDK 插件                                                                                   | `apps/examples/desktop-app/src-tauri/tauri.conf.json`；`apps/cli/package.json`；官方 issue 给出 Windows 安装路径（**确认**）                                                        |
| **Gemini CLI → Antigravity CLI** | CLI/TUI、VS Code IDE companion、ACP                                                  | 无（终端程序）                                                                | React 19 + **Ink**（fork `@jrichman/ink`）                      | TypeScript；Node ≥20                                                                                                      | —                                                                                                                                             | 扩展（TS）、MCP、skills、hooks；ACP                                                                                              | `packages/cli/package.json`；官网"Gemini CLI is moving to Antigravity"（**确认 / 高度可信**）                                                                                       |
| **Qwen Code**                    | CLI/TUI、桌面 App、Web、VS Code / Zed / ACP 接入                                     | **Tauri 2**（由 Electron 迁移；Live Host 等辅助组件仍为 Electron）            | React Web Shell（+ xterm、Tailwind、Vite）                      | TypeScript；Node 22+（桌面端捆绑 Node 运行时 + `qwen` CLI，以 `qwen serve` 守护进程提供 UI）                              | TUI：**Ink 7 + React 19**；桌面端 xterm.js                                                                                                    | MCP、skills、hooks、ACP、渠道扩展（钉钉 / 飞书 / 企微 / Telegram …）                                                             | `packages/desktop/src-tauri/tauri.conf.json`、`electron-migration.nsh`；README（**确认**）                                                                                          |
| **Aider**                        | CLI/TUI、Web GUI（Streamlit）；第三方桌面 AiderDesk                                  | 第三方 AiderDesk：**Electron 45**                                             | AiderDesk：React + CodeMirror 6                                 | **Python ≥3.10**（prompt_toolkit、litellm、rich、GitPython）                                                              | TUI：**prompt_toolkit**；AiderDesk：CodeMirror 6                                                                                              | 无传统插件系统；以命令行参数 / 配置文件 / litellm 模型生态为主；AiderDesk 支持 ACP                                               | `pyproject.toml`、`requirements/requirements.in`；hotovo/aider-desk `package.json`（**确认**）                                                                                      |
| **Goose**（Block → AAIF）        | CLI/TUI、桌面 App                                                                    | **Electron**（Electron Forge + Vite）                                         | React + Radix UI + Tailwind                                     | **Rust**（CLI；桌面端启动捆绑的 `goose` 二进制并经 ACP 通信）                                                             | TUI：cliclack + crossterm + rustyline（非 ratatui）                                                                                           | 扩展 = MCP server；MCP-UI                                                                                                        | `ui/desktop/README.md`、`package.json`（Electron 45.4.1）、`crates/goose-cli/Cargo.toml`（**确认**）                                                                                |
| **Amp**                          | CLI/TUI、桌面 + 移动 App（macOS / iPhone / iPad / Android / Windows / Linux）        | macOS：**原生 SwiftUI/AppKit**（本机实测，仅 25 MB）                          | SwiftUI（+ WebKit 承载部分内容）                                | CLI：TypeScript，**Bun 编译单文件**（官方公告）                                                                           | —                                                                                                                                             | `.amp/plugins/*.ts`，`@ampcode/plugin` `PluginAPI`（注册工具、订阅事件）                                                         | 官方文档 + 本机下载 DMG 解包检查（macOS **确认**；其他平台 **未确认**）                                                                                                             |
| **Zed**                          | 编辑器（内置 Agent 面板）、CLI                                                       | **GPUI**（Rust 自研 GPU UI 框架，已独立仓库，Apache-2.0）                     | GPUI（Metal / DirectX 11 / wgpu / WASM）                        | **Rust**                                                                                                                  | 自研编辑器（GPUI）                                                                                                                            | WASM 扩展（语言 / 主题）、MCP、skills、ACP                                                                                       | GPUI 独立仓库 README；本机 Zed.app 191 MB 单二进制（**确认**）                                                                                                                      |
| **Warp**                         | 终端 / Agentic Development Environment                                               | **自研 WarpUI**（Rust，wgpu GPU 渲染）                                        | 自研（官方称"受 Flutter element model 与 GPUI 启发"）           | **Rust**                                                                                                                  | 自研编辑器输入区                                                                                                                              | MCP、skills、Warp Drive（笔记本）；是否有第三方 UI 插件 API 未确认                                                               | 官方架构文档（**高度可信**，闭源无产物验证）                                                                                                                                        |
| **Kilo Code**                    | VS Code 扩展、JetBrains 插件、CLI/TUI、桌面 App                                      | **Electron**（Electron Forge + Vite）                                         | React（桌面端）；VS Code Webview（扩展）                        | TypeScript；**Bun 1.4.4**；服务端 hono + Effect + Drizzle SQLite                                                          | TUI：**OpenTUI 0.5.11（Solid）**                                                                                                              | MCP、skills、hooks；桌面端"**一切皆插件**（连壳都是插件）"                                                                       | `Kilo-Org/kilo-desktop` README 与 `package.json`；`Kilo-Org/kilocode` 根 `package.json`（**确认**）                                                                                 |
| **Roo Code**                     | VS Code 扩展（**已于 2026-05-15 停服**）                                             | 继承 VS Code                                                                  | React Webview                                                   | TypeScript                                                                                                                | —                                                                                                                                             | MCP、modes                                                                                                                       | 官方 sunset 文档；GitHub 页面显示已归档（**确认**）                                                                                                                                 |

### 2.1 本机抽查到的其他 Agent 桌面端（补充）

| 产品                                 | 壳                                           | 体积（本机实测）                              | 备注                                                                                                                          |
| ------------------------------------ | -------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Kiro（AWS）IDE                       | Electron（VS Code 分支）                     | 722 MB                                        | `Resources/app` 未打 asar，含 `LICENSES.chromium.html`                                                                        |
| Kiro CLI 桌面壳                      | **Rust + tao/wry（WKWebView）**，非 Electron | 1.3 GB（其中 `kiro-cli-chat` 单文件 1.07 GB） | 说明"原生壳 ≠ 小体积"，取决于捆绑了什么                                                                                       |
| TRAE SOLO（字节跳动）                | Electron（独立应用，非 VS Code 分支）        | 612 MB                                        | `app` 目录 + `app-update.yml`（electron-updater）                                                                             |
| ZCode（智谱 Z.ai，`@zcode/desktop`） | Electron                                     | 901 MB                                        | React + Radix UI + zustand + xterm.js + **Lexical**（asar 内依赖可见）、`electron-updater`，捆绑 `glm`、`cua-helper`、`tools` |

---

## 3. 逐产品小节

### 3.1 Claude Code（Anthropic）

**产品形态拆分（务必区分）**

| 形态                   | 技术                                                                                                         | 置信度                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| CLI/TUI `claude`       | TypeScript，**Bun 运行时**，React + 深度定制的 Ink 分支 + Yoga 布局，Bun 打包成单文件原生可执行              | 确认（运行时）/ 高度可信（UI 库细节） |
| VS Code 扩展           | 标准 VS Code 扩展（可在 Cursor 等 VS Code 系编辑器、Open VSX 安装）                                          | 高度可信（官方文档）                  |
| JetBrains 插件（Beta） | "在 IDE 集成终端里运行 `claude` 命令并连接它；**不捆绑 CLI**；插件激活时运行一个本地 MCP server 供 CLI 连接" | 高度可信（官方文档）                  |
| 桌面端                 | **Claude Desktop = Electron**；Claude Code 以 "Code 标签页" 形式内嵌，另有 Chat 与 Cowork                    | 确认                                  |

**证据**

- 本机 `claude` 2.1.193：`~/.local/share/claude/versions/2.1.193` 是 212 MB 的 Mach-O arm64 单文件；`strings` 可见 `Bun v1.4.0 (macOS arm64)`、`JavaScriptCore` ×818、`bun:bundle`、`Bun.main`、`ink` ×2903、`yoga` ×27；不链接任何 Chromium/Electron 库。
- npm registry（2026-12-21）：`@anthropic-ai/claude-code` 最新 2.1.353，`bin.claude = "bin/claude.exe"`，`dependencies` 为空，按平台拆成 8 个 `optionalDependencies`（`@anthropic-ai/claude-code-{darwin,linux,win32}-{x64,arm64}` 等）。官方安装文档亦说明"npm 通过按平台的可选依赖拉取二进制"：<https://docs.anthropic.com/en/docs/claude-code/installation>
- 桌面端是 Electron：Anthropic Claude Code 负责人 Boris Cherny 在 HN 的表态（2026-02-21）："Some of the engineers working on the app worked on Electron back in the day, so preferred building non-natively. It's also a nice way to share code so we're guaranteed that features across web and desktop have the same look and feel. Finally, Claude is great at it." 同帖中 Felix Rieseberg（自称负责该 Electron 应用，含 Claude Code Desktop 与 Claude Cowork）补充："our desktop app does actually include a decent amount of Rust, Swift, and Go"。<https://news.ycombinator.com/item?id=47104973>
- 桌面端官方文档："In the Claude Desktop app, Claude Code is the Code tab. The app also has chat and Cowork"；"The desktop app includes Claude Code, so you don't need to install Node.js or the CLI"。<https://code.claude.com/docs/en/desktop>
- 第三方拆解（Trevor Elkins，2026-09-07，版本 1.40609.1，855 MB）：Electron 510 MB、Web 前端 159 MB（`ion-dist/`）、原生插件与工具 77 MB、VM overlay 48 MB、`app.asar` 39 MB；原生模块有 `swift_addon.node`（链接 `Virtualization.framework`）、`claude-native-binding.node`（napi-rs）、`pty.node`；Cowork 用 Swift VM 客户端经 vsock 与 Linux 客户机里的 Go 守护进程通信。<https://telkins.com/blog/a-teardown-of-the-claude-desktop-app>
- JetBrains / VS Code 文档：<https://code.claude.com/docs/en/jetbrains>、<https://code.claude.com/docs/en/vs-code>

**架构特点**

- CLI 是"React 应用渲染到终端"：组件化 TUI 让流式输出、并行工具调用、权限对话框等状态可以用声明式方式表达（此点来自对泄露 source map 的二手分析，如 <https://wavespeed.ai/blog/posts/claude-code-architecture-leaked-source-deep-dive/>，标注高度可信）。
- 桌面端是"Electron 壳 + Web 前端共享 + 原生模块补位"：Rust（napi-rs）、Swift、Go 各司其职，JS ↔ Rust/Swift 走 Node-API 同进程调用，JS ↔ JS 走 Electron IPC，↔ VM 走 JSON-RPC over vsock。
- 插件体系是"声明式 + 脚本"的混合：插件包 = skills + hooks + MCP servers + subagents + commands，hooks 是任意可执行脚本；MCP 由 Anthropic 发起。

**已知痛点 / 为什么不换原生**

- 2026-08 Boris Cherny 让 Claude Code 用 Swift 重写桌面端作为实验，运行两周仍未完成（Daring Fireball 报道）；Gruber 同时吐槽当时版本冷启动 30 秒。<https://daringfireball.net/linked/2026/08/02/cherny-claude-swift>
- dbreunig 的分析："编码代理很擅长前 90%，但最后一英里与跨平台维护成本让原生重写仍不划算"。<https://www.dbreunig.com/2026/02/21/why-is-claude-an-electron-app.html>
- 许可：CLI **闭源**（`anthropics/claude-code` 仓库 LICENSE 为 "All rights reserved… Commercial Terms of Service"，仓库只承载 issue、示例与 mods），GitHub 159.9k stars。

---

### 3.2 Codex（OpenAI）

| 形态                                                     | 技术                                                                                                                                                         | 置信度           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| CLI/TUI `codex`                                          | **Rust**（`codex-rs/`），TUI 用 **ratatui + crossterm**；以独立二进制 + npm 包装器分发                                                                       | 确认             |
| VS Code 扩展（`openai.chatgpt`）/ JetBrains 集成         | 官方扩展；源码**不在**开源仓库内；JetBrains 侧为 IDE 自带的官方集成（官方文档称"Xcode and JetBrains IDEs provide their own integrations"，issue 中提及 ACP） | 高度可信         |
| 桌面端 Codex app（2026-02-02 macOS，2026-03-04 Windows） | **Electron**（React 19 + Vite + Electron Forge），捆绑 `codex` 二进制以 `app-server` 模式运行                                                                | 确认             |
| 新版 ChatGPT 桌面端（2026-12，Chat + Work + Codex 合一） | 自研 Chromium 运行时 **"Owl"** + Electron API 兼容壳                                                                                                         | 确认（本机产物） |

**证据**

- `codex-rs/Cargo.toml` workspace 依赖：`ratatui = "0.30.2"`、`crossterm = "0.29.0"`；`codex-rs/tui/Cargo.toml` 直接依赖两者。<https://github.com/openai/codex/blob/main/codex-rs/Cargo.toml>
- Rust 重写公告（2025-05-30，Discussion #1174）列出四个动机："Zero-dependency Install"（原 TS 版要求 Node 22+）、"Native Security Bindings"（Linux 沙箱本来就是 Rust）、"Optimized Performance"（无 GC）、"Extensible Protocol"（让 JS / Python 等其他语言也能扩展）。<https://github.com/openai/codex/discussions/1174>
- npm registry：`@openai/codex` 最新 0.179.0，`bin.codex = "bin/codex.js"`，6 个平台别名包作为 `optionalDependencies`。
- 桌面端是 Electron：Simon Willison（2026-02-02）"The app is built with Electron and Node.js… They chose Electron so they could target other operating systems in the future" <https://simonwillison.net/2026/Feb/2/introducing-the-codex-app/>；Kitze 拆解（2026-05-22，版本 26.519.22136）：Electron 42.1.0、Vite + React 19（含 React Compiler 输出）、`@sentry/electron`、`better-sqlite3`、`node-pty`、`objc-js`；应用包内 `Resources/` 下有 `app.asar`、`codex`、`node`、`rg`、`plugins/` <https://www.kitze.io/posts/codex-electron-app-technical-breakdown>
- **本机实测**（ChatGPT.app 26.1120.50957，bundle id `com.openai.codex`，1.4 GB）：`Frameworks/Codex Framework.framework`（id `com.openai.codex.framework`，版本 158.0.8127.89，380 MB，内嵌 Node v26.13.1 头链接）、`Sparkle.framework`；`Resources/` 下有 `app.asar`（384 MB）、`electron.icns`、`default_app`、`codex-cli/`（377 MB，含 `CodexCLI.app` 285 MB）、`cua_node/`（247 MB）、`plugins/`、`native/`。`app.asar` 内 `package.json`：`"name": "openai-codex-electron"`，scripts 含 `owl`、`owl:prepare-runtime`、`forge:make:owl-shell`、`rebuild:native-modules`；依赖含 `@sentry/electron`、`better-sqlite3`、`node-pty`、`yjs`、`vscode-languageserver-protocol`。
- "Owl" 是 OpenAI 的 Web Layer（官方博客，原为 Atlas 浏览器而建）：<https://openai.com/index/building-chatgpt-atlas>；HN 上对其桌面端的描述："It's built on OWL, which is their own Chromium integration. It's not electron." <https://news.ycombinator.com/item?id=49281916>
- 桌面端不开放源码：OpenAI 员工在 issue #10733 回复"We don't have any plans to open source the app at this time. The app is built upon the 'app server' interface in the open-source Codex code base in Rust." <https://github.com/openai/codex/issues/10733>

**架构特点**

- **核心与壳分离**：Rust `codex` 既是 CLI 又是 `app-server`（JSON-RPC over stdio/WS），桌面端、IDE 扩展、云端都只是它的客户端——这是 OpenAI 敢换壳（Electron → Owl）而核心不动的根本原因。
- 插件机制（官方文档）：一个插件可包含 skills、MCP server（可带自定义 ChatGPT UI）、生命周期 hooks；清单 `.codex-plugin/plugin.json`，市场是一个 JSON 清单文件，可从 GitHub 导入并在 ChatGPT 与 Codex 间共用。<https://developers.openai.com/codex/plugins>、<https://developers.openai.com/plugins/concepts/plugins>
- 仓库里还有 Rust 侧扩展 API（`codex-rs/ext/extension-api`）与 `plugin-host`、`code-mode`、`v8-poc` 等 crate，说明运行时内嵌脚本/扩展能力仍在演进（细节未深究，列为缺口）。

**已知痛点**

- Windows 沙箱是桌面端迟到 Windows 的原因："it's taking us some time to get really solid sandboxing working on Windows, where there are fewer OS-level primitives for it"（OpenAI 的 Alexander Embiricos，经 Simon Willison 转述）。
- 2026-12 起 Intel Mac 的支持将在 2027-01-15 结束（OpenAI 帮助中心 <https://help.openai.com/en/articles/20001276-moving-to-the-new-chatgpt-desktop-app>）。

---

### 3.3 MiniMax Code（MiniMax）

| 形态                        | 技术                                                                            | 置信度   |
| --------------------------- | ------------------------------------------------------------------------------- | -------- |
| CLI/TUI `mcode`             | TypeScript，Node 22.19+；TUI 基于 **pi-tui**（vendored pi-mono）；pnpm monorepo | 确认     |
| 桌面 App（macOS / Windows） | **Electron 42.8**，Next.js/React 渲染层，闭源                                   | 确认     |
| 编辑器接入                  | ACP（Zed、JetBrains、Neovim）；未见自研 VS Code 扩展                            | 高度可信 |
| SDK                         | TypeScript SDK、Python SDK                                                      | 高度可信 |

**证据**

- `packages/tui/package.json`：依赖 `@earendil-works/pi-coding-agent`（workspace）、`@agentclientprotocol/sdk 1.3.0`、`commander`、`chalk`、`get-east-asian-width`；仓库 `third_party/pi-mono/packages/` 下有 `agent`、`ai`、`coding-agent`、`tui` 四个包，其中 `@earendil-works/pi-tui` 自述为 "Terminal User Interface library with differential rendering"，依赖仅 `get-east-asian-width` 与 `marked`（**不是 Ink / React**）。<https://github.com/MiniMax-AI/minimax-code>
- 根 `package.json`：`engines.node = ">=22.19 <23 || >=24.2 <27"`，`packageManager: pnpm@9.12.0`。
- 官方文档明确："由于桌面客户端基于 Electron 构建，核心应用包（`app.asar`）及内置运行时资源（本地 Agent 运行时、`mcode-tools`、`pptx-core` 等）主体均为跨平台的 JavaScript 与 WebAssembly。" <https://code.minimax.cn/docs/community/minimax-code-linux>
- README："公开源码范围涵盖终端 TUI、Headless CLI、双语言 SDK、ACP 及嵌入式本地运行时，**不包含桌面客户端界面源码**。"（同仓库 README_ZH.md）
- **本机实测**（MiniMax Code.app 3.1.4，bundle id `com.minimax.agent.cn`，853 MB）：`Electron Framework.framework` 版本 42.8.0（Chrome 148.0.7778.280、Node 24.18.0）、`Squirrel.framework`、`app.asar` 396 MB、`app.asar.unpacked` 75 MB、`resources/` 107 MB。`app.asar` 内 `package.json`：`"name": "@mmx-agent/electron"`，依赖 `@mavis/local-runtime-v2`、`@mavis/agent-tools`、`@mavis/browser-core`、`better-sqlite3`、`node-pty`、`electron-updater`、`electron-store`，以及 Slack / Discord / Telegram / 飞书 / 企微 SDK；asar 内有 `out/_next/` 963 个条目 → **Next.js**。

**架构特点**

- 桌面端把开源 CLI 的同一套 TS 运行时（`@mavis/*`）**进程内嵌入** Electron 主进程，而不是 sidecar；因此桌面端与 CLI 行为天然一致。
- TUI 没有跟风 Ink/OpenTUI，而是用 pi-mono 的轻量差分渲染库（仅两个依赖），对中文宽字符处理依赖 `get-east-asian-width`。
- 插件：README 的能力表列出 "Plugin V1 + Hooks"、"remote MCP OAuth + `tool_search`"、"Default-on QuickJS WebAssembly tool orchestration（`run_code`）"。

**已知痛点**：桌面端闭源；官方只发 macOS / Windows，Linux 靠社区从 `.dmg` 提取 `app.asar` 重打包（见上文官方文档托管的社区项目页）。

---

### 3.4 DeepSeek Harness（`dsh`）

| 形态                                                   | 技术                                                                                                                                                           | 置信度 |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| CLI `dsh`                                              | TypeScript，Node `^24.22.3 \|\| >=26.13.1`；**没有 TUI**：`dsh web` 启动 Web UI（默认 `http://127.0.0.1:3080`）并打开浏览器；另有 headless / ACP / SDK profile | 确认   |
| Web UI                                                 | React 19 + Vite 6（`@deepseek-ai/dsh-web-frontend`）                                                                                                           | 确认   |
| 桌面 App（macOS arm64/x64、Windows x64；Linux 可构建） | **Electron 44 + electron-builder**（Windows 走 NSIS）                                                                                                          | 确认   |
| 插件                                                   | **Cordis** "一切皆插件"；插件是 npm 包，由应用捆绑的 pnpm 安装                                                                                                 | 确认   |

**证据**

- 根 `package.json`（`@deepseek-ai/dsh-root` 0.3.0-rc.4）：`packageManager: pnpm@11.28.5`，脚本含 `build:desktop`、`package:desktop:mac:arm64`、`package:desktop:win:x64`、`dev:web` 等；devDependencies 含 `vite 8.2.2`、`react ~19.3.2`、`typescript ^6.0.3`。
- `apps/desktop/package.json`：`"description": "Electron desktop shell for a bundled dsh runtime and external plugins"`，依赖 `electron-updater`、`@deepseek-ai/cordis`；devDependencies 含 `electron ^44.11.5`、`electron-builder 26.17.0`、`@electron/notarize`、`koffi 3.1.1`、`sharp`、`react ^19.3.1`。
- `apps/desktop/README.md`（约 100 KB）的"Key technical decisions"表：运行时——"dsh runs under Electron with `ELECTRON_RUN_AS_NODE=1`"，"every package operation uses the bundled pnpm"；传输——"Electron loads packaged Web assets (`dsh-app://app/`)… binds `127.0.0.1`… Electron generates a fresh random credential for each owned Host process"；更新——"The Electron shell, matching dsh runtime and pnpm form one signed update unit"；还捆绑独立的 Python / Node / pnpm 发行版（Python 含 numpy、pandas、python-docx、python-pptx、openpyxl…）。
- 编辑器组件（各 `package.json` 依赖，已确认）：会话输入框 `packages/client/ui-conversation` 用 **Lexical**（`lexical`、`@lexical/plain-text`、`@lexical/history`、`@lexical/headless`）；文档预览 `packages/client/ui-sidebar-documentpreview` 用 **CodeMirror 6**（`@codemirror/{commands,language,language-data,search,state,view}`）；终端 `packages/client/ui-sidebar-terminal` 用 **xterm.js**（`@xterm/xterm`、`@xterm/addon-fit`），服务端 `@xterm/headless`；代码高亮用 shiki。`pnpm-workspace.yaml` 另对 `lexical@0.49.0` 打了补丁。
- `pnpm-workspace.yaml`：对 `node-pty`、`@yao-pkg/pkg`、`app-builder-lib`、`electron@44.11.5` 等打了补丁；并把 `@anthropic-ai/claude-agent-sdk@0.3.263`、`@openai/codex@0.153.4` 的各平台包列入依赖豁免清单，注释为 "Native Codex and Claude tests qualify this exact release" → 说明 DSH 对接入原生 Claude / Codex harness 的集成有测试覆盖（具体功能形态未深究）。
- npm registry：`@deepseek-ai/dsh` 0.3.0-rc.4，`bin.dsh = "lib/bin.js"`，依赖约 100 个 `@deepseek-ai/dsh-*` 插件包 + `@deepseek-ai/cordis ~4.2.1`。
- **本机实测**（DeepSeek Harness.app 0.2.2-rc.2，bundle id `com.deepseek.dsh`，1.0 GB）：`Electron Framework.framework` 版本 44.7.0（Chrome 152.0.7977.130、Node 24.21.0）、`Squirrel.framework`、`app.asar` 199 MB（`package.json` 描述同上，`dshDesktopUpdateChannel: nightly`）、`app.asar.unpacked` 228 MB、`runtime/primary-runtime` 310 MB。
- 官网与仓库：<https://www.deepseek.com/en/harness/>、<https://github.com/deepseek-ai/deepseek-harness>（MIT，298.0k stars，创建于 2026-08-13——**本次调研中 star 数最高的仓库**）。

**架构特点**

- **桌面端只是 Web 应用的壳**：Electron 主进程 + 一个以 Node 模式运行的 Host 子进程 + 渲染进程加载 `dsh-app://app/`；Web 与桌面共用同一套请求准入与授权，所以"桌面端有的 Web 都有"。
- **插件即产品**：模型、工具、UI、agent 循环都是 Cordis 插件（热重载、副作用可逆，论文《A Programming Paradigm for Spatiotemporal Composability》，北大 + DeepSeek-AI）；四种运行模式 Standard / Code / Minimal / Creator，其中 Creator 可在对话中生成新插件。
- 原生能力靠 Node-API addon 补位：`shared-texture` 用 IOSurface（macOS）/ NT handle（Windows）做 GPU 帧零拷贝转发；`koffi` 做 FFI；`node-pty` 跨平台 PTY（含 ConPTY）。
- 这是**与"小说 App"最相似的样本**：开源、MIT、Web 优先、Electron 壳、TS 插件、Lexical + CodeMirror 6 + xterm.js 的编辑器组合、自带 pnpm 的插件市场（注意其 Lexical 目前只用于会话输入框，而非长文档编辑）。

**已知痛点**

- 体积：1.0 GB（本机），其中运行时就占 310 MB，再加上 228 MB 的原生/解包依赖——"捆绑解释器"策略的代价。
- README 自述处于 developer preview，"THERE WILL BE COMPATIBILITY-BREAKING CHANGES"。
- Windows 的工作区背景保持不透明（只有 macOS 有 sidebar vibrancy），说明系统差异仍需逐平台处理。

---

### 3.5 OpenCode（Anomaly，原 SST）

| 形态                        | 技术                                                                                            | 置信度 |
| --------------------------- | ----------------------------------------------------------------------------------------------- | ------ |
| CLI/TUI + 服务端 `opencode` | TypeScript on **Bun**；TUI 用 **OpenTUI**；client/server 架构（`opencode serve` 提供 HTTP/WS）  | 确认   |
| Rust 原生 CLI（可选）       | `packages/cli-rs`，基于 OpenTUI 的 Rust crate，二进制名 `opencode-native`，是 TS 服务端的客户端 | 确认   |
| 桌面 App                    | **≤ v2.5.1：Electron + SolidJS → v2.6.0（2026-12-17）：Rust on Rune**                           | 确认   |
| Web UI                      | 同一套 Rust 代码编译到 WASM（需 JSPI；WebGPU 可选）                                             | 确认   |
| VS Code 扩展                | `sdks/vscode`                                                                                   | 确认   |

**证据**

- v2.6.0 changelog《Goodbye Electron: Native Desktop and Web on Rune》（2026-12-17）："Up to 100× faster, as low as 40 MB CPU / 90 MB GPU in Windows Task Manager, and up to 40% smaller installers"；"Desktop and the embedded Web UI now run on Rune instead of Electron and SolidJS"；GUI 插件迁移到 "Psychoscript"（零构建的纯 JS `.js` + `plugin.toml`）；浏览器面板按需下载 134–186 MB 的 CEF sidecar；平台要求 macOS 13+ / Windows 10 1803+ / Linux glibc 2.31+。<https://opencode.ai/changelog/v2.6.0>
- `packages/desktop/Cargo.toml`：`rune = { git = "https://github.com/anomalyco/rune", rev = "8e65b9f2…", features = ["desktop-shell", "text-edit", "text-full", "virtual-list", …] }`，以及 `rune-kit`、`rune-text`、`rune-psychoscript` 等 20 余个 `rune-*` crate。
- `packages/desktop/README.md`："OpenCode Desktop, rewritten from scratch in Rust on Rune… No Electron, no DOM, no Chromium at startup"；"Headless eyes, zero tests. By policy, this workspace has no automated tests"。
- 插件模型（`crates/opencode-plugin-spec/docs/writing-a-plugin.md`）：插件 = `plugins/<id>/` 下的 CommonJS JS（`init.js` 窗口半 + 可选 `app.js` 应用半）+ `plugin.toml`（`id`、`contract` 版本、`capabilities` 如 `network` / `workspace-write`）；"Third-party installed and package plugins are default-deny"；UI 用声明式 `ui.*` 节点构建，无 DOM。JS 引擎是 `rune-psychoscript`（"Pure-Rust JavaScript (PsychoScript) engine"，依赖 `oxc_parser` 与 anomalyco 的 `psychoscript` crate）。
- **本机实测**（OpenCode.app 2.6.6，354 MB）：`Frameworks/` 只有 `Squirrel.framework`（更新器），**无 `Electron Framework`、无 `app.asar`**；主程序 107 MB，`strings` 含 `rune_` ×260、`psychoscript` ×95、`wgpu` ×15，链接 Metal；`Resources/` 含 `opencode-cli`、`fonts`、`i18n`、`sounds`。
- **本机实测** CLI（Homebrew `opencode-v2` 2.4.6，226 MB 单文件）：`strings` 含 `bun-v1.4.4`、`@opentui` ×22、`hono` ×42、`solid-js` ×6、`JavaScriptCore` ×851。
- 第三方报道：The New Stack（2026-12-17）指出 changelog 未说明"100×"的测量方法与工作负载。<https://thenewstack.io/opencode-rust-desktop-rewrite/>

**架构特点**

- **同一个 Rust UI 同时跑桌面与浏览器**（桌面走 Metal / wgpu 原生后端，Web 走 WebGPU / WASM），changelog 称之为 "the same app in your browser"——用一套代码取代原来的"Electron 桌面端 + SolidJS Web"两套前端。
- **JS 插件在无 DOM 的世界里重生**：Psychoscript 插件通过 `ctx.AddPanel / AddCommand / AddDialog` 贡献 UI，节点是声明式的、不可变的，用 `view.Memo` 版本号避免重渲染；重活（终端、浏览器、代码视图）是原生节点。这说明"**Rust 原生 GPU UI + JS 插件**"在工程上可行，但插件作者面对的是一套全新的、无 DOM/CSS 的 UI API。
- 旧仓库 `anomalyco/opencode-rune` 已归档（内容并入主仓库 `dev` 分支的 `packages/desktop`）。

**已知痛点 / 风险信号**

- 桌面版稳定发布仅 4 天（截至 2026-12-21）；GUI 插件 API 仍是 experimental，v2.6.0 已造成一次不兼容迁移。
- 仓库自述 `packages/desktop` **没有任何自动化测试**（"Application code is truth"，靠离屏渲染 PNG + 元素树 dump 验证）。
- Rune 是 pre-release、单一厂商维护，下游需 pin `dev` 分支的 commit rev。
- 许可 MIT；GitHub 234.8k stars（Rune 仓库 13.4k）。

---

### 3.6 Cursor（Anysphere）

- **形态**：IDE（VS Code 分支）、CLI `cursor-agent`。
- **壳 / 框架**：**Electron**（VS Code 分支）。官方博客（2026-04-21）："Our desktop app is built on the open-source foundations of Visual Studio Code and Electron, which gives it a multi-process architecture." <https://cursor.com/blog/app-stability>
- **本机实测**（Cursor.app 2.6.12，768 MB）：`Electron Framework.framework`、`Cursor Helper (GPU|Plugin|Renderer).app`、`Squirrel.framework`；`Resources/app/` 未打 asar（与 VS Code 一致）；`LICENSES.chromium.html`。
- **核心语言**：TypeScript 为主，性能关键路径用 Rust（索引、Orchestrator），经 Node ↔ Rust 桥接调用；后端是 TypeScript 单体（Pragmatic Engineer 对联合创始人 Sualeh Asif 的访谈，2025-06）。
- **插件机制**：继承 VS Code 扩展 API（Cursor 使用自有扩展市场）、MCP、plugins / skills / hooks。
- **已知痛点**：官方承认崩溃多由渲染进程 OOM 引起，已通过上游 Electron 补丁获取 OOM 栈，OOM-per-session 自 2026-02 峰值下降 80%（同上博客）。
- **置信度**：技术栈 = 确认。公司层面变动（2026-08 被 SpaceX 收购、2026-11-30 成为 "Grok Build" 的桌面端）仅见 editors.dev 等二手来源，**未核实**。

### 3.7 Windsurf / Devin Desktop（Cognition）

- **壳 / 框架**：**Electron**（VS Code 分支）。Windsurf 官方 changelog："The editor now uses VS Code 1.141.2 and Electron 43.8.3"、"Devin Desktop now uses Electron 43.8.8" <https://windsurf.com/changelog/windsurf-next>
- **本机实测**（Devin.app 3.10.31，1.1 GB）：bundle id 为 **`com.exafunction.windsurf`**（Codeium / Windsurf 血统），标准 VS Code 分支布局（`Electron Framework.framework`、四个 Helper、`Resources/app/`、`LICENSES.chromium.html`）→ **Devin Desktop 与 Windsurf 编辑器是同一代码库的两种品牌**。
- **产品形态**：以 Agents 视图为首页、完整编辑器仍可用的 IDE；插件 = VS Code 扩展 API + MCP。
- **置信度**：确认（产物）。Windsurf 独立品牌的存续状态未核实。

### 3.8 Cline

| 形态                                     | 技术                                                                                                   | 置信度   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------- |
| VS Code 扩展                             | TypeScript（VS Code 扩展宿主，Webview UI）                                                             | 高度可信 |
| CLI `cline`（`@cline/cli` 3.0.77）       | TypeScript on **Bun 1.4.2**；TUI 用 **OpenTUI 0.4.3**（`@opentui/core` + `@opentui/react` + React 19） | 确认     |
| 桌面 App "Cline"（stable）/ "Cline Beta" | **Tauri 2** 薄壳 + **Next.js 16** 静态导出 UI + **Bun sidecar** 后端                                   | 确认     |

**证据**

- `apps/examples/desktop-app/README.md`："Tauri desktop shell + desktop backend (`sidecar/`) + Next.js UI for running and inspecting Cline chat sessions. The packaged app bundles a self-contained Cline CLI binary that starts the shared Hub and runs the backend, so no Node or Bun install is needed."
- `src-tauri/tauri.conf.json`：`productName: "Cline"`，`identifier: "bot.cline.app"`，`frontendDist: "../webview/out"`，`devUrl: "http://localhost:3125"`，macOS `hardenedRuntime: true`，Linux 打 deb / rpm。
- `package.json`：依赖 `@tauri-apps/api ^2.12.4`、`next ~16.4.6`、`react 19.2.4`、`@xterm/xterm ^6.0.0`、Radix UI、shiki；devDependencies `@tauri-apps/cli ^2.12.3`、Tailwind 4。
- `EXPERIMENTAL.md`：beta 是独立 App（`Cline Beta` / `bot.cline.app.beta`），与 stable 并存，各自独立的自动更新源。
- 已公开发布：GitHub issue #14775 提到 Windows 安装路径 `%LOCALAPPDATA%\Cline`（`cline-app.exe`、`code-sidecar.exe`），版本 0.0.42；Releases 页面最新 Desktop v0.0.52。<https://github.com/cline/cline/releases>
- 早期 Cline CLI 曾用 Go + gRPC（PR #6663 等可见 `github.com/cline/cli/pkg/cli`），当前主干 `apps/cli` 已是 TS/Bun + OpenTUI，仓库中已无 `go.mod`。

**架构特点**

- **Tauri 只负责窗口与系统集成，业务全在 sidecar**：Next.js 静态导出跑在系统 WebView 里，Bun 编译的 CLI 二进制启动共享 "Hub"（本地服务），前端经 HTTP/WS 访问；因此浏览器也能跑同一 UI（`dev:web`）。
- README 专门提醒："Tauri 打包后 webview 导入若拉入 Node-only 模块会出问题"——这是 Tauri 路线典型的工程坑。
- 许可 Apache-2.0；72.3k stars。

### 3.9 Gemini CLI → Antigravity CLI（Google）

- **CLI/TUI**：TypeScript，Node ≥20，React 19 + **Ink**（使用 fork `ink: npm:@jrichman/ink@6.6.9`），esbuild 打包，VS Code IDE companion（`packages/vscode-ide-companion`），ACP SDK 0.16.1。证据：`packages/cli/package.json`、`packages/core/package.json`、根 `package.json`（`build:vscode`、`build:binary`）。
- **现状（重要）**：官网首页标题 "Gemini CLI is moving to Antigravity"，"To use the newest Gemini models, switch to Antigravity or Google AI Studio" <https://geminicli.com/>。多篇二手资料称：2026-05-19 Google 宣布 Gemini CLI "transitioning" 到 Antigravity CLI，2026-06-18 起免费个人用户与 Google AI Pro / Ultra 用户改用 `agy`；企业 Code Assist 与付费 API key 用户继续用 Gemini CLI（**高度可信**）。
- **Antigravity CLI（`agy`）**：官方 README——"TUI… Shared Agent Engine with Antigravity 2.0 desktop GUI"，含 ACP server（`agy acp`）；以安装脚本分发的原生二进制 <https://github.com/google-antigravity/antigravity-cli>。实现语言未见官方说明（二手称 TypeScript，**未确认**）。
- **Antigravity 桌面 App / IDE**：二手拆解称桌面 App 为 Electron、IDE 为 VS Code 分支（**未确认**，本机未安装）。
- 许可 Apache-2.0；110.1k stars。

### 3.10 Qwen Code（阿里通义）

| 形态                         | 技术                                                                       | 置信度   |
| ---------------------------- | -------------------------------------------------------------------------- | -------- |
| CLI/TUI `qwen`               | TypeScript，Node 22+；**Ink 7.0.3 + React 19**；最初基于 Gemini CLI v0.8.2 | 确认     |
| 桌面 App "Qwen Code Desktop" | **Tauri 2** 薄壳，围绕既有的 React Web Shell；由 Electron 壳迁移而来       | 确认     |
| Web / 局域网控制             | Web Shell 可由 `qwen serve` 守护进程提供，二维码分享给同一 Wi-Fi 的手机    | 高度可信 |
| 编辑器接入                   | VS Code IDE companion、Zed 扩展（`extension.toml`）、ACP bridge            | 高度可信 |
| 辅助组件                     | `live-host`、CUA 仍为 Electron（electron-builder）                         | 确认     |

**证据**

- `packages/cli/package.json`：`ink 7.0.3`、`react ^19.2.4`、`@agentclientprotocol/sdk`、`@a2a-js/sdk`，以及钉钉 / 飞书 / 企微 / 微信 / Telegram / QQ 机器人等渠道包。
- `packages/desktop/README.md`："This package is an isolated Tauri 2 shell around the existing Web Shell. It does not contain a second UI."；"The Tauri app starts `qwen serve` on an ephemeral loopback port with a per-launch bearer token, waits for `/health`, and then opens that same daemon-served Web Shell in the native window."；"matching the Electron shell"。
- `packages/desktop/src-tauri/tauri.conf.json`：`productName: "Qwen Code Desktop"`，targets `app / dmg / nsis / appimage / deb`，Windows `webviewInstallMode: downloadBootstrapper, silent: true`，NSIS `installerHooks: "windows/electron-migration.nsh"`（**用于从旧 Electron 安装迁移**）。
- `src-tauri/Cargo.toml`：`tauri 2.8.5` + `tauri-plugin-dialog / opener / single-instance / updater`，另有 `ureq`、`command-group`。
- 运行时布局：`build:runtime` 把当前平台的 Node.js、`qwen` CLI、构建好的 Web Shell 打进 `runtime/qwen-code/`。
- 发布流程的 workflow 输入含 `electron_bridge`，CHANGELOG 中仍多次提到 "independent Electron build trees"（Live Host、CUA）。
- 许可 Apache-2.0；31.5k stars。

**架构特点与注意点**

- 这是 **"Electron → Tauri" 迁移的完整公开样本**：UI 完全复用，壳换掉，代价是 Tauri 里仍要捆绑 Node 运行时 + CLI，所以体积收益主要来自"不再捆绑 Chromium"。
- Windows 仍依赖 WebView2（运行时由 bootstrapper 静默下载），macOS 最低 11.0。
- `packages/desktop/package.json` 版本号仍为 0.0.1，**桌面端是否已正式对外发布未确认**；仓库另有 `mobile-shell`（Android gradle 工程）与 `web-shell`，移动端形态未深入核实。

### 3.11 Aider

- **CLI/TUI**：Python 3.10–3.14，依赖 `prompt_toolkit`、`litellm`、`rich`、`GitPython`、`tree-sitter`、`pexpect` 等（`requirements/requirements.in`，由 `uv pip compile` 生成锁定文件）。
- **Web GUI**：`aider/gui.py` 基于 **Streamlit**（`import streamlit as st`）。
- **第三方桌面 App AiderDesk**（hotovo/aider-desk，1.5k stars，非官方）：Electron 45.7 + electron-vite 5 + electron-builder 26 + React + **CodeMirror 6** + Vercel AI SDK + zustand；"Electron main process, React renderer, preload bridge"；可仅作为后端服务通过 npm 运行并在浏览器访问；支持 ACP。<https://aiderdesk.dev/docs/getting-started/source-code-map>
- **插件机制**：无传统插件系统，以命令行参数、配置文件与模型生态（litellm）为主。
- 许可 Apache-2.0；50.6k stars。置信度：确认。

### 3.12 Goose（Block → Agentic AI Foundation）

- **CLI/TUI**：Rust（`crates/goose-cli`），交互层用 `cliclack`、`crossterm`、`rustyline`、`bat`、`indicatif`（不是 ratatui）。
- **桌面 App**：Electron Forge + Vite + React。`ui/desktop/README.md`："Native desktop app for goose built with Electron and ReactJS… The desktop app launches the bundled `goose` CLI binary and talks to its ACP server."；`package.json`：`electron 45.4.1`、`@electron-forge/* ^8`、`electron-builder 26.18.0`（Windows NSIS）、`@agentclientprotocol/sdk`、`@modelcontextprotocol/ext-apps`、`@mcp-ui/client`。
- **插件机制**："扩展 = MCP server"；并通过 MCP Apps / MCP-UI 承载自定义 UI。
- 许可 Apache-2.0；仓库已迁至 `aaif-goose/goose`（58.0k stars）。置信度：确认。

### 3.13 Amp（Amp Frontier Corporation，项目源自 Sourcegraph）

| 形态                                          | 技术                                                                                           | 置信度                               |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------ |
| CLI `amp`                                     | TypeScript，**Bun 编译的单文件可执行**                                                         | 高度可信（官方公告）                 |
| macOS App                                     | **原生 SwiftUI / AppKit**，要求 Apple Silicon + macOS 26                                       | 确认（本机解包）                     |
| iPhone / iPad / Android / Windows / Linux App | 官方提供下载                                                                                   | 存在性 = 高度可信；框架 = **未确认** |
| 插件                                          | `.amp/plugins/*.ts`，`@ampcode/plugin` `PluginAPI`（`registerTool`、`amp.on('tool.call', …)`） | 高度可信（官方文档）                 |

**证据**

- 官方公告："We're now shipping the Amp CLI as a single-file executable (compiled by Bun) instead of as a JavaScript source package." <https://ampcode.com/news/npm-package-changes>
- **本机解包**（`https://static.ampcode.com/mac/latest.dmg`，13.6 MB 下载，挂载后 `Amp.app` 25 MB）：`Frameworks/` 仅 `Sparkle.framework`；`PlugIns/` 有 `AmpMacWidgetExtension.appex`、`AmpShareExtension.appex`；`Resources/Metadata.appintents`（App Intents 元数据）、`default.metallib`；主程序 14.4 MB，`otool -L` 链接 `SwiftUI`、`AppIntents`、`AppKit`、`WebKit`、`JavaScriptCore`、`AVFoundation`、`SceneKit` 及大量 `libswift*.dylib`。**没有任何 Electron / Flutter / CEF 痕迹。**
- 官方文档：macOS App "Requires Apple silicon and macOS 26 or later"；App 的 Runner 实际运行本机的 `amp --no-tui --no-serve-cwd --runner-id <name>` <https://ampcode.com/docs/apps/mac>；下载页列出 Mac、iPhone、iPad、Android、Windows、Linux <https://ampcode.com/app>
- 插件 API：<https://ampcode.com/docs/plugin-api>

**架构特点**

- **"原生壳 + Web/云服务"的路线**：App 很小，因为内容与线程都在 ampcode.com 服务端，本地只负责窗口、通知、Share Extension、Widget 以及启动本地 runner。
- 源码公开状态：旧地址 `amp-source/amp`、`sourcegraph/amp` 的 `git ls-remote` 均已不可达；**当前是否有公开源码未确认**。

### 3.14 Zed

- **壳 / 框架**：**GPUI**（Rust 自研 GPU UI 框架）。GPUI 已拆到独立仓库 `zed-industries/gpui`（Apache-2.0）："GPU-accelerated UI framework for Rust from the creators of Zed and Delta… Metal, DirectX 11, wgpu, WebAssembly… iOS support is experimental… pre-1.0"。 <https://github.com/zed-industries/gpui>
- **本机实测**（Zed.app 1.33.0，191 MB）：无任何 `Frameworks/`，主程序 184 MB 单二进制，`strings` 含 `gpui` ×444，链接 Metal。
- **Agent 功能**：编辑器内置 Agent 面板，另有 `zed_cli`；扩展为 **Rust 编译到 WASM**（语言支持、主题、slash 命令等），并支持 MCP、ACP。（Agent 面板 / WASM 扩展 / ACP 三点为公开常识性信息，本次未单独取证，高度可信）
- 许可：Zed 编辑器 GPL-3.0-or-later（部分组件 Apache-2.0）；97.3k stars。置信度：确认。

### 3.15 Warp

- **壳 / 框架**：闭源；Rust + 自研 **WarpUI**。官方架构文档："WarpUI is a custom retained-mode UI framework inspired by Flutter's element model and GPUI's entity system"；渲染用 wgpu。<https://docs.warp.dev/contributing/architecture>
- **插件机制**：MCP、skills、Warp Drive（笔记本 / 工作流）；是否存在第三方 UI 插件 API 未确认。
- 置信度：高度可信（无产物可验证，本机未安装）。

### 3.16 Kilo Code

- **VS Code 扩展 / JetBrains 插件**：2026-04 起扩展"completely rebuilt on a portable, open-source core shared across VS Code, the CLI, and Cloud Agents"（官方 What's New）。
- **CLI/TUI**：TypeScript on Bun 1.4.4；根 `package.json` catalog 含 `@opentui/core 0.5.11`、`@opentui/solid 0.5.11`、`solid-js 1.9.12`、`effect`、`drizzle-orm`、`hono`、`@lydell/node-pty`。仓库中已无 Go 代码（早期 Kilo CLI 曾用 Go）。
- **桌面 App**（`Kilo-Org/kilo-desktop` 1.0.3）："Kilo Desktop is built with Electron and React, as plugins on a small kernel: **every feature, the shell included, is a plugin**… Kilo Desktop bundles the Kilo CLI and runs it as its agent server."；`apps/desktop/package.json`：Electron Forge 8 + `electron` + `vite`；`apps/web/package.json`："Standalone React renderer"。
- **许可**：MIT（LICENSE 同时保留 "Copyright (c) 2025 opencode"，说明复用了 OpenCode 代码）；kilocode 28.4k stars。置信度：确认。

### 3.17 Roo Code（已停服）

- 曾是 VS Code 扩展（TypeScript，Apache-2.0，Cline 的分支）。**官方公告：所有 Roo Code 产品（Extension、Cloud、Router）于 2026-05-15 关闭**，推荐用户迁移到 Cline；GitHub 仓库已归档（本机抓取页面确认 `archived=1`），最终版本 v3.54.0，24.2k stars。<https://github.com/RooCodeInc/Roo-Code-Docs/blob/main/docs/sunset.md>
- 启示：**IDE 扩展形态的 Agent 产品在 2026 年出现整合潮**（Roo → Cline；Gemini CLI → Antigravity；Windsurf → Devin）。

---

## 4. 趋势总结（截至 2026-12-21）

### 4.1 桌面壳分布（按本报告覆盖的 18 个有桌面形态的 Agent 产品计；不含 4.5 节的写作类参照）

| 路线              | 产品                                                                                                                                                                                  | 数量     | 观察                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Electron**      | Claude Desktop、ChatGPT/Codex、DeepSeek Harness、MiniMax Code、Cursor、Windsurf/Devin、Kiro、TRAE SOLO、Goose、Kilo Desktop、ZCode（+ 写作类：Obsidian、Joplin、思源、Cherry Studio） | 11（+4） | 默认选择。理由高度一致：与 Web 共享代码、团队熟悉、AI 代理擅长写 Web 代码、Chromium 渲染与 IME 行为跨平台一致            |
| **Tauri 2**       | Cline Desktop、Qwen Code Desktop（Electron 迁入）、Jan（Electron 迁入）；Kiro CLI 桌面壳用的是 Tauri 的底层 crate（tao/wry）                                                          | 3（+1）  | 新增采用者全部采用"**薄壳 + 复用 Web UI + sidecar 进程**"；迁入动机是体积、内存与移动端                                  |
| **Rust 自研 GPU** | OpenCode（Rune）、Zed（GPUI）、Warp（WarpUI）                                                                                                                                         | 3        | 追求 120 Hz、极低内存与"桌面 / Web 同一套代码"（Rune、GPUI 均支持 WASM）。代价：生态新、文本编辑与无障碍等基础设施要自建 |
| **原生 Swift**    | Amp for macOS                                                                                                                                                                         | 1        | 产品核心在云端时，原生壳可以极小（25 MB）                                                                                |
| **Flutter**       | 无（Warp 的 UI 模型"受 Flutter 启发"，但实现是 Rust）                                                                                                                                 | 0        | 本次覆盖的 AI 编程产品中**没有**以 Flutter 作为主桌面框架的案例                                                          |

**"去 Electron 化"是否存在？** 存在，但呈"**选择性**"：

- 离开的：OpenCode（Electron → Rune，2026-12）、Qwen Code Desktop（Electron → Tauri）、Jan（Electron → Tauri，2025 年）、Cline Desktop（直接以 Tauri 起步）。
- 留下的：Anthropic（尝试过用 Claude Code 重写为 Swift，两周未成，继续 Electron）、OpenAI（没有换原生，而是自研 Chromium 集成层 Owl 并保留 Electron API 兼容）、DeepSeek、MiniMax、Cursor、Cognition。
- 结论：**头部厂商把 Electron 当作"可以自己改造的基础设施"而非要逃离的债务**；中型团队则用 Tauri / 自研 GPU 换取资源占用与差异化。

### 4.2 CLI / TUI 技术栈分布

| 栈                             | 产品                                                                                            | 分发方式                                                                                                   |
| ------------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Rust + ratatui / crossterm     | Codex（ratatui）、Goose（cliclack + crossterm）、Kiro CLI                                       | 原生单二进制；Codex 另提供 npm 包装器（`bin/codex.js` + 平台可选依赖）                                     |
| TypeScript + Ink（React）      | Gemini CLI（fork `@jrichman/ink`）、Qwen Code（Ink 7）、Claude Code（自研 Ink 分支，Yoga 布局） | Gemini / Qwen 依赖用户安装 Node；**Claude Code 用 Bun 编译成 212 MB 原生单文件**                           |
| TypeScript + OpenTUI           | Cline（`@opentui/core` + React）、Kilo（`@opentui/solid`）、OpenCode                            | OpenCode、Cline 为 Bun 编译单文件（OpenCode 226 MB）；Kilo 以 npm 包分发（`npm install -g @kilocode/cli`） |
| TypeScript + 轻量自研 / pi-tui | MiniMax Code（pi-tui 差分渲染）、DSH（无 TUI，只有 Web UI / headless / ACP）                    | npm 包，依赖 Node（MiniMax 安装器可自动准备 Node；DSH 要求 Node ≥24）                                      |
| Python + prompt_toolkit        | Aider                                                                                           | PyPI                                                                                                       |

趋势：**"TS 写 Agent 核心 + Rust 写系统层"是主流分工**；真正把核心整体改成 Rust 的只有 Codex（及其 VM 沙箱）与 Goose / Zed / Warp。**单文件原生二进制**（Rust 或 Bun 编译）成为首选分发形态，"零依赖安装"是 Codex 当年重写的头号动机，Claude Code / OpenCode / Cline / Amp 也都走 Bun 编译。

### 4.3 插件 / 扩展机制分布

| 机制                             | 采用者                                                                                                                                                                                                                                                                   | 能力范围                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| **MCP**（工具 / 资源协议）       | 除 Aider（无原生 MCP）外几乎全部产品                                                                                                                                                                                                                                     | 给模型暴露工具；已扩展到自定义 UI（MCP Apps / `@modelcontextprotocol/ext-apps`）      |
| **TS/JS 插件代码**               | OpenCode（Psychoscript：UI + 命令 + 服务，能力声明 + 默认拒绝 + 热重载）、DSH（Cordis：模型 / 工具 / UI / agent 循环皆插件，npm 包分发）、Amp（`PluginAPI`：注册工具、拦截工具调用）、Kilo（"一切皆插件"内核）、Claude Code（插件包含 skills / hooks / MCP / subagents） | 从"扩展工具"到"**扩展整个 UI**"不等；OpenCode 与 Kilo 甚至让内置功能也走同一插件通道  |
| **ACP**（Agent Client Protocol） | MiniMax、Cline、Qwen、Goose、DSH、Gemini/Antigravity、Zed；Kilo（其内置的 opencode 包含 `acp/` 模块）                                                                                                                                                                    | 编辑器 / 外部客户端与 Agent 的标准接口；**成为"无 IDE 扩展"产品接入编辑器的默认方式** |
| **VS Code 扩展 API**             | Cursor、Windsurf/Devin、Kiro、Cline、Kilo、Roo                                                                                                                                                                                                                           | 继承整个 VS Code 插件生态                                                             |
| **WASM**                         | Zed（扩展即 Rust→WASM）、MiniMax（QuickJS WASM 跑 `run_code`）、OpenCode（Web 端整体 WASM）                                                                                                                                                                              | 沙箱化脚本执行                                                                        |
| **Rust 原生扩展 API**            | Codex（`codex-rs/ext`）                                                                                                                                                                                                                                                  | 面向 Rust 贡献者，不面向 JS 生态                                                      |

### 4.4 开源 vs 闭源

| 模式               | 产品                                                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 全开（CLI + 桌面） | **DeepSeek Harness**（MIT）、**OpenCode**（MIT）、**Cline**（Apache-2.0）、**Kilo Code**（MIT，桌面仓库公开但"不以社区贡献为重点"）、Qwen Code（Apache-2.0）、Goose（Apache-2.0）、Zed（GPL-3.0 + Apache-2.0 组件） |
| 核心开源、桌面闭源 | Codex（CLI Apache-2.0；桌面明确不开放）、MiniMax Code（CLI MIT；桌面 UI 闭源）                                                                                                                                      |
| 全闭源             | Claude Code（CLI 商业许可）、Cursor、Windsurf/Devin、Warp、Kiro、TRAE SOLO、ZCode、Amp（源码当前不可达，未确认）                                                                                                    |

### 4.5 相邻参照：写作 / 知识管理 / AI 聊天类 local-first 应用

> 与"小说 App"形态更接近的样本，用于校准壳选择。

| 产品              | 桌面壳                                                                   | UI / 编辑器                                    | 移动端                                 | 插件                                                                             | 证据（置信度）                                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------ | ---------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Obsidian**      | Electron（本机 1.12.7，482 MB）                                          | Web 编辑器（具体编辑器组件未核实）             | **Capacitor**（官方论坛管理员回复）    | **JS 插件 API，桌面 / 移动同一套 API**（官方文档提醒移动端无 Node/Electron API） | 本机实测 + <https://forum.obsidian.md/t/40125> + <https://docs.obsidian.md/Plugins/Getting+started/Mobile+development>（确认 / 高度可信）                                                                        |
| **Joplin**        | Electron + electron-builder + React + Redux + CodeMirror                 | Web                                            | **React Native**                       | 插件（JS）                                                                       | `packages/app-desktop/package.json`、`packages/app-mobile/package.json`（确认）                                                                                                                                  |
| **思源笔记**      | Electron + electron-builder + webpack                                    | Web                                            | 另有 `build:mobile` 产物（形态未核实） | 插件 / 挂件（细节未核实）                                                        | `app/package.json`（确认）                                                                                                                                                                                       |
| **Cherry Studio** | Electron（electron-vite + electron-builder；2026-09 升级到 Electron 44） | React + **TipTap（ProseMirror）** + CodeMirror | 无独立移动端（未核实）                 | MCP、知识库                                                                      | `package.json` + 官方架构文档 <https://github.com/CherryHQ/cherry-studio/blob/fc9f6fae785de04dcd111c6ac465ffd0d54a6085/docs/references/architecture-overview.md>（确认）                                         |
| **Jan**           | **Electron → Tauri 2**（`src-tauri/tauri.conf.json` v0.8.4）             | React Web                                      | 迁移动机之一                           | 扩展（JS）                                                                       | Jan 团队公告帖（Reddit）："Switched from Electron to Tauri… Tauri helps us bring Jan to new platforms like mobile" <https://reddit.com/r/LocalLLaMA/comments/1lf5yog/>（高度可信；迁移时间按帖子推断为 2025 年） |

---

## 5. 对我们小说 App 的启示

**约束回顾**：桌面 Windows/macOS 优先；移动端（iOS/Android）也要好；丰富的 JS/TS 插件 API；中文长文本写作；AI 驱动开发；开源免费；local-first。另外注意到本机 `/Applications/Lore.app`（0.1.1，bundle id `dev.lore.app`）是一个 **Flutter macOS** 构建（71 MB，含 `FlutterMacOS.framework`）——仅凭名称推测它可能是本项目已有的 Flutter 原型，以下建议把"团队可能已有 Flutter 积累"纳入考虑。

### 5.1 壳的选择：三条可行路线与本调研给出的证据权重

| 路线                             | 行业验证度（本调研）                                     | 对"丰富 JS 插件"的支持                                                                                                                                                                         | 对"中文长文本"的支持                                                                                                  | 移动端                                                                                              | 主要风险                                                                                                                            |
| -------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Electron + Web UI**            | ★★★★★（11 个 Agent 桌面端 + 4 个写作类应用）             | **最好**：插件 = 普通 JS/TS 包，可用 DOM、ProseMirror / TipTap / Lexical / CodeMirror 6 等成熟编辑器生态（DSH 用 Lexical + CodeMirror 6、Cherry Studio 用 TipTap、AiderDesk 用 CodeMirror 6）  | **最好**：Chromium 的 IME（composition 事件）与 CJK 排版最成熟、三平台一致                                            | 需另起 Capacitor / RN / 原生（Obsidian 用 Capacitor 复用同一 Web 代码与插件 API）                   | 体积与内存高（本机样本 482 MB–1.4 GB）、非原生外观（Gruber 对 Claude Desktop 的批评正是"设计不原生"，而非仅仅因为是 Electron）      |
| **Tauri 2 + Web UI + sidecar**   | ★★★（Cline、Qwen、Jan、Kiro CLI 壳）                     | 好：前端仍是 Web，插件机制可照搬 Electron 方案；Node 侧能力放进 Bun/Node sidecar（Cline / Qwen 的做法）                                                                                        | 好，但**依赖系统 WebView**（macOS WKWebView、Windows WebView2、Linux WebKitGTK）——IME、字体回退、滚动惯性需逐平台验证 | Tauri 2 官方支持 iOS / Android（Jan 的迁移动机即移动端；Qwen 仓库已有 `mobile-shell`）              | 三平台渲染差异；Linux WebKitGTK 维护成本；Windows 需引导安装 WebView2；若要跑 TS 核心，仍需捆绑 Node/Bun 运行时（体积优势缩水）     |
| **Rust 原生 GPU（Rune / GPUI）** | ★（OpenCode 4 天前才稳定发布；Zed 是编辑器而非写作工具） | 可行但全新：OpenCode 证明"Rust UI + 纯 Rust JS 引擎（Psychoscript）+ 声明式 `ui.*` 节点 + `plugin.toml` 能力声明"可以做出**无 DOM 的 JS 插件系统**；但插件作者失去 DOM/CSS 与所有 Web 编辑器库 | 未知：Rune 的 `TextEdit` / IME 桥接刚建成（PLAN.md 标注 Built），中文长文的断行、标点、竖排、批注等均**未见公开验证** | Rune 声称覆盖 iOS/Android（示例仓库有 `ios-hello`、`android-hello`），GPUI 的 iOS 仍为 experimental | 框架 pre-release、单一厂商维护；OpenCode 的桌面工作区自述"无自动化测试"；富文本基础设施薄弱；GPL（Zed）不适用于闭源但对我们开源无碍 |
| **Flutter**                      | 本调研范围内 0 个 Agent 桌面采用                         | 需要自带 JS 引擎（QuickJS / Hermes 等 FFI 方案）并自设计插件 UI 模型；无法复用 Web 编辑器生态                                                                                                  | 本次未取证；需与 Web 方案用同一口径实测中文 IME 与长文排版                                                            | **最好**（单代码库）                                                                                | 与"JS 插件 + Web 生态"目标错位                                                                                                      |

**建议的主判断**：

1. **若 JS 插件 API 是产品的核心卖点（像 Obsidian 那样），UI 应当是 Web 技术**——这是本次调研里所有"插件生态丰富"的产品（Obsidian、DSH、OpenCode 旧版、Kilo、VS Code 系）的共同前提。壳在 Electron 与 Tauri 之间二选一，而不是先换 UI 技术。
2. **Electron vs Tauri 的取舍点**：Electron 赢在"三平台渲染与 IME 绝对一致、零 WebView 运行时问题、AI 代理对其极为熟悉"；Tauri 赢在"体积（不含 Chromium）、内存、以及通往 iOS/Android 的同一条路"。对文本为主、需要长文中文编辑的应用，**IME 一致性权重很高**，建议在决策前做一次小规模中文输入法（macOS 简体拼音 / 搜狗 / 微软拼音 + Windows 微软拼音 / 搜狗）在 WKWebView / WebView2 / WebKitGTK 下的组合输入实测——这正是本调研无法回答、却最可能翻盘的因素。
3. **Rune / GPUI 路线**：本调研只能证明它"可行且有人押注"，不能证明它"适合长文中文写作 + 第三方插件生态"。建议定位为观察项，详见姊妹报告 `rune-feasibility.md`。

### 5.2 架构：采用"本地核心服务 + 前端客户端"

DSH（Electron 转发到 Host）、Codex（`app-server`）、Qwen（`qwen serve` + 一次性 bearer token）、OpenCode（`opencode serve`）、Cline（Bun sidecar 启动 Hub）、Kilo（CLI 作为 agent server）都是这个结构；Claude Desktop 与 MiniMax Code 则把运行时直接嵌进 Electron 主进程，但"UI 与核心解耦"的原则相同。对我们的意义：

- **壳可替换**：先做 Electron，日后要换 Tauri 或上移动端 WebView，前端与核心不动（Qwen 的 Electron → Tauri 迁移就是"换壳不换 UI"）。
- **插件边界清晰**：插件 API 建立在本机协议（HTTP/WS/JSON-RPC）或稳定的 TS SDK 上，而不是 Electron 的 `ipcRenderer` 上；DSH 的做法是 Electron 主进程持有一份随机凭证并代理请求，渲染进程拿不到凭证——**移动端 / 远程网页接入时天然有授权模型**。
- **手机远程控制几乎免费**：Qwen 的"Local Control"（二维码分享到同一 Wi-Fi 的手机）、MiniMax 的 "Remote Control / IM" 都建立在这个架构上。小说 App 的"手机上看进度 / 审阅 / 续写"可以同法实现。
- **Agent 可驱动 App**：Rune 的卖点之一是"为被编码代理无头驱动而设计"；对 Web 路线而言，等价物是 Playwright 驱动的本地服务 + 稳定 API，这正是 Cline 桌面端（Next.js UI 可在浏览器独立运行）带来的测试便利。

### 5.3 插件系统的设计参照

| 参照                              | 可借鉴点                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Obsidian**                      | 桌面与移动**同一套 JS 插件 API**；官方明确"移动端没有 Node/Electron API"——提醒我们从第一天就区分"核心 API"与"桌面专属 API"                                          |
| **OpenCode Psychoscript**         | `plugin.toml` 声明 `capabilities`，第三方插件**默认拒绝**未声明的特权调用；`contract` 版本号管理兼容性；热重载（`--plugin-hot`）；为插件提供 `.d.ts` 与 JSON schema |
| **DSH Cordis**                    | 插件是普通 npm 包，由应用内捆绑的包管理器安装；热重载 + 可逆副作用让插件可安全卸载；**"内置功能也走插件通道"**保证 API 足够强                                       |
| **Kilo Desktop**                  | "每个功能、连壳都是插件"——验证了插件内核可以作为 App 的组织原则                                                                                                     |
| **Claude Code 插件 / Codex 插件** | "声明式清单（plugin.json）+ 市场是一个 JSON 清单文件 / git 仓库"的轻量分发模式，适合起步阶段                                                                        |

### 5.4 体积与内存：由"捆绑了什么"决定

- 本机实测的 Electron 应用跨度是 482 MB（Obsidian，纯 UI）到 1.4 GB（ChatGPT/Codex，捆绑 377 MB CLI + 247 MB computer-use Node 运行时）；DSH 1.0 GB 中运行时（Python/Node/pnpm）占 310 MB。
- 样本中最小的 Electron 应用是 Obsidian（482 MB）；其中 Electron Framework 本体约 270–380 MB（随版本不同），这是 Electron 路线无法回避的固定成本。如果我们的核心用 Rust 或 Bun 单文件实现并作为 sidecar 捆绑，要再预留 100–250 MB。
- Tauri 壳本体通常在 10 MB 量级（本次未实测），但 Qwen / Cline 仍需捆绑 Node/Bun 运行时；Kiro CLI 桌面壳（Rust + wry）体积 1.3 GB 是因为捆绑了 1.07 GB 的 `kiro-cli-chat`。**原生壳不等于小体积，关键看是否携带解释器与模型。**
- 原生 GPU 路线才能把体积与内存压到另一个量级（Zed 191 MB、OpenCode 354 MB；OpenCode 宣称"低至 40 MB CPU / 90 MB GPU"内存，但为厂商口径、无测量方法）。

### 5.5 针对"中文长文本写作"的提醒

- 本调研中的 Agent 产品几乎不涉及"长文富文本编辑"这一难点（它们重聊天流、diff、终端）。**最接近的参照是 DSH（Lexical 用于会话输入框 + CodeMirror 6 做文档预览）、Cherry Studio（TipTap/ProseMirror）、AiderDesk（CodeMirror 6）**——全部在 Web 技术栈上。
- Rune 的 PLAN.md 把 "Text editing / IME" 标为 **Built**（macOS / Windows / Wayland / Android / iOS / web 的原生 IME 桥接），但 "rope/`sum_tree` backing、iOS 放大镜、Writing Tools" 仍为 **Target**——即它自己承认长文编辑的基础数据结构尚未完成。
- Warp 的 UI 框架"受 Flutter element model 启发"、GPUI 用类 Tailwind 的 Rust 链式调用，都说明原生 GPU 框架在"像 Web 一样写 UI"上还在追赶，而非超越。

### 5.6 一句话结论

> **以 Web 技术（React + ProseMirror/Lexical/CodeMirror 6）做 UI 与插件宿主，以"本地核心服务 + 客户端"分层，壳在 Electron（稳妥、IME 与渲染最一致）与 Tauri 2（更轻、通往移动端）之间按中文 IME 实测结果决定；Rune / GPUI 作为观察项而非首选；Flutter 仅当"移动端优先级远高于 JS 插件生态"时才应成为主壳。**

---

## 6. 未确认 / 信息缺口清单

| #   | 事项                                                                                                                       | 现状                                                                                                                                                    | 已尝试的来源                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1   | **Claude Desktop 的 Windows 端**与最新 macOS 版本的产物级验证                                                              | 仅 macOS 第三方拆解（2026-09，v1.40609.1）与负责人表态；本机未安装 Claude.app（仅有 `~/Applications/Claude Code URL Handler.app` 存根，4 KB，无二进制） | telkins.com 拆解、HN、Daring Fireball、官方文档                          |
| 2   | **Claude Code CLI 的 UI 库细节**（Ink 分支、Yoga、Zustand、Commander）                                                     | 来自 2026-03 泄露 source map 的二手分析；本机二进制只能确认 Bun / JavaScriptCore / `ink` / `yoga` 符号存在                                              | 本机 `strings`、npm registry、wavespeed.ai / zhanghandong.github.io 分析 |
| 3   | **Codex IDE 扩展 / JetBrains 集成的源码状态**与 `codex-rs/ext`、`v8-poc`、`code-mode` 的用途                               | 开源仓库树中无 IDE 扩展源码；这些 crate 的设计文档未深究                                                                                                | `openai/codex` 仓库树、issue #10733、官方 IDE 文档                       |
| 4   | **MiniMax Code 是否有自研 IDE 扩展**                                                                                       | README 只列 ACP（Zed / JetBrains / Neovim）；未见 VS Code / JetBrains 扩展市场页                                                                        | 仓库 README（中英）、官网                                                |
| 5   | **DSH 对原生 Claude / Codex harness 的接入形态**（`@anthropic-ai/claude-agent-sdk`、`@openai/codex` 出现在依赖豁免清单中） | 仅见 `pnpm-workspace.yaml` 注释，未阅读对应包的实现                                                                                                     | `pnpm-workspace.yaml`、仓库树                                            |
| 6   | **Qwen Code Desktop 是否已正式对外发布**                                                                                   | 仓库版本号 0.0.1，README 描述了签名发布流程，但未找到下载页                                                                                             | 仓库 README / CHANGELOG / tauri.conf.json                                |
| 7   | **Qwen Code 的移动端形态**（`mobile-shell`、`mobile-mcp`、`web-shell`）                                                    | 仅确认存在 Android gradle 工程目录                                                                                                                      | 仓库树                                                                   |
| 8   | **Amp 非 macOS 平台 App 的框架**（iPhone/iPad/Android/Windows/Linux）与源码公开状态                                        | 仅 macOS 端有产物证据（原生 SwiftUI）；`amp-source/amp`、`sourcegraph/amp` 均不可达                                                                     | ampcode.com 文档、`git ls-remote`                                        |
| 9   | **Antigravity 桌面 App / IDE 的壳**与其 CLI 实现语言                                                                       | 仅二手拆解称 Electron / VS Code 分支 / TypeScript                                                                                                       | doubleagent 拆解、antigravity.google 文档                                |
| 10  | **Cursor、Windsurf 的公司层面变动**（SpaceX 收购、Grok Build、Windsurf 品牌存续）                                          | 仅 editors.dev 等二手来源                                                                                                                               | editors.dev、devtune.ai                                                  |
| 11  | **Warp 是否有第三方 UI 插件 API**                                                                                          | 官方文档未找到                                                                                                                                          | docs.warp.dev                                                            |
| 12  | **Tauri 路线在 Windows（WebView2）/ Linux（WebKitGTK）下的中文 IME 与长文渲染表现**                                        | 本调研只能在 macOS 上做产物检查，**未做任何运行时实测**                                                                                                 | —                                                                        |
| 13  | **Rune 在中文长文（断行、标点挤压、竖排、批注）与 IME 上的真实表现**                                                       | 仅见 PLAN.md 的 Built / Target 标注，无第三方验证                                                                                                       | anomalyco/rune PLAN.md                                                   |
| 14  | **各产品的内存占用**                                                                                                       | 除 OpenCode 的厂商口径（"40 MB CPU / 90 MB GPU"）与 Cursor 的 OOM 博客外，无可靠公开数据；本次未做运行时测量                                            | OpenCode changelog、cursor.com/blog                                      |
| 15  | **Logseq、AFFiNE、AnythingLLM 的当前壳**                                                                                   | raw 路径猜测均 404，未进一步核实                                                                                                                        | raw.githubusercontent.com                                                |
| 16  | **Kilo Code 早期 Go 版 CLI 的替换时间线**、Cline Go 版 CLI 的下线时间                                                      | 仅由"仓库已无 go.mod / go 目录"推断                                                                                                                     | 仓库树、旧 PR                                                            |

---

## 附录 A：本机实测产物明细（macOS，2026-12-21，只读检查）

| App                                    | 版本          | bundle id                     | 体积       | 壳判定依据                                                                                                                                          |
| -------------------------------------- | ------------- | ----------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| ChatGPT（Codex）                       | 26.1120.50957 | com.openai.codex              | 1.4 GB     | `Codex Framework.framework`（Chromium 158.0.8127.89，Node 26.13.1）、`app.asar`（`openai-codex-electron`）、`electron.icns`、`default_app`、Sparkle |
| DeepSeek Harness                       | 0.2.2-rc.2    | com.deepseek.dsh              | 1.0 GB     | Electron 44.7.0 / Chrome 152 / Node 24.21、Squirrel、`app-update.yml`                                                                               |
| MiniMax Code                           | 3.1.4         | com.minimax.agent.cn          | 853 MB     | Electron 42.8.0 / Chrome 148 / Node 24.18、Squirrel、`app.asar`（`@mmx-agent/electron`，Next.js）                                                   |
| Cursor                                 | 2.6.12        | com.todesktop.230313mzl4w4u92 | 768 MB     | Electron Framework + 四 Helper + Squirrel、`Resources/app/`、`LICENSES.chromium.html`                                                               |
| Devin（Windsurf 代码库）               | 3.10.31       | com.exafunction.windsurf      | 1.1 GB     | 同上（VS Code 分支布局）                                                                                                                            |
| Kiro                                   | 0.9.2         | dev.kiro.desktop              | 722 MB     | 同上（VS Code 分支布局）                                                                                                                            |
| TRAE SOLO                              | 0.1.2         | com.trae.solo.app             | 612 MB     | Electron Framework + 四 Helper + Squirrel、`app/`、`app-update.yml`                                                                                 |
| ZCode                                  | 4.2.1         | dev.zcode.app                 | 901 MB     | Electron Framework + 四 Helper + Squirrel、`app.asar`                                                                                               |
| **OpenCode**                           | 2.6.6         | ai.opencode.desktop           | **354 MB** | 仅 `Squirrel.framework`；主程序 107 MB；`rune_` ×260、`psychoscript` ×95、`wgpu` ×15；无 Electron / asar                                            |
| **Zed**                                | 1.33.0        | dev.zed.Zed                   | **191 MB** | 无 Frameworks；单二进制 184 MB；`gpui` ×444；Metal                                                                                                  |
| **Amp**（DMG 解包）                    | 1.0           | com.ampcode.amp.macos         | **25 MB**  | 仅 Sparkle；SwiftUI / AppIntents / WebKit / JavaScriptCore；Widget + Share Extension                                                                |
| Obsidian                               | 1.12.7        | md.obsidian                   | 482 MB     | Electron Framework + 四 Helper + Squirrel、`app.asar` + `obsidian.asar`                                                                             |
| Kiro CLI                               | 2.16.0        | com.amazon.codewhisperer      | 1.3 GB     | 无 Frameworks；`kiro_cli_desktop` 113 MB：`wry` ×42、`tao` ×103、`WKWebView` ×38、`rustc` ×605；`kiro-cli-chat` 1.07 GB                             |
| Lore（疑为本项目原型，`dev.lore.app`） | 0.1.1         | dev.lore.app                  | 71 MB      | `FlutterMacOS.framework`、`App.framework`、file_picker / shared_preferences 插件包                                                                  |

本机 CLI 二进制：`claude` 2.1.193（212 MB，`Bun v1.4.0 (macOS arm64)`、JavaScriptCore ×818、`ink` ×2903、`yoga` ×27）；`opencode` 2.4.6（226 MB，`bun-v1.4.4`、`@opentui` ×22、`hono` ×42、`solid-js` ×6）；`dsh`（nvm 全局目录下的 Node 脚本 `lib/bin.js`）。

## 附录 B：Star 数（GitHub，2026-12-21）

deepseek-ai/deepseek-harness 298.0k · anomalyco/opencode 234.8k · anthropics/claude-code 159.9k · openai/codex 139.4k · electron/electron 124.4k · tauri-apps/tauri 113.9k · google-gemini/gemini-cli 110.1k · zed-industries/zed 97.3k · cline/cline 72.3k · aaif-goose/goose 58.0k · Aider-AI/aider 50.6k · QwenLM/qwen-code 31.5k · Kilo-Org/kilocode 28.4k · RooCodeInc/Roo-Code 24.2k（已归档） · anomalyco/rune 13.4k · zed-industries/gpui 8.2k · MiniMax-AI/minimax-code 3.9k · hotovo/aider-desk 1.5k · Kilo-Org/kilo-desktop 37

## 附录 C：主要来源索引

- Claude：HN <https://news.ycombinator.com/item?id=47104973> · Daring Fireball <https://daringfireball.net/linked/2026/08/02/cherny-claude-swift> · 拆解 <https://telkins.com/blog/a-teardown-of-the-claude-desktop-app> · dbreunig <https://www.dbreunig.com/2026/02/21/why-is-claude-an-electron-app.html> · 官方文档 <https://code.claude.com/docs/en/desktop>、<https://code.claude.com/docs/en/vs-code>、<https://code.claude.com/docs/en/jetbrains>、<https://docs.anthropic.com/en/docs/claude-code/installation>
- Codex：Rust 重写公告 <https://github.com/openai/codex/discussions/1174> · InfoQ <https://www.infoq.com/news/2025/06/codex-cli-rust-native-rewrite/> · Codex app 发布 <https://openai.com/index/introducing-the-codex-app/> · Simon Willison <https://simonwillison.net/2026/Feb/2/introducing-the-codex-app/> · Kitze 拆解 <https://www.kitze.io/posts/codex-electron-app-technical-breakdown> · ayoalfonso 拆解 <https://ayoalfonso.com/posts/codex-app-deep-dive/> · 不开放源码 <https://github.com/openai/codex/issues/10733> · OWL <https://openai.com/index/building-chatgpt-atlas> · 插件 <https://developers.openai.com/codex/plugins> · 迁移到新版 ChatGPT 桌面端 <https://help.openai.com/en/articles/20001276-moving-to-the-new-chatgpt-desktop-app>
- MiniMax Code：仓库 <https://github.com/MiniMax-AI/minimax-code> · 官方文档 <https://code.minimax.cn/docs/community/minimax-code-linux>、<https://code.minimax.cn/docs/code/welcome> · Linux 社区重打包 issue <https://github.com/MiniMax-AI/minimax-code/issues/510>
- DeepSeek Harness：官网 <https://www.deepseek.com/en/harness/> · 仓库 <https://github.com/deepseek-ai/deepseek-harness>（`apps/desktop/README.md`、`pnpm-workspace.yaml`）· editors.dev <https://editors.dev/agents/deepseek-harness/> · tomrochette <https://tomrochette.com/agents/harnesses/deepseek-harness/>
- OpenCode：v2.6.0 changelog <https://opencode.ai/changelog/v2.6.0> · 仓库 <https://github.com/anomalyco/opencode>（`packages/desktop`、`packages/cli-rs`）· Rune <https://github.com/anomalyco/rune>（PLAN.md、REACT.md、ELECTRON.md）· The New Stack <https://thenewstack.io/opencode-rust-desktop-rewrite/> · The Browser Dev <https://thebrowser.dev/news/2026/12/18/opencode-replaces-electron-with-rust-rune/> · rust.dev <https://rust.dev/news/opencode-260-rune-stable-desktop-web> · Lexidium <https://blog.lexidium.com/software/opencode-desktop-rune-electron-migration>
- Cursor：官方博客 <https://cursor.com/blog/app-stability> · Pragmatic Engineer <https://newsletter.pragmaticengineer.com/p/cursor> · 本机拆解记录 <https://github.com/Zhao-Jan/The-Agent-Network/blob/main/docs/teardowns/2026-07-11-cursor-product-teardown.md>
- Windsurf / Devin：changelog <https://windsurf.com/changelog/windsurf-next> · 本机 Devin.app
- Cline：仓库 <https://github.com/cline/cline>（`apps/examples/desktop-app`、`apps/cli`）· Releases <https://github.com/cline/cline/releases> · issue #14775 <https://github.com/cline/cline/issues/14775>
- Gemini / Antigravity：<https://geminicli.com/> · 仓库 <https://github.com/google-gemini/gemini-cli> · Antigravity CLI <https://github.com/google-antigravity/antigravity-cli> · Antigravity IDE 扩展 <https://antigravity.google/docs/ide/extensions> · 迁移报道 <https://devfab.ai/compare/cursor-vs-gemini-cli>、<https://kipt.me/guides/gemini-cli>
- Qwen Code：仓库 <https://github.com/QwenLM/qwen-code>（`packages/desktop`、`packages/web-shell`）· 架构文档 <https://qwenlm.github.io/qwen-code-docs/en/developers/architecture/>
- Aider：仓库 <https://github.com/Aider-AI/aider> · AiderDesk <https://github.com/hotovo/aider-desk>、<https://aiderdesk.dev/docs/getting-started/source-code-map>
- Goose：`ui/desktop/README.md`、`ui/desktop/package.json`、`crates/goose-cli/Cargo.toml`（<https://github.com/aaif-goose/goose>）
- Amp：npm 包变更公告 <https://ampcode.com/news/npm-package-changes> · macOS App 文档 <https://ampcode.com/docs/apps/mac> · 下载页 <https://ampcode.com/app> · 插件 API <https://ampcode.com/docs/plugin-api>
- Zed / GPUI：仓库 <https://github.com/zed-industries/zed> · GPUI <https://github.com/zed-industries/gpui> · 独立仓库公告 <https://zed.dev/blog/gpui-own-repository>
- Warp：架构文档 <https://docs.warp.dev/contributing/architecture> · 终端概览 <https://warpdotdev-warp.mintlify.app/terminal/overview> · 博客 <https://warp.dev/blog/why-is-building-a-ui-in-rust-so-hard>
- Kilo Code：仓库 <https://github.com/Kilo-Org/kilocode> · 桌面端 <https://github.com/Kilo-Org/kilo-desktop> · What's New <https://kilo.ai/docs/code-with-ai/platforms/vscode/whats-new>
- Roo Code：sunset 文档 <https://github.com/RooCodeInc/Roo-Code-Docs/blob/main/docs/sunset.md> · The New Stack <https://thenewstack.io/roo-code-cloud-ides-ai-coding>
- 相邻参照：Obsidian 移动端 <https://forum.obsidian.md/t/40125>、<https://docs.obsidian.md/Plugins/Getting+started/Mobile+development> · Joplin <https://discourse.joplinapp.org/t/consider-tauri-instead-of-electron/20621> · Jan <https://reddit.com/r/LocalLLaMA/comments/1lf5yog/>、<https://github.com/janhq/jan/issues/4485> · Cherry Studio 架构文档（见 4.5 表）
