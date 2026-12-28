# Lore

> 开源、本地优先、Mod 驱动的小说创作、阅读与 Markdown 知识库应用。

Lore 让你在同一个本地文件夹里写小说、整理资料和阅读。章节和普通 Markdown 文档都能直接编辑排版后的正文。

项目处于 pre-alpha 阶段，优先支持 macOS 和 Android。已实现的功能与后续计划见[开发进度](docs/development/README.md)。

开发版的自有数据格式和接口可能随时调整。试用时请保留独立的书稿备份。详见[开发期兼容约定](docs/adr/0015-pre-release-compatibility.md)。

## 现在可以做什么

- [管理书库](docs/product/features/library.md)。按书、卷和章组织小说，在普通目录里存放大纲、设定和灵感。TXT 可拆章导入为书，也可保留为单篇文档。原文件不受影响。
- [写作与阅读](docs/product/features/editor.md)。桌面打开正文就能读写。手机打开已有文件默认只读，点笔即可原地编辑。章节支持自定义排版与逐行网格，普通文档支持 [Markdown 列表、表格、链接和插图](docs/product/features/documents.md)。
- [扩展应用](docs/mods/README.md)。用 JS 编写 Mod，修改界面、编辑器和主题。可从官方 Mod `word-count` 和 `dialogue` 入手，开发时支持热重载。

## 技术栈

Tauri 2（桌面 + 移动，优先 macOS + Android）· Vue 3 + TypeScript · CodeMirror 6 · Cordis 4 · Rust 核心 · pnpm monorepo。
选型理由见 [ADR-0001](docs/adr/0001-stack-tauri-vue-cm6.md)。

## 文档

- 总索引：[docs/README.md](docs/README.md)
- 产品定位与术语：[vision.md](docs/product/vision.md) · [glossary.md](docs/product/glossary.md)
- 系统结构：[architecture/overview.md](docs/architecture/overview.md)
- 决策记录：[adr/README.md](docs/adr/README.md)
- 协作者入口：[AGENTS.md](AGENTS.md)

## 参与

从[环境搭建与常用命令](docs/development/getting-started.md)开始，目录与测试约定见[开发约定](docs/development/conventions.md)。

## 许可证

MIT，见 [LICENSE](LICENSE)。

## 致谢

[CodeMirror](https://codemirror.net/) 和 [Cordis](https://github.com/cordiverse/cordis) 使用 MIT 许可；[Tauri](https://tauri.app/) 使用 MIT / Apache-2.0 双许可。也参考了 Obsidian、DeepSeek Harness 公开的插件设计实践。
