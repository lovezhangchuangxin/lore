# 开源小说写作 / 阅读软件全景调研（截至 2026-12-21）

> 调研日期：2026-12-21  
> 方法：GitHub REST API（`gh api`，已认证）逐仓库取 stars / license / language / pushed_at / releases；直接读各仓库根目录清单（`package.json` / `Cargo.toml` / `src-tauri/Cargo.toml` / `pubspec.yaml` / `pyproject.toml` / `requirements.txt` / `build.gradle` / `meson.build` / `CMakeLists.txt` / `go.mod`）确认技术栈；GitHub topic / 搜索 API 发现新项目；`gh api search/issues` 核实 IME 问题状态；web search 补充中文社区与评测来源。所有克隆/抓取缓存在 `/tmp/oss-novel-research/`，未写入本项目其他文件。  
> 置信度约定：**【A】**= GitHub API / 源码清单文件可直接证实；**【B】**= README / 官方文档 / 第三方评测声称，未见独立验证；**【C】**= 公开信息不足或未能核实。  
> 口径：stars 均为 2026-12-21 当天 GitHub API 返回值（四舍五入到个位）；"活跃度"列写最近一次 push 日期，括号内为最新 release。

---

## 1. Executive Summary（结论先行）

1. **格局**：开源小说软件分三条互不相通的线——(a) 国际"经典写作工作室"（novelWriter / Manuskript / bibisco / STARC，Python-Qt 或 C++-Qt，单机、零插件、单人维护）；(b) 中文"AI 长篇 IDE"（2025–2026 爆发，20+ 个项目，几乎全是 Electron + React/Vue，卖点是大纲/人物状态/伏笔追踪/防吃书，**没有一个开放插件 API**）；(c) 通用阅读器（Calibre / KOReader / Koodo / Readest / Anx，技术栈最杂：Python+Qt、Lua、Electron、Tauri 2、Flutter）。
2. **最值得注意的项目**：**Readest**（Tauri 2 + Next.js，六端含 iOS/Android/App Store，27.5k★，AGPL，开源核心 + 付费云）、**思源笔记**（47.8k★，集市 751 个插件，是"中文 + 本地优先 + 插件"的唯一规模化样本）、**易创 easy-writing**（Tauri 2 + Vue + TipTap，1.1k★，网文作者痛点清单最完整）、**Drifting**（Tauri 2 + React + TipTap 起步，2026-11 决定**全量重写为 Rust + GPUI + Loro**，并公开了 WebView 方案在 150 万字工程上的性能基线）、**书童 Pagekin**（3.5k★，Electron，开源 AI 长篇写作里最成熟）、**Koodo Reader**（29.2k★，Electron，六端）、**KOReader**（Lua 插件生态，32k★）、**Obsidian**（闭源标杆：11,939 个社区插件）。
3. **技术栈趋势**：桌面写作/笔记类 Electron 仍占绝对多数（本文统计 19/41）；Tauri 2 在 2025–2026 进入该领域（Readest、易创、Drifting），Readest 证明 Tauri 2 可以上架 iOS App Store；但 **Drifting 用数据说明 WebView + ProseMirror 在百万字长文上有天花板**，正转向 GPUI；Flutter 在阅读器（Anx）与跨端写作/知识库（reveric、AppFlowy）中是四端方案；Qt 系是国际老牌写作工具的宿命，但维护者老化（Manuskript、bibisco、oStorybook）。
4. **插件机制**：能"改编辑器 + 加面板 + 有市场"的只有 **Obsidian**（CM6 Extension 级）和 **思源**（`Plugin` 类、桌面/移动可运行、751 插件）；Joplin（462 插件，但不能扩展编辑器，移动端不支持插件）、Logseq（插件 API 与内部状态强耦合，编辑器困在 CM5）次之；KOReader（Lua 全权访问）和 Calibre（Python，6 类基类）是"老式全权插件"；**所有小说专用写作工具（含 20+ 个中文 AI 写作 IDE）都没有用户插件机制**。
5. **IME / 中文输入风险是选型的第一约束**：Tauri 在 Windows WebView2 上 2026 年仍有 4 个 open 的 CJK IME bug（首次聚焦冻结 #15436、候选窗跑到屏幕左上角 #16391 / wry#1908、contentEditable 丢首个 CJK 字符与中文标点重复 WebView2Feedback#5625、多窗口切换候选窗脱离 #5799），macOS 上第三方输入法丢首键（#15924）和 WKWebView 停止出帧（wry#1848）也 open；GPUI 的 macOS 中文输入"时灵时不灵"（zed#59882）被以不修关闭。**无论选哪条栈，IME 测试矩阵都必须是发布门禁。**
6. **法律教训**：阅读（Legado）原作者 2026-05 因侵犯著作权罪被判 2 年，仓库被清空只剩公告（47.4k★ 仍在），社区 fork 接棒。我们的阅读侧必须只做本地文件，官方市场不收任何"书源/内容获取"类插件。
7. **直接竞品判断**：**"开源 + 本地优先 + 中文长篇 + 强插件"这个组合目前没有直接竞品**。最接近的四个各缺一角：思源（插件强但块 JSON 锁定、通用 PKM、AGPL）、易创（网文痛点全但 SQLite 单库、AI 优先、无插件）、Drifting（MD 文件夹 + 写作工作室定位最像我们，但单人 + 转向 GPUI + 无插件 + 暂停移动端）、Legado fork（中文阅读体验标杆但 Android 单端、无写作、法律阴影）。
8. **对我们最有价值的 3 条启示**：
   - **抄**：Obsidian/思源的"核心稳定 + 插件做垂直"分层（Obsidian 11.9k 插件证明生态飞轮成立）；易创的网文基础功能清单（敏感词、码字日历、专注/自爆、手机阅读预览、TXT+JSON 备份）；Readest 的 Tauri 2 六端交付路径；Drifting 的性能预算表（按键到帧 ≤16ms、打开 2 万字章节 ≤80ms、空闲 CPU ≤1%）。
   - **避**：内容获取（法律）；块 JSON / 单文件工程格式（数据信任）；把人物/时间线等垂直功能做进核心（2026 年已有 20+ 个 AI 小说 IDE 在卷这件事，我们应该做平台而不是第 21 个）；插件 API 无沙箱且移动端不可用（思源、Joplin 的共同短板）。
   - **先打赢**：① 三端中文 IME 零丢字、候选窗跟随光标；② 百万字工程的打开/检索/切章速度（按章文件化 + Rust 侧索引 + 懒加载）；③ 不丢稿（明文 MD/TXT + 自动保存 + 快照，用户能在文件管理器里看到自己的书）。

---

## 2. 总表

### 2.1 A. 中文写作 / 阅读（含 Legado 生态）

| 项目                                           | 定位                            | 平台                                 | 壳/框架                                                            | 语言                 | 存储格式                                                | 插件机制                                                                                             | Stars  | 协议                             | 活跃度(最近更新)                              | 状态                            |
| ---------------------------------------------- | ------------------------------- | ------------------------------------ | ------------------------------------------------------------------ | -------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------ | -------------------------------- | --------------------------------------------- | ------------------------------- |
| gedoor/legado（阅读3.0）                       | Android 阅读 + 书源             | Android                              | 原生 Android                                                       | Kotlin               | SQLite 书架 + 本地 TXT/EPUB；书源 JSON                  | 书源规则引擎（JSON+JS/正则/XPath），非插件 API                                                       | 47,435 | 原为 GPL-3.0，现仓库已无 LICENSE | 2026-05-27（仅一条"公告"提交）                | **已清空停更**（作者获刑）【A】 |
| HapeLee/legado-with-MD3                        | Legado MD3 重构 fork            | Android                              | 原生（View→Compose 迁移中）                                        | Kotlin               | 同上                                                    | 同上                                                                                                 | 7,834  | GPL-3.0                          | 2026-12-14（3.26.34，2026-12-05）             | 活跃【A】                       |
| Luoyacheng/legado-E（阅读 Sigma）              | Legado 继承 fork                | Android                              | 原生                                                               | Kotlin               | 同上                                                    | 同上                                                                                                 | 3,326  | GPL-3.0                          | 2026-08-01（3.26.030717，2026-03-07）         | 半活跃【A】                     |
| LegadoTeam/legado                              | Legado 接棒 fork                | Android                              | 原生                                                               | Kotlin               | 同上                                                    | 同上                                                                                                 | 2,285  | GPL-3.0                          | 2026-12-14（3.26101819，2026-10-18）          | 活跃【A】                       |
| mgz0227/legado-Harmony                         | Legado 鸿蒙版                   | HarmonyOS NEXT                       | ArkTS                                                              | TypeScript           | 同上                                                    | 同上                                                                                                 | 2,285  | GPL-3.0                          | 2026-10-26                                    | 活跃【A】                       |
| siyuan-note/siyuan（思源笔记）                 | 块编辑知识库（中文作者常用）    | Win/mac/Linux/Android/iOS/Docker/Web | Electron 44（桌面）                                                | TypeScript + Go 内核 | 工作空间 .sy 块 JSON + SQLite 索引；MD 可导入导出【B】  | TS `Plugin` 类，可加顶栏/坞面板/页签/命令/编辑器插件，无沙箱；集市 751 插件 / 62 主题 / 57 挂件【A】 | 47,765 | AGPL-3.0                         | 2026-12-20（v3.9.0，2026-12-10）              | 活跃（公司维护：云南链滴）【B】 |
| vnotex/vnote                                   | Markdown/多格式笔记             | Win/mac/Linux                        | Qt 6.9+                                                            | C++                  | 笔记本文件夹内明文 .md/.txt/.adoc/.typst 等             | 无                                                                                                   | 13,112 | LGPL-3.0                         | 2026-12-21（v4.20.0，2026-12-20）             | 活跃【A】                       |
| marktext/marktext                              | 单文件 Markdown 编辑器          | Win/mac/Linux                        | Electron 45                                                        | TypeScript           | 明文 .md                                                | 无                                                                                                   | 65,135 | MIT                              | 2026-12-16（v0.24.0，2026-12-01）             | 2026 复活、活跃【A】            |
| Zettlr/Zettlr                                  | 学术 Markdown 写作台            | Win/mac/Linux                        | Electron 44 + Vue 3 + CodeMirror 6                                 | TypeScript           | 文件夹内明文 .md                                        | 无（仅主题/CSS）                                                                                     | 14,047 | GPL-3.0                          | 2026-12-15（v4.11.1，2026-12-11）             | 活跃【A】                       |
| Anxcye/anx-reader（安读）                      | AI 阅读器                       | Android/iOS/macOS/Windows            | Flutter                                                            | Dart                 | SQLite（sqflite）+ 书籍文件                             | 无                                                                                                   | 9,470  | MIT                              | 2026-12-20（v1.14.0，2026-03-19；dev 1.15.0） | 活跃【A】                       |
| EthanYoQ/Pagekin（书童）                       | AI 长篇写作（网文）             | Win/mac/Linux 预览                   | Electron 44 + React 19 + CodeMirror 6                              | TypeScript           | 作品文件夹 + SQLite（better-sqlite3）                   | 无                                                                                                   | 3,450  | GPL-3.0                          | 2026-12-20（v1.5.6，2026-12-12）              | 活跃，单人【A】                 |
| ExplosiveCoderflome/AI-Novel-Writing-Assistant | AI 小说创作工作台               | 桌面（Electron）+ Web + Server       | Electron + React + Vite                                            | TypeScript           | 服务端数据库（未核实）                                  | 无                                                                                                   | 3,785  | AGPL-3.0                         | 2026-12-21（v0.9.4，2026-12-13）              | 活跃【A】                       |
| yilujian/easy-writing（易创）                  | 纯本地 AI 网文写作              | 桌面                                 | **Tauri 2 + Vue 3 + TipTap/ProseMirror**                           | TypeScript/Vue       | 单个 SQLite 数据库；定时备份 txt+json                   | 无                                                                                                   | 1,052  | AGPL-3.0                         | 2026-12-08（v2.1.3）                          | 活跃【A】                       |
| chihumyum/Drifting                             | AI-native 长篇写作（MD 文件夹） | mac(Apple Silicon)/Win 预览          | **Tauri 2 + React 19 + TipTap**（0.1）→ 重写中：Rust + GPUI + Loro | TypeScript / Rust    | 项目 = Markdown 文件夹 + SQLite（drizzle）；新版 Loro   | 无（Agent/MCP 扩展）                                                                                 | 86     | AGPL-3.0+                        | 2026-12-17（0.1.0-alpha.16）                  | alpha，单人【A】                |
| heider-x/vela                                  | AI 小说 IDE                     | 桌面                                 | Electron 41 + React + CM6/Monaco                                   | TypeScript           | SQLite + 向量                                           | 无                                                                                                   | 593    | GPL-3.0                          | 2026-10-19（v0.1.0）                          | 低频【A】                       |
| xiaoshengxianjun/51mazi（我要码字）            | 桌面写作 + AI                   | 桌面                                 | Electron 39 + Vue 3 + TipTap                                       | TypeScript/Vue       | 未核实                                                  | 无                                                                                                   | 519    | MIT                              | 2026-09-12（v0.9.2）                          | 低频【A】                       |
| AoharuCat/Closure（可露希尔）                  | AI 长篇 IDE（同人向）           | 桌面                                 | Electron 45（monorepo）                                            | TypeScript           | Markdown/YAML 明文 + 本地 Git + SQLite(FTS5+sqlite-vec) | 技能（`.closure/skills/`）+ QuickJS-NG 沙箱跑酒馆脚本                                                | 171    | AGPL-3.0+（含 Apache-2.0 来源）  | 2026-12-20（0.5.2）                           | 活跃【A】                       |
| hansshaw/OpenNovel                             | AI 写作 + 阅读工作台            | mac/Win/Linux + Android 预览         | Electron 桌面 + Go 后端 + Android                                  | Go/TypeScript        | 本机（未核实）                                          | 无                                                                                                   | 3      | AGPL-3.0                         | 2026-12-14（v0.3.x）                          | 早期【A】                       |
| syrizelink/OpenFic                             | AI Native 写作                  | 桌面/Web/移动                        | Electron + Python 后端                                             | Python/TypeScript    | 未核实                                                  | 无                                                                                                   | 1,350  | Apache-2.0                       | 2026-12-19                                    | 活跃【A】                       |
| RhythmicWave/NovelForge                        | 卡片式 AI 长篇                  | Web                                  | Python 后端 + 前端                                                 | Python               | 未核实                                                  | 无                                                                                                   | 1,312  | AGPL-3.0                         | 2026-09-23                                    | 中【A】                         |
| looplj/reveric                                 | Agent Native 写作工作台         | 六端（Flutter）                      | Flutter                                                            | Dart                 | 未核实                                                  | 内部 plugins 目录，无用户 API                                                                        | 1,213  | **Source Available（非 OSI）**   | 2026-12-20                                    | 活跃【A】                       |
| yic77455/QuickWrite                            | 本地小说写作                    | 移动                                 | Flutter                                                            | Dart                 | 未核实                                                  | 无                                                                                                   | 28     | GPL-3.0                          | 2026-12-20                                    | 早期【A】                       |
| KingPennymore/WengzhouVela（文舟）             | 鸿蒙写作 + 阅读                 | HarmonyOS/Android/Win                | ArkTS                                                              | JavaScript           | 单个 TXT/MD 或工作区                                    | **兼容 Acode 插件**                                                                                  | 67     | MIT                              | 2026-12-12                                    | 活跃【A】                       |
| LittleOrange-i/Youzi-Write（柚子写作）         | 桌面 AI 写作                    | 桌面                                 | Electron 39 + Vue 3 + TipTap                                       | TypeScript/Vue       | 未核实                                                  | README 路线图称"插件系统"（未见实现）                                                                | 78     | **无 LICENSE**                   | 2026-08-19                                    | 低频【A】                       |
| zenstory-ai/oh-story-claudecode                | 网文写作 Agent 技能包           | Claude Code / Codex                  | —                                                                  | JavaScript           | Markdown                                                | （本身是 agent 插件）                                                                                | 9,611  | MIT                              | 2026-12-20                                    | 活跃【A】                       |
| lingfengQAQ/webnovel-writer                    | 基于 Claude Code 的网文系统     | Claude Code                          | —                                                                  | Python               | 文件（未核实）                                          | —                                                                                                    | 8,242  | GPL-3.0                          | 2026-12-19                                    | 活跃【A】                       |
| PenglongHuang/chinese-novelist-skill           | AI 写小说技能                   | agent harness                        | —                                                                  | JavaScript           | Markdown                                                | —                                                                                                    | 6,585  | MIT                              | 2026-12-19                                    | 活跃【A】                       |
| tw93/MiaoYan（妙言）                           | 原生 Markdown 笔记              | mac/iPhone/iPad                      | 原生 Swift                                                         | Swift                | 明文 .md                                                | 无                                                                                                   | 8,903  | MIT                              | 2026-12-21                                    | 活跃【A】                       |

> 闭源国产一句话：**妙笔 WonderPen**（杭州同鸣科技，GitHub 仅 README【A】）、**橙瓜码字**（章节树/人物卡/时光机/敏感词/导出交稿，基础免费高级付费【B】）、**小黑屋**（强制码字，闭源【B】）、**壹写作 / 墨者 / Effie** 均闭源；它们定义了"网文码字器"的功能基线，但全部存在会员制与数据在云端/私有格式的问题【B】。

### 2.2 B. 国际小说 / 长文写作

| 项目                                | 定位                       | 平台             | 壳/框架                           | 语言         | 存储格式                                 | 插件机制        | Stars | 协议          | 活跃度                                          | 状态                                           |
| ----------------------------------- | -------------------------- | ---------------- | --------------------------------- | ------------ | ---------------------------------------- | --------------- | ----- | ------------- | ----------------------------------------------- | ---------------------------------------------- |
| saga-soft/novelWriter（原 vkbo）    | 纯文本小说写作工作室       | Win/mac/Linux    | PyQt6                             | Python ≥3.11 | 项目文件夹内明文 .nwd（自有轻标记）【B】 | 无（主题/模板） | 3,292 | GPL-3.0       | 2026-12-01（v26.3，2026-11-30）                 | 活跃，单人（vkbo）【A】                        |
| olivierkes/manuskript               | 雪花写作法/大纲/角色       | Win/mac/Linux    | PyQt5                             | Python       | 单文件 .msk（zip+XML）【B】              | 无              | 2,511 | GPL-3.0       | 2026-12-01（0.17.0，2025-06-30）                | 缓慢，单人【A】【B】                           |
| andreafeccomandi/bibisco            | 小说写作（人物访谈）       | Win/mac/Linux    | Electron + Angular（2.0 起）【B】 | JavaScript   | 每项目 SQLite【B】                       | 无              | 781   | GPL-3.0（CE） | 2024-09-27（GitHub master 仅剩 LICENSE+README） | CE 仓库无代码；Supporters 版付费【A】【B】     |
| favdb/oStorybook                    | 小说组织（场景/线索/编年） | 桌面             | Java Swing                        | Java         | 自有项目文件【C】                        | 无              | 7     | GPL-3.0       | 2023-10-24                                      | 停滞（官网 ostorybook.eu 仍在，6.06 dev）【B】 |
| story-apps/starc（Story Architect） | 剧本+小说多体裁            | Win/mac/Linux    | C++17 + Qt 5/6                    | C++          | XML 项目【B】                            | 无              | 448   | GPL-3.0       | 2026-12-19                                      | 活跃【A】                                      |
| garybentley/quollwriter             | 小说写作                   | 桌面             | JavaFX                            | Java         | 自有【C】                                | 无              | 220   | Apache-2.0    | 2025-05-18（v3.0.4，2025-03-03）                | 低频【A】                                      |
| Trelby/trelby                       | 剧本（参考）               | 桌面             | wxPython                          | Python       | .trelby 文本【B】                        | 无              | 358   | GPL-2.0       | 2025-10-21（2.4.16.2，2025-10-03）              | 低频【A】                                      |
| wavemakercards/wavemaker-v2         | Wavemaker v2（ChromeOS）   | Web              | HTML/CSS/jQuery                   | JavaScript   | —                                        | 无              | 10    | 无 LICENSE    | 2025-10-22                                      | v2 源码放出；v3+ 闭源【A】【B】                |
| yWriter（Spacejock）                | 场景管理                   | Win（+移动付费） | 原生                              | —            | —                                        | —               | —     | **闭源免费**  | 仍在更新                                        | 非开源【B】                                    |

> 闭源一句话：Scrivener（桌面+iOS 买断，长篇写作工作室代名词）、Plottr（时间线规划）、Dabble（云端网文写作订阅）、Atticus（排版出版）、Ulysses（Mac 写作订阅）、iA Writer（极简 Markdown）、Novelcrafter（Web + AI）。Drifting 的 README 对比表把这几家的"免费/一次性/订阅 + 开源/闭源 + 内置 AI"列得很清楚【B】。

### 2.3 C. 阅读器 / 电子书管理

| 项目                        | 定位                                              | 平台                                                      | 壳/框架                              | 语言              | 存储格式                        | 插件机制                                                                                                               | Stars  | 协议                                  | 活跃度                               | 状态                                |
| --------------------------- | ------------------------------------------------- | --------------------------------------------------------- | ------------------------------------ | ----------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------- | ------------------------------------ | ----------------------------------- |
| kovidgoyal/calibre          | 电子书管理/转换                                   | Win/mac/Linux                                             | Qt                                   | Python            | SQLite metadata.db + 文件夹     | **Python 插件**（Plugin/FileTypePlugin/CatalogPlugin/InterfaceActionBase/StoreBase/ContentServerPlugin 6 类基类）【A】 | 26,808 | GPL-3.0                               | 2026-12-20（v9.21.0，2026-12-18）    | 活跃，单人主导【A】                 |
| koreader/koreader           | 电子墨水屏/Android/Linux 阅读器                   | Kindle/Kobo/PocketBook/reMarkable/Cervantes/Android/Linux | 自绘 UI（crengine）                  | Lua + C           | 书籍文件 + .sdr 边车目录【B】   | **Lua 插件**（内置 37 个 `*.koplugin`，用户可装）【A】                                                                 | 31,942 | AGPL-3.0                              | 2026-12-21（v2026.07.1，2026-08-01） | 活跃，社区【A】                     |
| koodo-reader/koodo-reader   | 多格式阅读器                                      | Win/mac/Linux/Android/iOS/Web                             | Electron 35 + React 19               | TypeScript        | better-sqlite3 + 书籍文件       | 无                                                                                                                     | 29,233 | AGPL-3.0                              | 2026-12-20（v2.4.9，2026-11-28）     | 活跃，单人（中文作者）【A】【B】    |
| readest/readest             | 现代阅读器（Foliate 重写）                        | mac/Win/Linux/Android/iOS/Web                             | **Tauri 2 + Next.js 16 + React**     | TypeScript + Rust | 文件书库 + SQLite（Turso）【B】 | 无用户插件（自有 KOReader/Calibre/CrossPoint 插件子项目）【A】                                                         | 27,543 | AGPL-3.0                              | 2026-12-20（0.12.26，2026-11-26）    | 活跃，单人（chrox）+ 付费云【A】    |
| Anxcye/anx-reader           | （见 A 表）                                       |                                                           |                                      |                   |                                 |                                                                                                                        | 9,470  | MIT                                   |                                      |                                     |     |
| johnfactotum/foliate        | Linux GTK 阅读器                                  | Linux                                                     | GTK4 + libadwaita + WebKitGTK（GJS） | JavaScript        | 无库（直接开文件）              | 无                                                                                                                     | 8,943  | GPL-3.0                               | 2026-04-08                           | 中【A】                             |
| johnfactotum/foliate-js     | 浏览器 EPUB 渲染库                                | Web                                                       | —                                    | JavaScript        | —                               | —                                                                                                                      | 1,182  | MIT                                   | 2026-05-01                           | 中【A】                             |
| edrlab/thorium-reader       | Readium 桌面阅读器                                | Win/mac/Linux                                             | Electron 44 + React 18               | TypeScript        | 书库文件夹【B】                 | 无                                                                                                                     | 2,997  | BSD-3-Clause                          | 2026-12-21（3.5.1，2026-09-02）      | 活跃（EDRLab，法国）【A】           |
| foobnix/LibreraReader       | Android 阅读器                                    | Android                                                   | 原生 Kotlin/Java                     | Kotlin/Java       | —                               | 无                                                                                                                     | 5,170  | GPL-3.0（LICENSE 文本）【A】          | 2026-12-20                           | 活跃【A】                           |
| buggins/coolreader          | Cool Reader                                       | 多平台                                                    | C++/Qt                               | C++               | —                               | 无                                                                                                                     | 513    | GPL-2.0                               | 2026-07-29                           | 低频【A】                           |
| geometer/FBReader           | 旧版 FBReader                                     | Linux                                                     | GTK                                  | C++               | —                               | —                                                                                                                      | 547    | 无                                    | 2020-10-01                           | **已归档**；现行 FBReader 闭源【C】 |
| sumatrapdfreader/sumatrapdf | Windows PDF/EPUB 轻量阅读器                       | Windows                                                   | 原生 Win32                           | C++               | —                               | 无                                                                                                                     | 18,297 | GPL-3.0                               | 2026-12-21                           | 活跃【A】                           |
| Librum-Reader/Librum        | 电子书管理阅读                                    | Win/mac/Linux                                             | C++/Qt6 QML                          | C++               | 自有【B】                       | 无                                                                                                                     | 5,324  | GPL-3.0                               | 2026-04-26（v0.12.2，2024-03-29）    | **停滞**【A】                       |
| calibrain/shelfmark         | 自托管"找书/请求"聚合（IRC/Usenet/种子/Soulseek） | Web                                                       | Flask                                | Python            | —                               | —                                                                                                                      | 4,337  | MIT                                   | 2026-12-18                           | 活跃；**不是阅读器**【A】           |
| janeczku/calibre-web        | Calibre Web 书库                                  | Web                                                       | Flask                                | Python            | Calibre metadata.db             | 无                                                                                                                     | 18,724 | GPL-3.0                               | 2026-12-13                           | 活跃【A】                           |
| Kareadita/Kavita            | 自托管阅读服务器（偏漫画）                        | Web                                                       | .NET                                 | C#                | SQLite【B】                     | 无                                                                                                                     | 12,352 | GPL-3.0                               | 2026-12-20                           | 活跃【A】                           |
| gotson/komga                | 漫画媒体服务器                                    | Web                                                       | Spring                               | Kotlin            | —                               | 无                                                                                                                     | 6,947  | MIT                                   | 2026-12-18                           | 活跃【A】                           |
| bookorbit/bookorbit         | 自托管阅读平台（2026 新）                         | Web + iOS/Android/Kobo/KOReader                           | TypeScript 全栈                      | TypeScript        | —                               | KOReader 插件                                                                                                          | 8,672  | AGPL-3.0                              | 2026-12-20                           | 活跃（2026-05 创建）【A】           |
| crosspoint-reader           | 开源电纸书固件                                    | 硬件                                                      | C++                                  | C++               | —                               | —                                                                                                                      | 9,355  | 非 OSI 许可                           | 2026-12-21                           | 活跃【A】                           |
| advplyr/audiobookshelf      | 自托管有声书                                      | Web                                                       | Node                                 | JavaScript        | —                               | 无                                                                                                                     | 15,392 | GPL-3.0                               | 2026-12-20                           | 活跃【A】（一句带过）               |
| Jane Reader                 | 阅读器                                            | mac/iOS/Win                                               | —                                    | —                 | —                               | —                                                                                                                      | —      | **闭源**（GitHub 仅 issue 仓库）【A】 | 2026-03-08                           | 商业【C】                           |

### 2.4 D. 通用笔记 / 知识库（插件机制参照）

| 项目                 | 定位           | 平台                                        | 壳/框架                                | 语言            | 存储格式               | 插件机制                                                                                                                         | Stars                    | 协议                                      | 活跃度                | 状态                                     |
| -------------------- | -------------- | ------------------------------------------- | -------------------------------------- | --------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------- | --------------------- | ---------------------------------------- |
| Obsidian（闭源参照） | 本地 MD 笔记   | Win/mac/Linux/iOS/Android                   | Electron（闭源）                       | TypeScript      | 明文 .md 文件夹        | **JS/TS 插件**：可加面板/命令/设置/样式/CM6 编辑器扩展；无沙箱；社区 11,939 插件 / 1,123 主题【A】；移动端可运行（无 Node）【B】 | obsidian-releases 24,351 | 闭源免费                                  | 2026-12-21            | 生态标杆【A】                            |
| logseq/logseq        | 大纲 Outliner  | Win/mac/Linux/iOS/Android（Capacitor）【A】 | Electron + React 19 + **CodeMirror 5** | ClojureScript   | 明文 .md/.org + SQLite | JS/ClojureScript 插件 + 市场（数量未核实）；API 与内部状态强耦合【B】                                                            | 45,959                   | AGPL-3.0                                  | 2026-12-21            | 活跃（4.0 DB 版另线）【A】               |
| laurent22/joplin     | 笔记 + 同步    | 桌面 Electron / 移动 React Native           | Electron                               | TypeScript      | SQLite（可导出 MD）    | JS 插件（面板/对话框/工具栏按钮），**不能扩展编辑器**；462 个【A】；移动端不支持【B】                                            | 57,732                   | AGPL-3.0（根 LICENSE，子目录可覆盖）【A】 | 2026-12-20            | 活跃【A】                                |
| toeverything/AFFiNE  | 知识库/白板    | 桌面 Electron / Web / 移动                  | Rust(OctoBase) + BlockSuite + React    | TypeScript/Rust | 本地 SQLite【B】       | 无第三方插件 API（BlockSuite 框架级扩展）【B】                                                                                   | 83,137                   | MIT + 企业版 EE 许可【A】                 | 2026-12-20            | 活跃（公司）【A】                        |
| AppFlowy-IO/AppFlowy | Notion 替代    | 桌面/移动/Web                               | Flutter + Rust                         | Dart/Rust       | SQLite【B】            | 无公开第三方插件 API【C】                                                                                                        | 80,716                   | AGPL-3.0                                  | 2026-12-11            | 活跃（公司）【A】                        |
| TriliumNext/Trilium  | 层级笔记       | Win/mac/Linux/服务器/Web                    | Electron + Node                        | TypeScript      | SQLite                 | JS "脚本"（前后端全权访问，无沙箱、无市场）【B】                                                                                 | 39,575                   | AGPL-3.0                                  | 2026-12-21（0.108.1） | 活跃（原 zadam/trilium 的社区延续）【A】 |
| anyproto/anytype-ts  | 本地优先对象库 | Win/mac/Linux                               | Electron                               | TypeScript      | CRDT 本地存储【B】     | 无                                                                                                                               | 9,228                    | Any Source Available（非 OSI）【A】       | 2026-12-17            | 活跃【A】                                |

---

## 3. 分类详述

### A. 中文写作 / 阅读

#### A1. 阅读 / Legado 3.0 及其 fork —— 生态仍活，原仓库已死

- **事实链【A】**：`gedoor/legado` 仓库当前只剩 `README.md`（707 字节"公告"）和一张公告图，releases 为 0，LICENSE 被 GitHub 识别为 none，commit 历史只剩 2026-05-27 一条"公告"提交；stars 仍为 47,435、fork 5,646。公告原文："本项目涉及侵权行为的违法，也为此承担了相应的法律责任……删除项目内容并规劝所有人请立刻停止一切侵权相关行为"，并链接阅文集团知识产权保护公告。
- **判刑报道【B】**：蓝点网、小众软件、Coodoor 等 2026-05-28 前后报道开发者因侵犯著作权罪被判 2 年、羁押折抵后"应该已出狱"；知乎 2026-03 已出现"作者因分享书源被判刑"提问。
- **接棒 fork【A】**：`HapeLee/legado-with-MD3`（7,834★，Material Design 3 重绘，View→Jetpack Compose 迁移中，3.26.34 / 2026-12-05）、`LegadoTeam/legado`（2,285★，3.26101819 / 2026-10-18，小众软件称其"接棒"）、`Luoyacheng/legado-E`"阅读 Sigma"（3,326★，最后 release 2026-03-07）、`mgz0227/legado-Harmony`（2,285★，ArkTS）。书源仓库自成生态：`XIU2/Yuedu` 12,922★、`aoaostar/legado` 8,747★。
- **技术栈与形态**：Kotlin 原生 Android；书架/进度 SQLite；正文渲染为自绘（非 WebView）；排版能力（字体、行距、背景、繁简转换、替换净化、TTS 朗读引擎、翻页动画）是中文阅读器的体验标杆【B】。
- **"插件机制"辨析**：书源是 **JSON 规则引擎**（URL 规则 + JS/正则/XPath/JSONPath），加上可自定义 HTTP 的 TTS 引擎，不是通用插件 API；生态规模巨大但完全围绕"内容获取"。
- **教训**：① 内容获取是刑事风险，不是合规风险；② 单人 + 法律风险 = 仓库随时消失，社区靠 GPL fork 续命；③ 中文用户对"阅读排版"的期待被它抬得很高（我们阅读侧的基线）。
- **可攻击的空白**：iOS/桌面没有同类（Legado 系只有 Android/鸿蒙）；写作与阅读一体没有。

#### A2. 思源笔记 SiYuan —— "中文 + 本地优先 + 插件"的唯一规模化样本

- **定位**：块编辑知识库，README 现在自称"开源、隐私优先、自托管的知识工作空间，让人与智能体协作"；不是小说写作工具，但中文小说作者常用（大纲/设定/人物卡片用数据库表 + 模板）【B】。
- **技术栈【A】**：Electron 44.11.5 + TypeScript 6（v3.9.0），Go 1.26 内核（`kernel/go.mod`）；`app/package.json` 依赖里没有 React/Vue，前端为自研（ProseMirror 系块编辑器【B】）。Docker/Web/移动端另有壳（移动端壳未在主仓库核实【C】）。
- **存储【B】**：工作空间文件夹内 `.sy` 块 JSON + SQLite 索引；Markdown 为导入导出格式而非原生。这是中文用户最大的抱怨来源（"数据不透明"）。
- **插件【A/B】**：`plugin-sample-vite-svelte` 模板显示插件继承 `siyuan` 包的 `Plugin` 类，可调用 `Protyle`、`openTab`、`getAllEditor`、`addTopBar/addDock/addCommand` 等，即**能改 UI、能挂编辑器、无沙箱、全权访问**；集市 `siyuan-note/bazaar` 的 `plugins.txt` 751 条、`themes.txt` 62 条、`widgets.txt` 57 条、`templates.txt` 11 条。插件在桌面与移动端均可运行（包按 modes 区分）【B】。
- **维护**：AGPL-3.0；云南链滴商业公司维护，日更；bus factor 相对好但核心仍集中在 88250/Vanessa 两人【B】。
- **短板**：AGPL 传染；块 JSON 锁定；性能（大库、移动端内存）；插件无沙箱带来的安全/质量问题；对"小说"没有一等公民概念（卷/章/字数目标要靠插件或数据库搭）【B】。
- **借鉴**：集市（bazaar）的"包清单 txt + 图标仓库 + 自动构建"模式非常轻，值得直接抄；`AGENTS.md` 出现在仓库根目录，说明其开发流程已 agent 化。

#### A3. VNote / Mark Text / Zettlr —— 通用 Markdown 写作，非小说工具

- **VNote【A】**：C++ / Qt 6.9+，LGPL-3.0，13,112★，v4.20.0（2026-12-20）日更；支持 Markdown/AsciiDoc/Typst/纯文本/思维导图，笔记本 = 文件夹，明文存储；无插件系统。作者是中国开发者 tamlok，中文用户基础好【B】。
- **Mark Text【A】**：65,135★，MIT，Electron 45 + TypeScript 6；**2026 年复活**——v0.22.0（2026-10-18）、v0.23.0（2026-10-21）、v0.24.0（2026-12-01），此前长期停在 0.17.1；根目录出现 `AGENTS.md`、pnpm workspace，说明由 agent 驱动的新维护者接手【B】。单文件实时预览编辑器，无工程/章节概念。少数派/MiaoYan 博客提醒"长文与中文输入法需实测"【B】。
- **Zettlr【A】**：14,047★，GPL-3.0，Electron 44 + Vue 3 + **CodeMirror 6**（`@codemirror/view ^6.44.2`），v4.11.1（2026-12-11）。学术向：Zotero/JabRef 引用、Pandoc 导出、项目（书稿/论文）、写作目标、番茄钟；无插件，仅主题/CSS。评测共识："不写论文工具栏偏繁杂"【B】。
- **结论**：三者验证了"明文文件夹 + CM6"在中文用户中的可用性，但都没有小说结构、统计、专注以外的能力，也没有插件——这正是我们要补的位。

#### A4. 中文开源"AI 长篇写作"潮（2025–2026）—— 卷垂直功能，无人做平台

| 项目                                                                                                                                                                     | 要点（README【B】+ 清单文件【A】）                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **书童 Pagekin**（3,450★，GPL-3.0，Electron 44 + React 19 + CM6 + better-sqlite3，v1.5.6）                                                                               | "作者主导、AI 打下手"；章节蓝图、按章取值的人物状态与关系、到期伏笔；接 OpenAI/Gemini/Anthropic/Ollama；导入 .txt/.md/.epub 接着写；Linux 预览；中文界面自愿遥测。单人，有官网 orz.md。**开源 AI 长篇写作里最成熟、口碑最稳的一个。**                                                                                                                                                                                     |
| **AI-Novel-Writing-Assistant**（3,785★，AGPL-3.0，React + Vite 客户端 + desktop + server，v0.9.4）                                                                       | "导演 V2"自动规划逐章写作；世界观/角色库/关系图/世界地图；写法引擎 + 反 AI 规则；拆书、漫画分镜、短剧工作台；五平台安装包；手写内容守卫/快照恢复。功能面最宽，也是最"AI 量产"取向的。                                                                                                                                                                                                                                     |
| **易创 easy-writing**（1,052★，AGPL-3.0-only，**Tauri 2 + Vue 3 + TipTap 3 + element-plus + markdown-it**，v2.1.3）                                                      | 由线上写作平台客户端改造；纯本地 SQLite 单库 + 定时备份 txt+json；码字统计（日历/连续天数/手写与 AI 分账）；敏感词检测、打字音效、专注/自爆挑战；参考资料五件套（大纲/角色关系图/设定/时间线/故事线）；四套主题背景；手机阅读预览同步滚动；排行榜爬虫（起点/番茄/七猫 80+ 源）；BYOK（DeepSeek/通义/智谱/Kimi/OpenAI/Ollama）。**网文作者痛点清单最完整，技术栈与我们同族。**                                             |
| **Drifting**（86★，AGPL-3.0+，0.1 = Tauri 2 + React 19 + TipTap + drizzle）                                                                                              | "写得像 Markdown 编辑器，骨架像经典写作工作室，整本书有一个 Agent"；项目 = Markdown 文件夹；故事线/时间线/情节格；EPUB/PDF/Word/MD 导出；本地 MCP。**2026-11-07 作者决定桌面端用 Rust + GPUI + Loro 重写，弃用 Tauri/TS/TipTap/Yjs，手机端短期不做**；`next/` 已有 54 个 crate、约 39 万行 Rust；目标：按键一帧内上屏、150 万字全书不卡、空闲 CPU≈0；计划把"GPUI + Loro 中文长文富文本编辑器"做成宽松许可证的独立 crate。 |
| **vela**（593★，GPL-3.0，Electron + React + CM6/Monaco）                                                                                                                 | "AI 小说 IDE"：世界观/角色状态追踪、三幕式/英雄之旅大纲、流式生成、RAG、SQLite+向量；README 含 API 渠道返利链接。10-19 后无更新。                                                                                                                                                                                                                                                                                         |
| **51mazi 我要码字**（519★，MIT，Electron + Vue 3 + TipTap）                                                                                                              | 随机取名、小说地图、关系图谱、人物档案、时间线、AI 写作/封面、网文下载；0.9.2。                                                                                                                                                                                                                                                                                                                                           |
| **Closure 可露希尔**（171★，AGPL-3.0+）                                                                                                                                  | OrisonSpace（Apache-2.0）的 fork；手稿 = Markdown/YAML 明文 + 本地 Git；"防吃书"世界账本、11 维细纲体检、本地去 AI 味、酒馆预设 QuickJS-NG 沙箱、`.closure/skills/` 技能扩展；同人/轻小说向。                                                                                                                                                                                                                             |
| **OpenNovel**（3★，AGPL-3.0，Go 后端 + Electron 桌面 + Android 预览）                                                                                                    | 审核式 AI 分批生成、章节版本、阅读器、配图/朗读/短片；早期。                                                                                                                                                                                                                                                                                                                                                              |
| **OpenFic**（1,350★，Apache-2.0，Python 后端 + Electron 桌面）/ **NovelForge**（1,312★，AGPL，Python）/ **reveric**（1,213★，**Source Available 非 OSI**，Flutter 六端） | 三者都是 2026 年新项目；reveric 的许可证禁止闭源二开和 SaaS，值得注意"开源洗白"现象。                                                                                                                                                                                                                                                                                                                                     |
| **文舟 WengzhouVela**（67★，MIT，ArkTS）                                                                                                                                 | 鸿蒙 NEXT 写作/阅读，**兼容 Acode 插件**——是本次唯一找到"中国写作工具 + 第三方插件"的例子，但生态是代码编辑器插件。                                                                                                                                                                                                                                                                                                       |

**Drifting 的性能基线（最硬的选型证据）【A，来自 `docs/rust-rewrite/benchmarks.md`】**——0.1 客户端（Tauri 2 + React + TipTap，重型种子 100 章 / 150 万字，release 构建 2026-10-30）：

| 指标                                         | 0.1（WebView）实测         | GPUI 重写目标  |
| -------------------------------------------- | -------------------------- | -------------- |
| 按键到第二帧 p95                             | 29–32 ms                   | ≤16 ms         |
| 打字时 CPU（界面进程/原生进程）              | 31% / 14%                  | ≤15%（整进程） |
| 不操作时 CPU（界面进程）                     | 4–6%                       | ≈0             |
| 打开 2 万字章节                              | ≈120 ms                    | ≤80 ms         |
| 打开全书                                     | 133–167 ms                 | ≤200→100 ms    |
| 峰值内存（12 标签 + 全书 + 3 个 Super View） | 原生 350 MB + 界面 1.54 GB | ≤800→400 MB    |

同一文档还列出 GPUI 的 IME 已知问题（macOS 微信/搜狗/百度/系统拼音会骗过"是否交给输入法"的判断；zed#59882"中文输入法时灵时不灵"2026-11-06 以不修关闭），并自建 `gpui-ime` crate 处理组字文本、UTF-16 换算、失焦清组字【A】。

**对这一潮的判断**：① 它们的差异化全在"AI 不吃书"，编辑器与工程管理反而是弱项；② 存储多为 SQLite 单库（易创、Pagekin、vela），与"数据在手里"的口号有张力；③ 全部无插件 API，垂直功能硬编码；④ 单人 + agent 驱动开发，格式频繁推翻（Drifting 书目格式 v3→v4→v5，旧书"原样拒开"）——**格式稳定是写作者最在乎的东西，这是它们的集体软肋**。

#### A5. Agent 技能包 —— 作者正在用编码 agent 写小说

- `zenstory-ai/oh-story-claudecode`（9,611★，MIT）：扫榜、拆文、大纲细纲、长短篇连载、伏笔追踪、去 AI 味、封面；`lingfengQAQ/webnovel-writer`（8,242★，GPL-3.0）：基于 Claude Code，"支持 200 万字量级连载"；`PenglongHuang/chinese-novelist-skill`（6,585★，MIT）；`Tomsawyerhu/Chinese-WebNovel-Skill`（1,190★）；`lujih/webnovel-writer-opencode`（OpenCode 版）【A】。
- **含义**：中文网文创作的工作流正在向"Markdown 文件 + agent harness + skills"迁移，stars 比大多数 GUI 写作软件高。我们的插件体系应把"把稿件暴露给外部 agent（MCP/CLI/skills 目录）"当作一等能力，而不是竞争对手。

#### A6. 中文开源阅读器

- **Anx Reader 安读**【A】：Flutter + Riverpod + sqflite + 自 fork 的 `flutter_inappwebview`（EPUB 用 JS 渲染）/`flutter_tts`，MIT，9,470★，Android/iOS/macOS/Windows；EPUB/MOBI/AZW3/FB2/TXT/PDF；WebDAV 同步；AI 词典/翻译/思维导图；笔记导出 TXT/MD/CSV。最后 release v1.14.0（2026-03-19）但 develop 分支 12-20 仍在推（1.15.0+6368）。短板：UI 颜值与移动端体验被评测吐槽【B】。
- 轻小说向：`metaMMY07/LiteTale`（141★，Flutter，GPL）、`akira399/sakura-read`（118★，Flutter，兼容阅读3.0书源）、`P5UEDGK/Wenku8_Flutter`（561★）【A】。
- **Readest**（见 C 表）有中文界面并致谢"中文 Web 字体计划"，作者 chrox（Huang Xin）常驻德国，项目面向国际，不是"中国团队"【A】。

### B. 国际小说 / 长文写作

- **novelWriter**【A】：仓库已从 `vkbo/novelWriter` 迁到 `saga-soft/novelWriter`，3,292★，GPL-3.0，PyQt6（`pyqt6>=6.4`），Python ≥3.11，v26.3（2026-11-30）。定位"为写小说设计的纯文本编辑器"：文件夹层级（卷/章/场景）、`@char:`/`@pov:` 标签自动聚合成角色/地点/情节/时间线参考、索引卡、字数统计、专注/打字机模式、通过 Pandoc/HTML/PDF 导出；**无插件**，存储为自有轻标记明文文件【B】。单人（Veronica Berglyd Olsen）但发布纪律极强（月度版本）。
- **Manuskript**【A/B】：2,511★，GPL-3.0，PyQt5，0.17.0（2025-06-30，距上版 18 个月），develop 分支 2026-12-01 仍有合并；评测一致评价"活着但慢，一个开发者，无云同步/移动/协作"，README 自带"Warning: Create Frequent Backups!"，有用户报告旧项目打不开【B】。雪花写作法/索引卡/场景/人物/世界设定是它的标签。
- **bibisco**【A/B】：GitHub `andreafeccomandi/bibisco` master 仅 4 个文件（LICENSE/README/贡献协议），781★，最后 push 2024-09-27；依赖分支显示 `bibisco/app` 用 electron/electron-packager，EndeavourOS 论坛确认"Electron + Angular"；2.0（2017 FOSDEM）即"fully HTML5 and JavaScript, Electron"。社区版免费、Supporters 版付费（官网条款）。**注意：题目里的"C++/Qt"是 1.x 时代的技术栈，现行为 Electron。**
- **oStorybook**【A/B】：`favdb/oStorybook` 7★、最后 push 2023-10；官网 ostorybook.eu 仍在、6.06 标记 dev；Java/Swing；功能齐全（线索/人物/地点/物品/编年）但无同步、无 AI、无插件。
- **Story Architect STARC**【A】：`story-apps/starc` 448★，GPL-3.0，C++17 + Qt 5/6，2026-12-19 仍在更新；Kit Scenarist 作者出品，剧本/小说/舞台剧/广播剧/漫画多体裁，卡片时间线、人物/地点/研究；无插件。
- **Quoll Writer**【A】：220★，Apache-2.0，JavaFX，v3.0.4（2025-03），低频。**Trelby**【A】：358★，GPL-2.0，wxPython，2.4.16.2（2025-10），低频。**Wavemaker**【A/B】：仅 v2 源码放出（`wavemakercards/wavemaker-v2`，10★，无 LICENSE，HTML/jQuery），v3+ 闭源。**yWriter**：专有免费软件，源码不公开【B】。
- **共同教训**：① Python/Qt 老牌工具的最大问题是发布节奏与打包（Manuskript 18 个月一版），而不是功能；② 单文件工程格式（.msk）让作者对数据安全焦虑；③ 没有一个进化出插件生态——"写作工作室"类软件的扩展性需求长期被忽视。

### C. 阅读器 / 电子书管理

- **Calibre**【A】：26,808★，GPL-3.0，Python + Qt，v9.21.0（2026-12-18）周更；插件 API 定义在 `src/calibre/customize/__init__.py`，基类包括 `Plugin`、`FileTypePlugin`、`CatalogPlugin`、`InterfaceActionBase`、`StoreBase`、`ContentServerPlugin`——按"文件类型 / 目录生成 / 界面动作 / 书店 / 内容服务器"分扩展点，是能力分类的范本；插件数量未核实（官方索引在 MobileRead）【C】。
- **KOReader**【A】：31,942★，AGPL-3.0，Lua + C（crengine），v2026.07.1；"extensible via plugins"，`plugins/` 下 37 个 `*.koplugin`（calibre、opds、kosync、coverbrowser、statistics、wallabag、texteditor…），用户可放第三方插件；运行在 Kindle/Kobo/PocketBook/reMarkable/Cervantes/Android/Linux。它是"插件能改 UI、能在低端设备跑"的极致案例，但 Lua + 自绘 UI 决定了不可复用。
- **Koodo Reader**【A/B】：29,233★，AGPL-3.0，Electron 35 + React 19 + better-sqlite3，v2.4.9（2026-11-28），六端 + Web；15+ 格式（含 Markdown/TXT/CBZ）；同步到 OneDrive/Google Drive/Dropbox/iCloud/WebDAV/SMB 及自家 Koodo Sync；评测抱怨：桌面内存大、功能选项多、移动端免费版限 20 本、AI 需专业版、iOS 同步"显示成功但无反应"【B】。
- **Foliate / foliate-js**【A】：GTK4 + libadwaita + WebKitGTK 上的 GJS JavaScript（`meson.build`），GPL-3.0，8,943★，2026-04 后无 push；foliate-js（MIT，1,182★）是 Readest 的渲染内核，支持自定义格式/高亮/注解。
- **Thorium Reader**【A】：EDRLab，BSD-3-Clause，Electron 44 + React 18，3.5.1（2026-09-02），Readium 桌面版，无障碍与 EPUB 3 规范支持最好；无插件。
- **Readest**【A】：27,543★，AGPL-3.0，v0.12.26（2026-11-26）。`Cargo.toml` 显示 Tauri 2 workspace（`apps/readest-app/src-tauri`），**自带 Tauri fork（`packages/tauri`）和 `Cargo.cef.lock`（CEF 实验痕迹）**；前端 Next.js 16 + React + Tailwind，依赖里同时出现 Supabase、Stripe、Turso、`@tauri-apps/plugin-*`（biometric/deep-link/haptics/http/updater/websocket）；子项目 `readest-calibre-plugin`、`readest.koplugin`、`readest-crosspoint-plugin`、`readest-lite`。六端：macOS/Win/Linux/Android/iOS（App Store + TestFlight）/Web PWA；同步可用 WebDAV/S3/Google Drive/OneDrive/iCloud，也有自家云（免费 500 MB，Plus/Pro 付费解锁翻译/存储）【B】；第三方 fork `Legere` 专门"解除客户端所有功能限制"【B】。贡献分布：chrox 3,776 次提交，第二名 84 次——**bus factor = 1**。README 致谢"Web Chinese Fonts Plan"。
- **Librum**【A】：5,324★，GPL-3.0，C++/Qt6 QML，最后 release 2024-03-29、最后 push 2026-04 → 停滞。
- **Librera / Cool Reader / FBReader / SumatraPDF**【A】：Librera（Android Kotlin/Java，5,170★，GPL 文本，日更）；Cool Reader（`buggins/coolreader`，513★，GPL-2.0，2026-07）；FBReader 旧仓库 `geometer/FBReader` 2020 归档、`FBReaderJ` 2020 停更，现行版本闭源【C】；SumatraPDF（Win32 C++，18,297★，GPL-3.0，日更）。
- **Shelfmark**【A】：4,337★，MIT，Python/Flask；是 *arr 式"搜书/请求/下载"聚合（IRC、Usenet、Torrent、Soulseek、Webshare），**不是阅读器**，与本调研无关，列此仅以免误判。
- **自托管**：Calibre-Web（18,724★，Flask，GPL）、Kavita（12,352★，C#/.NET，GPL，偏漫画）、Komga（6,947★，Kotlin，MIT，漫画）、**BookOrbit**（8,672★，2026-05 新建，AGPL，TypeScript 全栈，带 iOS/Android/Kobo/KOReader 客户端与 KOReader 插件）、Audiobookshelf（15,392★，GPL，一句带过）。**CrossPoint**（9,355★）是开源电纸机固件，Readest 为其出了插件。
- **Jane Reader**：闭源（GitHub 只有 issue tracker）【A】。

### D. 通用笔记参照（控制篇幅）

- **Obsidian**【A】：`community-plugins.json` 11,939 条、`community-css-themes.json` 1,123 条（2026-12-21 实测）。插件 = JS/TS + manifest，`registerEditorExtension` 可挂 CodeMirror 6 Extension，`registerView` 加面板，`registerCommand` 加命令，`registerMarkdownPostProcessor` 改渲染；无沙箱、全权；移动端可运行但无 Node API【B】。闭源免费 + 同步/发布付费。**这是"基础功能 + 插件做垂直"成立的最强证据**（长篇小说靠 Longform 等插件）。
- **Logseq**【A】：45,959★，AGPL-3.0，ClojureScript + Electron + React 19，`package.json` 仍锁 `codemirror 5.65.18`；移动端 Capacitor（`capacitor.config.ts`）。插件 API 暴露内部状态、与编辑器实现耦合，CM5→CM6 迁移多年未完成，是"编辑器选型 + 插件 API 稳定性"的反面教材【B】。
- **Joplin**【A】：57,732★，根 LICENSE 为 AGPL-3.0-or-later（子目录可覆盖）；Electron 桌面 + React Native 移动；`joplin/plugins` 的 `manifests.json` 462 个插件；插件能加面板/对话框/工具栏，不能扩展编辑器，移动端不支持【B】。
- **AFFiNE**【A】：83,137★；MIT（前端）+ 企业版 EE 许可（`packages/backend/server/LICENSE`）；Rust(OctoBase) + BlockSuite + React + Electron；无第三方插件 API。
- **AppFlowy**【A】：80,716★，AGPL-3.0，Flutter + Rust；无公开第三方插件 API【C】。
- **TriliumNext/Trilium**【A】：39,575★（`zadam/trilium` 已重定向到此处），AGPL-3.0，0.108.1，Electron + Node；"脚本"是 JS 全权访问、无沙箱无市场。
- **Anytype**【A】：9,228★，"Any Source Available License"，非 OSI 开源。

---

## 4. 横向分析

### 4.1 技术栈分布（按本文总表中"桌面/移动客户端"类项目统计，不含 Web 服务器与 agent 技能包）

| 技术栈                                 | 数量 | 项目                                                                                                                                                                |
| -------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Electron + Web 前端                    | 19   | 思源、Mark Text、Zettlr、Koodo、Thorium、bibisco、Pagekin、AI-NWA、vela、51mazi、Youzi-Write、Closure、OpenNovel、OpenFic、Logseq、Joplin、AFFiNE、Trilium、Anytype |
| Tauri 2                                | 3    | Readest、易创、Drifting（0.1；正在迁出）                                                                                                                            |
| Qt（C++）                              | 3    | VNote、STARC、Librum                                                                                                                                                |
| Qt（Python）                           | 3    | novelWriter、Manuskript、Calibre                                                                                                                                    |
| Flutter                                | 4    | Anx、reveric、QuickWrite、AppFlowy                                                                                                                                  |
| 原生移动                               | 5    | Legado 系（Kotlin）、Librera（Kotlin/Java）、文舟（ArkTS）、妙言（Swift）、SumatraPDF（Win32）                                                                      |
| Lua 自绘 / GTK-GJS / JavaFX / wxPython | 4    | KOReader、Foliate、Quoll Writer、Trelby                                                                                                                             |

- **移动端方案**：Electron 系无一例外另起炉灶（Joplin 用 React Native、Logseq 用 Capacitor、思源另壳）；Tauri 2 直接复用前端到 iOS/Android（Readest 已上 App Store）；Flutter 一套代码四端（Anx）；Qt 系基本没有移动端。
- **跨端 + 插件机制同时成立的只有三个**：Obsidian（Electron + 自有移动壳，插件可跑）、思源（Electron + 移动壳，集市包区分桌面/移动）、KOReader（Lua，插件全平台）。**没有一个 Tauri 项目做出用户插件系统**——这是空白，也是我们要自建的量。
- **Tauri 2 的隐性成本（Readest 实证）**：仓库里维护自己的 Tauri fork 并 `[patch.crates-io]`，还带着 CEF 实验痕迹；说明做到六端 + 系统能力（生物识别、deep-link、updater、haptics）会碰到上游边界。

### 4.2 小说专属能力矩阵（✓ 有 / △ 部分 / ✗ 无 / ? 未核实；来源：README 与清单文件【A/B】）

| 项目                  | 卷/章管理      | 大纲             | 人物       | 时间线 | 专注       | 统计        | 导出                     | 中文排版                  | TXT     | Markdown        | 插件               |
| --------------------- | -------------- | ---------------- | ---------- | ------ | ---------- | ----------- | ------------------------ | ------------------------- | ------- | --------------- | ------------------ |
| novelWriter           | ✓              | ✓                | ✓          | ✓      | ✓          | ✓           | HTML/PDF/Pandoc          | △                         | △ 导入  | △ 非 MD         | ✗                  |
| Manuskript            | ✓ 卷/章/场景   | ✓ 索引卡/雪花    | ✓          | △      | ✓          | ✓           | HTML/MD/PDF              | △                         | △       | ✓               | ✗                  |
| bibisco               | ✓ 章/场景      | ✓ premise/fabula | ✓✓         | △      | ✓          | ✓           | PDF/DOCX/TXT             | ?                         | ✓       | ✗               | ✗                  |
| STARC                 | ✓              | ✓                | ✓          | ✓      | ✓          | ✓           | 多格式                   | ?                         | ✓       | △               | ✗                  |
| oStorybook            | ✓              | ✓                | ✓          | ✓ 编年 | ?          | ✓           | 多格式                   | ?                         | ✓       | △               | ✗                  |
| 书童 Pagekin          | ✓              | ✓ 章节蓝图       | ✓ 按章状态 | ✓      | ?          | ?           | ?                        | ✓ 网文                    | ✓       | ✓               | ✗                  |
| 易创                  | ✓              | ✓                | ✓ 关系图   | ✓      | ✓ 自爆挑战 | ✓ 日历/连续 | TXT/JSON                 | ✓ 敏感词/主题             | ✓       | △               | ✗                  |
| Drifting              | ✓ 幕/章/故事线 | ✓ 情节格         | ✓ 要素     | ✓      | ✓          | ✓ 目标/连续 | EPUB/PDF/Word/MD         | △                         | ✓ 导入  | ✓               | ✗                  |
| 思源                  | ✓ 文档树       | ✓ 大纲面板       | △ 数据库   | △ 插件 | ✓          | ✓ 字数      | MD/PDF/EPUB/DOCX/HTML    | ✓                         | △       | ✓ 导入导出      | ✓✓ 751             |
| Obsidian（参照）      | △ 插件         | △ 插件           | △ 插件     | △ 插件 | ✓          | ✓ 插件      | PDF/HTML + 插件          | △                         | ✓       | ✓               | ✓✓ 11.9k           |
| Zettlr                | ✓ 项目         | ✗                | ✗          | ✗      | ✓ 番茄钟   | ✓ 目标      | Pandoc                   | △                         | △       | ✓               | ✗                  |
| Mark Text / VNote     | ✗ / 文件夹     | ✗                | ✗          | ✗      | △          | △           | HTML/PDF（VNote 多格式） | △                         | VNote ✓ | ✓               | ✗                  |
| Legado fork           | 书架           | —                | —          | —      | —          | 阅读        | —                        | ✓✓                        | ✓       | ✗               | 书源规则（非插件） |
| Anx / Koodo / Readest | 书架           | —                | —          | —      | ✓          | ✓           | 笔记导出                 | ✓（Readest 中文字体方案） | ✓       | Koodo/Readest ✓ | ✗                  |
| KOReader / Calibre    | 书架/库        | —                | —          | —      | ✓          | ✓           | 转换                     | △                         | ✓       | Calibre ✓       | ✓ Lua / Python     |

**观察**：国际工具"人物/大纲/时间线"齐全但中文排版与 TXT 弱；中文 AI 写作工具"网文排版/敏感词/码字统计"齐全但存储多为 SQLite；阅读器"排版/格式"齐全但与写作割裂；**只有思源和 Obsidian 的"人物/时间线"是插件做的**——这正是我们想要的分层。

### 4.3 插件机制对比

| 项目                            | 语言             | 能改 UI                 | 能扩展编辑器                     | 能力边界                                  | 市场/分发               | 沙箱/权限            | 生态规模                 | 移动端            |
| ------------------------------- | ---------------- | ----------------------- | -------------------------------- | ----------------------------------------- | ----------------------- | -------------------- | ------------------------ | ----------------- |
| Obsidian                        | JS/TS            | ✓ 视图/面板/状态栏      | ✓ CM6 Extension、Markdown 后处理 | 文件系统（桌面 Node 全权）                | 官方社区清单 JSON       | 无沙箱，安装时提示   | 11,939 插件 / 1,123 主题 | 可运行（无 Node） |
| 思源                            | JS/TS            | ✓ 顶栏/坞/页签/页内插件 | ✓ `Protyle` 级访问               | 内核 HTTP API 全权（data 目录必须走 API） | 集市 bazaar（txt 清单） | 无沙箱               | 751 / 62 / 57            | 可运行            |
| Logseq                          | JS/ClojureScript | ✓ 路由/HUD/面板         | △ 与内部状态耦合                 | 全权                                      | marketplace             | 无                   | ?                        | 部分              |
| Joplin                          | JS               | ✓ 面板/对话框/按钮      | ✗                                | 受限 API + 文件系统                       | 官方 manifest 清单      | 独立进程/iframe 隔离 | 462                      | ✗                 |
| Trilium                         | JS 脚本          | ✓ 前端注入              | △                                | 全权                                      | 无                      | 无                   | 脚本库                   | ✗                 |
| KOReader                        | Lua              | ✓ 自绘 UI 全权          | △（阅读设置）                    | 全权（设备级）                            | 用户自放目录 + 社区列表 | 无                   | 内置 37 + 第三方         | 全平台            |
| Calibre                         | Python           | ✓ 界面动作              | —                                | 文件类型/元数据/目录/书店/服务器 6 类     | 官方索引 + 一键安装     | 无                   | 大量（未核实）           | —                 |
| AFFiNE / AppFlowy / Anytype     | —                | ✗                       | ✗                                | 无公开 API                                | —                       | —                    | 0                        | —                 |
| 全部小说专用写作工具            | —                | ✗                       | ✗                                | 无                                        | —                       | —                    | 0                        | —                 |
| Readest / Koodo / Anx / Thorium | —                | ✗                       | ✗                                | 无（Readest 仅自家集成插件）              | —                       | —                    | 0                        | —                 |

**结论**：① "能扩展编辑器"是稀缺能力，只有 Obsidian 和思源做到；② 无沙箱是常态，Obsidian 用"安装提示 + 社区审核"兜底，我们可以做得更好（默认无网络/无文件系统写入，按能力授权）；③ 市场分发大多就是一个 JSON/txt 清单，成本极低；④ 移动端插件支持普遍是短板。

### 4.4 开源协议分布与风险

| 协议                      | 项目数（本文总表） | 代表                                                                                                                                                                                      | 对我们的含义                                                                  |
| ------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| GPL-3.0 / GPL-2.0         | 20                 | novelWriter、Manuskript、bibisco、Legado 系（4 个）、Pagekin、vela、STARC、oStorybook、Trelby、Calibre、Calibre-Web、Kavita、Librera、Audiobookshelf、QuickWrite、webnovel-writer         | 代码不可直接复用进 MIT/Apache 项目；可参考设计                                |
| AGPL-3.0                  | 15                 | 思源、Logseq、Joplin、Trilium、AppFlowy、KOReader、Readest、Koodo、易创、Drifting、AI-NWA、Closure、OpenNovel、NovelForge、BookOrbit                                                      | 同上，且网络服务条款更严；**若我们选 AGPL，第三方插件作者与商业托管会被劝退** |
| MIT / Apache / BSD / LGPL | 14                 | Mark Text、Anx、foliate-js、51mazi、文舟、妙言、OpenFic(Apache)、Quoll Writer(Apache)、Komga(MIT)、Shelfmark(MIT)、Thorium(BSD)、VNote(LGPL)、oh-story-claudecode、chinese-novelist-skill | 可复用（foliate-js 渲染库是 MIT，Readest 本体仍是 AGPL，不可混淆）            |
| 非 OSI / 无许可           | 5                  | reveric（Source Available）、Anytype、CrossPoint（非 OSI）、Youzi-Write（无 LICENSE）、wavemaker-v2（无）；另有 Minglink/Writer 用 PolyForm Noncommercial                                 | "开源"宣传需甄别                                                              |

- **AGPL 对插件/商业化的影响**：思源（AGPL）的插件通常也被要求 AGPL 兼容；Readest 用 AGPL + 付费云 + 第三方 fork 去限制，说明 AGPL 并不能阻止"去付费"fork，只是增加法律威慑。对我们：若希望插件生态最大化，核心用 **MIT/Apache-2.0**、插件 API 用宽松许可更友好；若担心被闭源套壳，可用 AGPL + 商业双许可，但要接受生态成本。这是需要团队拍板的决策，本报告只列权衡。
- **GPL 传染的实操风险**：不能把 Legado 系书源引擎、Koodo 阅读器代码复制进非 GPL 项目；Librera/Calibre 同理。

### 4.5 "开源 + 本地优先 + 中文长篇 + 强插件"有没有直接竞品？

**没有。** 逐项对照最接近的候选：

| 候选         | 开源   | 本地优先（明文） | 中文长篇             | 强插件         | 缺的那一角                          |
| ------------ | ------ | ---------------- | -------------------- | -------------- | ----------------------------------- |
| 思源         | ✓ AGPL | △ 块 JSON        | △ 通用 PKM           | ✓✓             | 数据不透明、非小说、AGPL            |
| Obsidian     | ✗ 闭源 | ✓ MD             | △ 英文为主           | ✓✓             | 不开源、商用付费                    |
| 易创         | ✓ AGPL | ✗ SQLite 单库    | ✓✓ 网文              | ✗              | 无插件、数据单库、AI 优先           |
| Drifting     | ✓ AGPL | ✓ MD 文件夹      | △ 简中界面，国际定位 | ✗（Agent/MCP） | 单人、正迁 GPUI、无插件、移动端暂停 |
| 书童 Pagekin | ✓ GPL  | △ 文件夹+SQLite  | ✓✓                   | ✗              | 无插件、AI 优先                     |
| Legado fork  | ✓ GPL  | ✓ 文件           | ✓✓ 阅读              | △ 书源规则     | 无写作、Android 单端、法律阴影      |
| Readest      | ✓ AGPL | ✓ 文件           | △ 有中文界面         | ✗              | 无写作、无插件、单人                |
| 文舟         | ✓ MIT  | ✓ TXT/MD         | ✓                    | △ Acode 插件   | 鸿蒙小众、单人                      |

**最接近的是 Drifting（产品定义）和思源（插件机制）**，但两者都没有同时满足四项。竞争压力主要来自"AI 小说 IDE"潮在功能叙事上的挤压，而不是同定位产品。

### 4.6 中文 IME：Tauri / WebView2 / WKWebView / GPUI 的已知问题（全部为 2026-12-21 仍 open 的 issue）【A】

| 位置                                | 问题                                                                     | 状态                  | 对我们的意义                                            |
| ----------------------------------- | ------------------------------------------------------------------------ | --------------------- | ------------------------------------------------------- |
| tauri-apps/tauri#15436              | Windows WebView2 首次聚焦含文本的输入框时 IME/TSF 冻结，CJK 输入法被吞键 | open，2026-05-24      | "打开章节即输入"是写作软件最高频路径                    |
| tauri-apps/tauri#16391 / wry#1908   | Windows 同进程多窗口切换后候选窗跑到屏幕左上角                           | open，2026-10-24      | 多窗口（主窗口 + 浮动预览）会触发                       |
| MicrosoftEdge/WebView2Feedback#5625 | contentEditable 丢第一个 CJK 字符、中文全角标点要按两次                  | open，2026-06-19      | 直接命中 CodeMirror/ProseMirror 的 contentEditable 方案 |
| MicrosoftEdge/WebView2Feedback#5799 | 两个 WebView2 窗口切换后组字 UI 脱离到左上角                             | open，2026-11-08      | 同上                                                    |
| tauri-apps/tauri#15924              | macOS 第三方输入法在 WebView 内丢第一个键                                | open，2026-08-27      | 搜狗/微信输入法用户                                     |
| tauri-apps/wry#1848                 | macOS WKWebView 间歇性停止出帧（DOM 仍在更新）                           | open，2026-09-16      | 长时间写作会话的卡死感                                  |
| tauri-apps/tauri#11412              | Linux IME 候选窗不在输入位置                                             | open，2024-10-19      | Linux 优先级低但记录在案                                |
| zed#59882（据 Drifting 调研）       | GPUI macOS 中文输入法"时灵时不灵"                                        | 2026-11-06 以不修关闭 | Rune/GPUI 路线的同样风险                                |

**Electron 侧**：思源、Zettlr、Mark Text 有大量中文用户日常使用，未见系统性 IME 缺陷的公开 issue 潮【C，未逐一检索】；Electron 的代价是体积/内存与 Drifting 测出的性能天花板。

---

## 5. 对我们产品的启示与差异化建议

**定位回顾**：开源免费、local-first、桌面优先后四端、Markdown + TXT、中文百万字长篇、IME 至关重要、基础写作阅读 + 丰富插件 API（人物/设定/时间线交给插件）、AI 驱动开发。

### 5.1 该抄什么

1. **分层架构（Obsidian / 思源）**：核心只做"文件夹工程 + 编辑器 + 阅读 + 同步无关的本地数据"；人物/大纲/时间线/伏笔全部是第一方插件（用我们自己的 API 写，既是示范也是回归测试）。Obsidian 11.9k 插件证明这条路能养出生态；思源 751 插件证明中文用户愿意装。
2. **网文基础功能清单（易创）**：敏感词检测（本地词库可自定义）、码字统计（今日字数/日历/连续天数/目标，手写与 AI 分账）、专注/锁字数/全屏、手机阅读预览与正文同步滚动、四套主题与自定义背景、TXT/JSON 导入导出、定时备份。这些应进核心或"第一方插件包"，否则对网文作者会显得空。
3. **阅读排版基线（Legado 系）**：字体/字号/行距/段距/边距/背景色/简繁转换/替换净化/朗读 TTS。中文读者拿 Legado 当标尺。
4. **性能预算（Drifting）**：把"按键到帧 ≤16ms、打开 2 万字章节 ≤80ms、空闲 CPU ≈0、150 万字全书可滚"写成发布门禁，并用他们的 0.1 数据（29–32ms / 1.54GB / 4–6%）当反例。
5. **Tauri 2 六端交付路径（Readest）**：同一前端上 App Store / Google Play / Web；但要预留"维护 Tauri fork"的工程成本。
6. **插件能力分类（Calibre 的 6 类基类）**：我们至少要定义：编辑器扩展（CM6 Extension）、面板/视图、命令、主题/CSS、导入导出、AI provider、阅读渲染扩展、Agent/MCP 暴露。
7. **轻量市场（思源 bazaar）**：一个清单文件 + 图标 + 自动构建，先跑起来再谈门户。
8. **把稿件暴露给 agent（A5）**：提供 MCP/CLI/skills 目录，让 Claude Code/Codex 类 agent 能读写章节——这是 2026 年中文网文工作流的现实。

### 5.2 该避什么

1. **任何形式的内容获取**（书源、爬虫、排行抓取）：Legado 作者获刑是最硬的教训；官方市场明文禁止此类插件，核心不提供抓取 API。
2. **私有/单文件/块 JSON 工程**：Manuskript 的备份警告、思源的"数据不透明"、Drifting 的格式 v3→v5 推翻旧书拒开，都在证明作者只相信"我能在文件夹里看到的文件"。**MD/TXT 文件 + 章节切分规则就是我们的格式契约，冻结得越早越好。**
3. **把垂直功能做进核心**：20+ 个 AI 小说 IDE 已在那里卷；我们做平台，垂直靠插件（含第一方）。
4. **SQLite 单库作为唯一真相**：可作为索引/缓存，正文必须在文件里。
5. **无沙箱 + 移动端不可用的插件 API**（思源/Joplin 共同短板）：从第一天设计能力声明（network/fs/editor/ui）并在移动端可用。
6. **编辑器 API 与内部实现耦合**（Logseq 困在 CM5）：插件只能依赖 CM6 公开 `Extension` 与我们的稳定 façade。
7. **IME 风险不设门禁**：见 4.6；Windows WebView2 的 contentEditable 丢字/标点重复、候选窗错位，macOS 第三方输入法丢首键、WKWebView 停帧，都要在 CI + 真机矩阵里盯。
8. **许可摇摆**：核心许可一次定清楚（MIT/Apache 换生态，AGPL 换防套壳），不要让插件作者猜。

### 5.3 最先要打赢的三个体验点

1. **中文输入零故障**：Windows（微软拼音/搜狗/微信/百度/QQ）、macOS（系统/搜狗/微信）、Android（谷歌拼音/Gboard/搜狗）矩阵下，CM6 无丢字、候选窗跟随光标、多窗口切换不错位；规避 WebView2 已知 bug（如首次聚焦前不预填内容、避免 contentEditable 首字符问题）。
2. **百万字工程的速度**：按章文件化 + Rust 侧索引/搜索 + 懒加载；用 Drifting 的预算表做验收；在 1.5M 字重型种子上公开基准。
3. **不丢稿、可带走**：明文 MD/TXT、自动保存 + 快照、Git 友好、一键导入网文 TXT（"第 X 章"正则切分）、导出 TXT/MD/EPUB。

### 5.4 差异化叙事（一句话版）

> "开源、数据是明文、插件像 Obsidian 一样能改编辑器、中文百万字不卡、四端同一份代码"——目前没有任何一个项目同时说得出这五句。

---

## 6. 信息缺口 / 无法确认项

| 项                                                                         | 状态                                                                   | 尝试过的来源                                                             |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 各项目下载量 / MAU                                                         | 公开信息不足                                                           | GitHub API 只有 stars/forks；Readest、Koodo 官网未公开                   |
| 思源移动端壳的技术（Capacitor/自研）与移动端插件完整性                     | 未核实（主仓库 tree 未见 capacitor）                                   | `siyuan-note/siyuan` 递归 tree、`app/package.json`                       |
| Logseq 市场插件数量、Calibre 插件总数                                      | 未核实                                                                 | `logseq/marketplace/packages.json` 结构非清单；Calibre 索引在 MobileRead |
| bibisco CE 源码现所在位置                                                  | 未确认（GitHub master 无代码，仅 dependabot 分支指向旧 `bibisco/app`） | 仓库 branches/contents、bibisco.com、EndeavourOS 论坛                    |
| FBReader 现行版本、Jane Reader 是否开源                                    | 均未找到源码，判定闭源                                                 | GitHub 搜索、issue 仓库                                                  |
| oStorybook / STARC / Quoll Writer 的具体存储格式                           | 低置信（README 未细读）                                                | 仅仓库清单                                                               |
| 中文 AI 写作工具的内部数据格式（除 Pagekin/易创/Drifting/Closure/vela 外） | 未核实                                                                 | README 未披露                                                            |
| Koodo 移动端壳（package.json 未见 capacitor/cordova）                      | 未核实                                                                 | `koodo-reader/package.json`                                              |
| Electron 在中文 IME 上的系统性缺陷                                         | 未逐一检索 issue（仅凭思源/Zettlr 中文用户规模推断）                   | —                                                                        |
| Wavemaker v3+、yWriter 的许可                                              | 分别为闭源与专有免费（依据官网与评测）                                 | spacejock.com、第三方评测                                                |
| Tauri 各 IME issue 的实际触发面与临时规避                                  | 仅确认 open 状态与标题，未复现                                         | GitHub issue API                                                         |

---

## 附录：关键证据链接

- Legado 清空公告与 fork：https://github.com/gedoor/legado（README 公告）、https://github.com/HapeLee/legado-with-MD3、https://github.com/LegadoTeam/legado、https://github.com/Luoyacheng/legado-E；判刑报道 https://landian.news/archives/113119.md、https://appinn.com/xxdu-app-developers-jailed-for-copyright-infringement
- 思源：https://github.com/siyuan-note/siyuan（`app/package.json`、`kernel/go.mod`）、集市 https://github.com/siyuan-note/bazaar（`plugins.txt` 751 条）、插件模板 https://github.com/siyuan-note/plugin-sample-vite-svelte
- Obsidian 生态规模：https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugins.json（11,939）、`community-css-themes.json`（1,123）
- Joplin：https://github.com/laurent22/joplin/blob/dev/LICENSE、https://github.com/joplin/plugins/blob/master/manifests.json（462）
- Readest：https://github.com/readest/readest（`Cargo.toml` 的 `[patch.crates-io] tauri = { path = "packages/tauri/..." }`、`apps/readest-app/package.json`、README 平台与许可）；定价 https://readest.com/zh/pricing；介绍 https://readest.com/blog/introducing-readest
- 易创：https://github.com/yilujian/easy-writing（`package.json`：`@tauri-apps/api ^2.11.0`、`@tiptap/core ^3.11.0`、`vue ^3.4.0`）
- Drifting 重写决定与性能基线：https://github.com/chihumyum/Drifting/blob/main/docs/rust-rewrite/README.md、`benchmarks.md`、`research.md`、`progress.md`
- 书童 Pagekin：https://github.com/EthanYoQ/Pagekin
- AI-NWA：https://github.com/ExplosiveCoderflome/AI-Novel-Writing-Assistant
- Mark Text 复活：https://github.com/marktext/marktext/releases（v0.22.0 2026-10-18 … v0.24.0 2026-12-01）
- novelWriter：https://github.com/saga-soft/novelWriter（`pyproject.toml` `pyqt6>=6.4`）；Manuskript 评测 https://blog.chapter.pub/manuskript-review、https://kudowrite.com/guides/free-novel-writing-software
- bibisco 技术栈：https://bibisco.com/docs、https://forum.endeavouros.com/t/install-bibisco/31939、https://archive.fosdem.org/2017/schedule/event/bibisco/attachments/slides/1449/export/events/attachments/bibisco/slides/1449/bibisco_fosdem17.pdf
- STARC：https://github.com/story-apps/starc；oStorybook：https://ostorybook.eu/v5/en/accueil.html
- KOReader 插件：https://github.com/koreader/koreader/tree/master/plugins；Calibre 插件基类：https://github.com/kovidgoyal/calibre/blob/master/src/calibre/customize/__init__.py
- Koodo 评测与短板：https://post.smzdm.com/p/a5rx3nk3、https://appmoe.com/koodo-reader、https://apps.apple.com/cn/app/6744887779
- Anx Reader：https://github.com/Anxcye/anx-reader（`pubspec.yaml`）
- Tauri / WebView2 IME issues：https://github.com/tauri-apps/tauri/issues/15436、/16391、/15924、/11412；https://github.com/tauri-apps/wry/issues/1908、/1848；https://github.com/MicrosoftEdge/WebView2Feedback/issues/5625、/5799
- Agent 技能包：https://github.com/zenstory-ai/oh-story-claudecode、https://github.com/lingfengQAQ/webnovel-writer、https://github.com/PenglongHuang/chinese-novelist-skill
- 网文写作软件痛点与选型：https://post.smzdm.com/p/a95gz67p、https://cloud.baidu.com/article/10179012、https://zhuanlan.zhihu.com/p/71715822
- 妙笔闭源：https://github.com/jyiy/wonderpen（仅 README）；yWriter 专有免费：https://spacejock.com/yWriter.html
