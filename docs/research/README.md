# 调研

这里是**带日期的资料快照**，记录当时查到了什么、来源是什么。它们会过时，不作为约定；结论写进 ADR 或 architecture。

| 文档 | 日期 | 主题 | 主要结论 | 用在了哪 |
|---|---|---|---|---|
| [agent-app-frameworks.md](agent-app-frameworks.md) | 2026-12-21 | 热门 AI 编程 App 的技术栈 | Electron 仍占多数；Tauri 2 是迁入方向；原生自研框架只有 OpenCode（Rune）、Zed（GPUI）、Warp 等少数 | ADR-0001 |
| [dsh-plugin-design.md](dsh-plugin-design.md) | 2026-12-21 | DeepSeek Harness 的插件设计 | Cordis 微内核、一切皆插件、界面 slot、热重载、整合包与市场索引；“安装即信任”，没有沙箱 | ADR-0002、0003、0004 |
| [oss-novel-software.md](oss-novel-software.md) | 2026-12-21 | 开源小说写作 / 阅读软件 | 没有“开源 + 本地明文 + 中文长篇 + 强插件”的直接竞品；Tauri 的中文输入法问题是选型首要风险；功能清单可当验收表 | ADR-0001、0003；`design/ime-matrix.md` |

## 讨论过但原文未保留的调研（2026-12-21）

- **Rune 可行性**：目前不适合做小说 App 的基座（未发布正式版；接入后 10 天内出现 12 个以上中文输入和字体问题；撤销最多 128 步 / 1 MiB；插件语言是受限 JS 子集，没有编辑器扩展 API；移动端没有先例）。
- **Go 应用框架**：Wails v3 最接近，但移动端还是实验性，输入法风险与 Tauri 同源；Fyne、Gio、Cogent 在输入法、编辑器、JS 插件三方面都不满足。
- **Flutter（Dart）**：不建议再试；桌面输入法仍有多项未关闭问题，且没有 JS 运行时，界面类插件要自建桥接。

以上结论已写入 ADR-0001 的“备选方案与否决理由”和“重评触发条件”。如果找到原文，可以补进本目录。
