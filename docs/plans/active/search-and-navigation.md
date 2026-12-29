# 搜索与快速跳转

## 目标与范围

写到第 42 章，选中「铜铃」查上次出现的位置，翻看两段原文和一篇设定，一次回到原选区继续写。桌面与手机均可完成。范围见[产品说明](../../product/features/search.md)。本次不做跨文件批量替换、人物识别、同步或语义检索。

## 已确认的决定

- 快速跳转、查找替换、全书与全库搜索、查前文、导航历史是内置功能，原版模式可用。人物别名、时间线、伏笔与语义搜索由 Mod 贡献。内置界面复用命令和插槽，索引与导航由宿主统一管理。见 [Mod 系统](../../architecture/mod-system.md)和[前端](../../architecture/frontend.md)。
- 目录跳转独立于全文索引。文章与资料按书库树区分，按章节顺序查前文。预览不激活标签。取消、回到原稿和编辑撤销是三种不同操作。
- 文件是内容源。磁盘索引可以重建，已打开的编辑稿优先，未确认组字、恢复稿和快照不写入索引。按 [ADR-0012](../../adr/0012-kernel-document-editor-services.md) 复用文档服务和编辑器后端。

## 实现基础

从 `2efeb40` 开始。先核对工作区。以下入口供定位，实际行为以当前代码和测试为准。

- [目录顺序与路径](../../../packages/ui/src/workbench/tree.ts)、[数字与自然排序](../../../crates/lore-core/src/path.rs)、[工作台](../../../packages/ui/src/workbench/workbench-store.ts)及[移动返回](../../../packages/ui/src/workbench/useMobileNavigation.ts)。目录序位和章号可能不同。手机章节路由本来只标识页面类型。
- [文档服务](../../../packages/kernel/src/documents/service.ts)切换时可能触发保存。[编辑器](../../../packages/editor-kernel/src/core.ts)按文档保存状态。[装饰](../../../packages/editor-kernel/src/decorations.ts)原先在源码模式跳过，需要单独覆盖查找。
- [扫描](../../../crates/lore-vault/src/scan.rs)、[监听](../../../crates/lore-vault/src/watch.rs)、[自身写入过滤](../../../crates/lore-vault/src/self_writes.rs)和[宿主桥](../../../packages/host/src/bridge.ts)。自身写入未必产生可消费的监听事件。还要检查保存回执、改名、外部覆盖、手机前台重扫和切库。

## 实施阶段

- [x] A 快速跳转。按书库会话管理最近访问、位置与历史。匹配标题、文件名、路径、卷章、目录位置和本篇标题。桌面及手机验证选中、取消、定位与返回。
- [x] B 当前文件。排版文字与源码使用对应坐标，支持字面查找、大小写、上一处与下一处、保留格式的单次及全部替换、一步撤销、只读和组字保护。
- [x] C 跨文件。后台索引与更新、编辑稿覆盖、范围与片段、查前文、结果复核、失败与重试。验证短词、未保存稿、版本变化、切库和性能。
- [x] D 扩展。让 Mod 通过宿主查找并定位。用实际调用验证注册、注销、错误隔离与原版模式，按需要开放结果来源。以后有实际需求再设计额外筛选语法。
- [x] E 真机与最终回归。复验 macOS 系统简体拼音、Android 百度、搜狗与讯飞输入法，核对组字取消与确认、选区及落盘内容，运行全量检查，登记[验证记录](../../development/spikes/2026-12-29-search-and-navigation.md)。
- [ ] 发布前补齐 [P0 输入法矩阵](../../design/ime-matrix.md)，并按[性能预算](../../design/performance-budgets.md)复测编辑响应。

## 风险与边界

- 基线样本两千章中 139 个标题含 `12`，只有一个以「第12章 」起头。完整数值优先，不能把第 12 项当成第 12 章。
- 初步实验用 SQLite 3.43.2，500 章约 152 万码点。`灯芯` 共 6,501 处，默认 FTS5 和 trigram 的 MATCH 都返回 0 章。短词要逐字核对。`，他把灯芯，` 在 Markdown 原文中 0 处，隐藏章节标记后 22 章 23 处。候选筛选、定位和计数要使用同一套文字规则。原型与 65 项样例对照只供选型，不能替代正式验证。
- 先用 `𠮷🌒，**铜铃**` 检查 UTF-16、UTF-8 与显示位置，再测表格和链接。跨标记匹配允许查看，不能确认格式安全时拒绝替换。临时高亮不得修改稿件。
- 旧请求晚到、同名重建、来源变动、恢复提示和未确认写入都可能导致误定位。先检查挂载和版本。不能偷偷选第一个同名目标。前文摘要、计数及扩展上下文也要截断。

## 验收与验证

按 [EP-27、EP-35、EP-49 至 EP-55](../../design/editor-parity.md)、[IME 矩阵](../../design/ime-matrix.md)与[性能预算](../../design/performance-budgets.md)验收。先跑改动包单测，再用 `pnpm check`、`pnpm build`、`pnpm test:e2e` 和 `git diff --check` 复核。按需用 `pnpm gen:fixtures` 在独立样本上验证 500 章和 2000 章。区分真实系统输入法、合成组字事件、模拟 IPC 与原生索引。结果写入[验证索引](../../development/spikes/README.md)。

## 未决问题

- 首轮在当前书库会话中保留上一次检索词和最近访问。持久保存需另评估隐私和清除方式。拼音、正则与保存查询暂缓。
- 首版用 SQLite 缓存排版文字并逐字核对。在实测超出预算前不增加额外分词和候选索引。Mod 的独立结果来源需用户显式选择。

## 进度与接续

A–E 已完成。入口见[跳转与位置](../../../packages/ui/src/workbench/search/navigation.ts)、[篇内查找](../../../packages/editor-kernel/src/search/find.ts)、[Rust 索引](../../../crates/lore-index/src/lib.rs)、[索引更新](../../../packages/ui/src/workbench/search/indexing.ts)及 [Mod 接入](../../../packages/ui/src/workbench/search/services.ts)。

在第 42 章选中第二处「铜铃」查前文，macOS 和 Android 均找到 3 个文件、5 处。返回恢复原选区，三处替换保留粗体，一次撤销后两端各 505 份 Markdown 原稿逐字节一致。真机回归修复了 [WebKit 整词组字多出换行](../../../packages/editor-kernel/src/composition/)、[切回窗口时正文抢焦点](../../../packages/ui/src/components/EditorMount.vue)、[横屏键盘遮挡结果与替换正文](../../../packages/ui/src/styles/search.css)和 [Android 长选区替换后原生文本截断与光标错位](../../../packages/editor-kernel/src/composition/edit-context.ts)。系统简体拼音、百度、搜狗和讯飞都完成了[长选区替换后连续输入](../../development/spikes/2026-12-29-search-and-navigation.md#长选区替换后连续输入)。全量检查、构建及浏览器回归通过。环境、截图、命令和未覆盖项见[双端验证记录](../../development/spikes/2026-12-29-search-and-navigation.md)。

接续时先看[搜索输入法步骤](../../design/ime-matrix.md#搜索与快速跳转)。Mac 补系统繁体拼音、搜狗和微信输入法。Android 补微信输入法、中端机与旧 WebView 设备，补测各输入法的后台切换、旋转和候选窗跟随。持久高亮接入后复验 IME-11 与 Mod 装饰组合。两轮浏览器测量各有一组按键 p95 为 16.1 ms，按 [ADR-0010](../../adr/0010-tauri2-fixed-and-perf-deferred.md) 在性能优化后复测。更新验证记录和活动索引，完成剩余验收后再归档。
