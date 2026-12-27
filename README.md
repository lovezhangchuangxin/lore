# Lore

> 开源、本地优先、Mod 驱动的小说创作、阅读与 Markdown 知识库应用。

Lore 的内核负责小说结构与章节写作、普通 Markdown 文档和阅读，把文件管好。人物卡、世界观、时间线、AI 助手、专注模式等功能都由 **Mod** 提供；官方和第三方 Mod 用同一套 API，支持热重载。

_当前阶段：Phase 1，Mod 运行时与界面骨架（pre-alpha）：Tauri 2 + Vue 3 + EditorKernel 已跑通从选书库、新建 / 导入、章节与普通文档基础编辑（普通文档暂为原文编辑）到自动保存、恢复日志、冲突检测、文件监听和统一提交回执；Mod 运行时、热重载、原版模式、slot 与 `ctx.documents` / `ctx.editor` 内核服务可用，已有 `word-count`、`dialogue` 两个官方 Mod。Android SAF 仅独立验证包；完整 Markdown 文档视图、高亮 / 快照、搜索索引、导出与冲突合并待后续。性能验证推迟到性能优化后统一测量。_

开发版的自有数据格式和接口可能随时调整。试用时请保留独立的书稿备份。详见[开发期兼容约定](docs/adr/0015-pre-release-compatibility.md)。

## 特点

- **数据属于作者**：书库就是本地文件夹，内容只存 Markdown 和 TXT。SQLite 索引只是可重建的缓存；TXT 导入为书时自动拆分卷 / 章并生成 `.md`，导入为普通文档时作为单个文档，原 TXT 不受影响（规则见 [data-model.md](docs/architecture/data-model.md)）。
- **小说 + 知识库**：小说固定为书 → 卷（可选）→ 章，章节使用章节语法；也可以创建任意层级的普通目录和完整 Markdown 文档，用来放大纲、设定、灵感等资料。
- **Mod 是完整的程序**：用 JS/ESM 编写，既能加功能，也能改界面、编辑器和主题。
- **整合包**：一键安装一组固定版本的 Mod，也能导出自己的组合分享给别人；没有网络时可用离线整合包。
- **中文写作优先**：写作视图和文档视图所见即所得、手机预览、输入法、长文性能、原生手感都是发布前必须通过的验收项。
- **开源免费**：应用开源（MIT），本地功能不收费。Mod 商店和自动更新是可选的云端服务，离线不影响本地使用。

## 技术栈

Tauri 2（桌面 + 移动，优先 macOS + Android）· Vue 3 + TypeScript · CodeMirror 6 · Cordis 4 · Rust 核心 · pnpm monorepo。
选型理由见 [ADR-0001](docs/adr/0001-stack-tauri-vue-cm6.md)。

## 文档

- 总索引：[docs/README.md](docs/README.md)
- 产品定位与术语：[vision.md](docs/product/vision.md) · [glossary.md](docs/product/glossary.md)
- 系统结构：[architecture/overview.md](docs/architecture/overview.md)
- 决策记录：[adr/README.md](docs/adr/README.md)
- Mod 作者文档（编写中）：[mods/README.md](docs/mods/README.md)
- 协作者入口：[AGENTS.md](AGENTS.md)

## 参与

项目刚起步。开始前请读 [docs/README.md](docs/README.md) 和 [docs/development/README.md](docs/development/README.md)。

## 许可证

MIT，见 [LICENSE](LICENSE)。

## 致谢

[CodeMirror](https://codemirror.net/) 和 [Cordis](https://github.com/cordiverse/cordis) 使用 MIT 许可；[Tauri](https://tauri.app/) 使用 MIT / Apache-2.0 双许可。也参考了 Obsidian、DeepSeek Harness 公开的插件设计实践。
