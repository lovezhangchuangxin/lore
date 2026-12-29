# 开发约定

## 开发期变更

按 [ADR-0015](../adr/0015-pre-release-compatibility.md)，首次对外发布前可以直接替换 Lore 自有格式和接口。重构时按以下顺序处理。

1. 先写清新行为与受影响的数据。区分可重建缓存、唯一原件和未决操作。变更持久化格式时说明如何识别不支持的版本、保留原件及阻止误写。
2. 同步更新 schema、类型、实现、调用方、官方 Mod 和示例。重新生成受影响的产物。清理只服务于已废弃契约的分支和测试，确需保留兼容逻辑时写明使用场景。
3. 用当前格式覆盖完整工作流。涉及持久化时，验证不支持的输入、写入失败和中断不会破坏原件。旧样本可以用来验证安全拒绝，无需证明每个开发版都能升级。

例如改动 IPC 命令时，同步修改 Rust 注册、HostBridge、前端调用和 E2E mock。命令可以改名，保存冲突与中断恢复仍须通过回归。

## 目录

- `src/` 只放生产代码；`src/index.ts` 只做公开导出，不放实现。
- 文件变多后按职责 / 领域建子目录（如 `kernel/src/loader/`、`ui/src/components/`、`ui/src/workbench/`）；小包保持扁平，不造空目录。
- 不使用 `utils/`、`helpers/`、`common/` 这类含义不清的目录。
- 只在开发 / 构建期运行的 Node 脚本放 `apps/app/scripts/`，不混入 WebView 的 `src/`。
- 生成的类型放 `packages/host/src/generated/`，不手改、不移动。

## 测试

- **前端单元测试**：`src/**/__tests__/*.test.ts`，优先与被测模块同目录；测试 import 使用相对路径指向 `../`。同一领域的用例较多时，按打开、保存、重载、恢复等行为划分，跨文件共用的测试准备放在就近的 `__tests__/fixtures/`。
- **跨模块集成测试**：需要时放包级 `tests/`。
- **端到端测试**：根目录 `e2e/`，按领域拆成 `*.spec.ts`，通用操作放 `helpers.ts`。`fixtures/tauri-mock.ts` 在 Node 侧安装模拟宿主并拦截回执。`fixtures/tauri/browser.ts` 是浏览器入口，每个 Playwright worker 用 Vite 打包一次，通过一个同步初始化脚本注入，保证应用启动前所有模拟命令都可用。
- **Rust**：单元测试用模块内 `#[cfg(test)] mod tests`（默认内联；测试多时用 `mod tests;` 拆到同模块目录的 `tests.rs`，如 `crates/lore-mods/src/tests.rs`，再多就按主题拆成 `tests/` 子目录，如 `crates/lore-vault/src/import/tests/`）；集成测试放 crate 根 `tests/`，只测公开 API。
- `vitest.config.ts` 的 `include` 覆盖 `packages/*/src`、`apps/*/src`、`apps/*/scripts`、`mods/*/src`；新增测试目录时同步更新。

## 当前布局

```text
apps/app/
  src/                  WebView 生产代码
    __tests__/          应用侧单元测试
  scripts/              开发 / 构建脚本与测试
  src-tauri/src/
    commands/           Tauri 命令，saf/ 只在独立 Android 验证包中连接系统选择器与提供方
scripts/saf-spike.rs    应用与 lore-vault 共用的 Android SAF 构建条件
scripts/fonts/          内置霞鹜文楷子集的字符表（再生成见 visual-language.md）
crates/lore-core/src/
  text/                 文本读写：mod.rs（读取与类型）、decode.rs（探测编码、解码）、write.rs（原子写）、write/（提交与版本校验）、head.rs（只读文件头取标题）
  path.rs               章节路径、中文数字与自然排序
  ipc.rs                请求 / 回执与写入结果类型
  font_file.rs          导入字体的格式识别、大小上限与按 UUID 的存取
crates/lore-vault/src/
  import/               导入：headings/（标题的行级解析与扫描）、book/（成书、分卷与拆分情况）、document.rs（导入为普通文档）、write.rs（暂存、发布与校验）、report.rs（源文件信息）、tests/
  scan.rs               书库扫描与嵌套 / 异常条目提示
  image.rs              书库内文档插图的路径、格式与读取大小限制
  mutation.rs           VaultMutation 统一提交入口、回执、锁与来源范围
  ops.rs                新建 / 改名 / 删除与提交前检查；source.rs 来源快照与令牌
  selection.rs          界面树条目 → SourceSelection 的校验
  journal.rs / journal/ 申请、执行与核对跨位置改名计划（含 intent / evidence）
  migration.rs          关联数据的路径映射、目标冲突检查与重命名回滚
  recovery.rs / recovery/ 独立恢复记录、回执核对、目录清单与另存
  saf.rs / saf/         SAF 来源、目录树、私有检查点、改名与恢复规则（独立验证包和单元测试）
  paths/                路径解析、暂存、占用与快照工具
  self_writes.rs / watch.rs  自身写入登记与防抖文件监听
  test_support.rs       单测共用的临时书库
crates/lore-index/src/
  lib.rs / model.rs     书库搜索缓存、磁盘版本核对与查询类型
  chapter.rs / query.rs 章节排版文字、逐字匹配、上下文与分页
crates/lore-mods/src/   官方包读取、第三方包扫描与 tests.rs
packages/kernel/src/
  search-service.ts     搜索与导航服务、Mod 结果来源及其生命周期
  loader/               Mod 加载（URL import、注册脚本执行 / 串行队列、导出规范化）与 Blob 执行器
  documents/            文档状态与持久化协调：store.ts（宿主文件访问的类型）、open-document.ts（单个打开的文档）、recovery-log.ts（恢复日志）、service.ts（标签会话与退出前保存）
    __tests__/          文档行为测试与 fixtures
  __tests__/            Mod 生命周期、注册脚本、编辑器服务等测试，fixtures/ 提供共用内核
packages/editor-kernel/src/
  core.ts               单个视图、每文档的状态与标签切换
  reader.ts             只读镜像（手机预览）：同一份配置在另一个容器里渲染当前文档，不持有文档
  configuration.ts      按文档类型装配扩展，校验 Mod 配置
  composition/          DOM 与 EditContext 事件、组字会话、撤销历史
  navigation.ts         书签、选区与滚动位置映射
  search/               排版与源码坐标、匹配、临时高亮和替换预览
  layout.ts / viewport.ts  排版变量、光标跟随、滚动定位与恢复判断
  presentation.ts       编辑、源码、只读阅读与进度
  chapter.ts / syntax.ts  章节排版与逐行语法
  document/             普通 Markdown 的语法树遍历、显示范围与主题
    links.ts / references.ts  链接解析与引用索引
    table.ts / widgets.ts     表格编辑与行内控件
  formatting.ts         选区强调与语法保护
  decorations.ts        内置与 Mod 装饰聚合、组字保护
  __tests__/            行为测试与编辑器 fixtures
packages/ui/src/
  components/           外壳、对话框与 EditorMount 等组件
    desktop/            桌面顶栏、侧栏、标签、路径栏、工具轨与状态栏
    mobile/             移动端页面视图、列表行、编辑栏与底部 sheet
    search/             桌面与手机共用的快速跳转、查找栏与内容搜索面板
    typography/         排版面板的字体组：预设、导入字体与移除
    ui/                 自建基础组件（UiIcon / UiButton / UiIconButton / UiMenu / UiSheet / PaneSeparator）
  styles/               主题与公用组件、桌面外壳、移动外壳与书库、编辑器工具栏、排版面板
  workbench/            工作台装配、桌面布局、移动导航、共享条目操作与弹窗
    search/             目录匹配、导航与历史、索引更新、结果复核和 Mod 接入
    fonts/              导入字体的列表、FontFace 注册与加载状态
    useEditorPresentation.ts  当前文件的源码开关，手机只读权限由移动导航提供
    vault/              书库接入、刷新、会话、存储适配、来源确认、写入与未决操作核对
      images.ts         插图的并发读取、缓存与按路径刷新
  __tests__/            运行时单元测试
packages/host/src/
  bridge.ts             Tauri 宿主桥、打开帧解码与命令边界
  protocol.ts / storage.ts / write-outcome.ts  请求回执、按书库绑定存储适配器、写入结果校验
  fonts.ts              导入字体的宿主接口：选择、导入、读取与移除
  storage/              共享校验（protocol.ts）、本地草稿（records.ts）与 SAF 检查点（checkpoints.ts）
  generated/            ts-rs 生成类型（不手改）
mods/<name>/src/        官方 Mod 源码
  __tests__/            单元测试
e2e/                    按行为拆分的端到端场景，通用操作放 helpers.ts
  fixtures/             tauri/ 模拟宿主、window.d.ts 测试窗口类型、编辑器样稿与书库恢复操作
```
