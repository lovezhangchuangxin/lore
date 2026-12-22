# 功能说明

每个面向用户的功能一份文档：目标、操作流程、边界情况、与其他功能或 Mod 的关系。验收标准引用 `design/` 的对应条目，不在这里另写一份。按需逐篇补全并登记到下面的表里。

## 内核功能（内置功能）

| 文档 | 内容 | 状态 |
|---|---|---|
| `editor.md` | 长文编辑器、章节写作视图（章节语法、缩进 / 网格 / 段距 / 字号 / 行高 / 高亮）、手机预览、章节和普通文档共用的多标签 / 撤销 / 查找替换 | 待写（验收见 `design/editor-parity.md`） |
| `documents.md` | 普通文档的完整 Markdown 文档视图（CommonMark + GFM，完备语法见 `architecture/data-model.md`）、自动保存与恢复（应用数据目录）、第一版无快照和高亮、搜索与字数口径 | 待写（验收见 `design/editor-parity.md`） |
| `library.md` | 书库、书 → 卷（可选）→ 章、普通目录树与新建目录 / 文档、书籍 `.lore/`、按目标导入 TXT / MD、导出 TXT / Markdown、字数、外部文件变更 | 待写 |
| `reading.md` | 阅读模式、分页、主题、阅读进度；直接打开书库外 TXT / Markdown 不导入书库；可读章节和普通文档 | 待写 |
| `search.md` | 当前章 / 当前文档与全书 / 全库搜索、结果跳转 | 待写 |
| `snapshots.md` | 章节快照与恢复（普通文档第一版不做快照） | 待写 |
| `settings.md` | 设置、快捷键、外观（基础主题、字体、字号） | 待写 |

## 由 Mod 提供（官方 Mod 先做示范）

| 能力 | 官方 Mod（示例） |
|---|---|
| 专注模式 / 打字机滚动 | `@loreapp/mod-focus` |
| 字数目标 / 码字日历 / 章节统计 | `@loreapp/mod-word-goal`、`@loreapp/mod-writing-stats` |
| 高亮增强、批注 | `@loreapp/mod-highlight` |
| 人物卡、设定图鉴、时间线、伏笔表 | `@loreapp/mod-lorebook` 等 |
| AI 助手、AI 工具、diff 审阅 | `@loreapp/mod-ai` |
| 额外主题（护眼、信纸风格等） | `@loreapp/mod-themes-*` |
| 朗读（TTS） | `@loreapp/mod-tts` |
| 同步（WebDAV / S3 / 文件夹） | 社区或官方 Mod（以后） |

内核功能都按 Mod 的方式接入同一套 API：默认启用、不可卸载；第三方 Mod 可以用 slot 包裹或替换其中的界面。
