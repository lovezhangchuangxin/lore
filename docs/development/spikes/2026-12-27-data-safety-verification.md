# 数据安全复核、回执协议与真机验证

本记录对应 [ADR-0017](../../adr/0017-vault-mutation-evidence-and-draft-safety.md) 的落地。复核起点是 [数据安全架构调研](../../research/data-safety-architecture.md) 与后续独立复审：创建 / 导入在提交后扫描失败时重复执行、破坏性操作只按路径确认、草稿与同名新文件误关联、多位置改名中断后不可核对、待核对状态下长草稿无法另存、嵌套书籍标记被忽略、公开破坏性 API 绕过确认，以及 `localStorage` 损坏后被当成空会话覆盖。本轮修改统一了提交回执、来源确认、草稿与未知数据保全、扫描提示、存储适配器和公开入口。

## 代码与契约

- Rust：`lore-vault` 的 `VaultMutation` 单入口、锁内来源校验、持久化改名计划、分段恢复记录与设置检查点修订；`lore-core` 原子写和版本 / 文件身份校验；`apps/app/src-tauri` 的 `Request` / `Reply<T>` 与 `WriteOutcome<T>` 命令、SAF 提供方身份与检查点修订。
- 前端：`VaultStorage` 适配器按书库绑定本地记录或 SAF 检查点；工作台把已提交发布与后续扫描 / 标签刷新分开，用当前显示树构造并更新 `SourceSelection`；破坏性操作只经 `prepareEntry(...).apply(...)`；待核对状态限制结构和清除操作，仅允许受控的草稿另存；损坏会话和未知提醒保留原值并提示；桌面与默认 Android 书库页均展示 Rust 扫描提示。
- 回归：Rust `safety_contract`、`rename_journal`、`concurrent_writes`，前端 `safety-contract`、`recovery-safety`、`api-contract`、`document-store`、`sessions`、`vault-lifecycle`，E2E `vault-recovery`、`data-safety`、`mobile` 等。

## 自动化与构建

环境：Apple Silicon、macOS 15.7.3、Node 26.11.1、pnpm 12.30.1、Rust 1.98.1。构建与测试日志在 `tmp/verify-r3pght1y6/`。

| 检查                   | 结果                                                                                                                                                                                                                                  | 证据                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `pnpm check`           | 通过（EXIT 0）：格式、oxlint、依赖边界、Rust 格式、工作区测试、类型检查、前端测试与全目标 Clippy。前端 46 个测试文件 **683 项**；Rust 工作区 **321 项**（`lore-app` 94、`lore-core` 34、`lore-mods` 7、`lore-vault` 157 + 集成 29）。 | `tmp/check-r3pght1y6.log`                          |
| `pnpm test:e2e`        | **110 passed**（2.2 分钟）。模拟 Tauri IPC、组字与文件事件；覆盖来源确认竞态、提交后刷新失败、草稿保全与长稿另存、未决改名、默认 Android 扫描提示等。                                                                                 | `tmp/e2e-r3pght1y6.log`                            |
| `pnpm build`           | 通过；构建官方 Mod 与前端产物。                                                                                                                                                                                                       | `tmp/verify-r3pght1y6/pnpm-build.log`              |
| 桌面调试构建           | `pnpm tauri build --debug --no-bundle --ci` 通过，生成 `target/debug/lore-app`。                                                                                                                                                      | `desktop-build.log`                                |
| 两种 Android Clippy    | 默认与 `LORE_SAF_SPIKE=1` 的 `aarch64-linux-android` `-D warnings` 均通过。                                                                                                                                                           | `clippy-default.log`、`clippy-saf.log`             |
| 默认 Android 隔离包    | `LORE_TEST_INSTALL_ID=r3pght1y6` 构建成功；`aapt` 核对包名 `app.lore.desktop.testr3pght1y6`，仅 `arm64-v8a` debug 包。                                                                                                                | `local-isolated-badging.txt`、`local-isolated.apk` |
| SAF 隔离包             | `LORE_SAF_SPIKE=1 LORE_TEST_INSTALL_ID=r3pght1y6` 构建成功；`aapt` 核对包名 `app.lore.desktop.saf1226.testr3pght1y6`。                                                                                                                | `saf-checkpoint-badging.txt`、`saf-checkpoint.apk` |
| Gradle `SafStreamTest` | JVM **10 项通过**，0 失败（自动化模拟：有限缓冲、短读写、关闭 / 输出失败、取消后迟到数据、身份与查询完整性）。                                                                                                                        | `gradle-final.log`、测试结果 XML                   |
| `git diff --check`     | 无空白错误。                                                                                                                                                                                                                          | 命令输出                                           |

两个 APK 以 `adb install -r` 仅更新已有隔离测试包并保留其数据。安装前后设备包列表只有 `app.lore.desktop.testr3pght1y6`、`app.lore.desktop.saf1226.testr3pght1y6`、设备原有 `app.lore.desktop` 与 `app.lore.desktop.saf1226`；未安装、卸载或清除后两者，也未对正式包执行读写探针。

## Android 真机

设备：Redmi K70 Ultra（`2407FRK8EC`，序列号 `E6GYCIKZ9HKZT469`），Android 14（SDK 34），Android System WebView `126.0.6478.71`，百度输入法小米版 `10.6.123.626`。测试只使用隔离安装包与其私有数据 / 已授权测试树；页面操作通过隔离包的调试 WebView CDP 驱动，系统提供方和文件落盘是真实设备行为。命令轨迹逐条记录在 `android-evidence.ndjson`。

### 默认包（私有书库）

1. 启动读取既有隔离书库 `vault`，加载书目与普通文档；未触发崩溃恢复丢失。
2. 损坏会话保护：把 `localStorage["lore.sessions"]` 改为 `activeId:3` 的非法结构后重载，界面提示「无法识别已保存的标签记录，原件已保留。这次打开的标签仅在当前会话中有效。」；随后打开普通文档，存储中的原始损坏字符串保持不变（没有写回空集）；测试后恢复原合法会话。
3. 默认 Android 扫描提示：在隔离书库创建 `资料/嵌套/.lore/book.json` 与 `资料/嵌套/手记.md`，重载后书库页显示「书库有 1 项需要核对」及「“嵌套”位于普通目录中，按普通目录处理，不识别为书。」；截图 `local-nested-notice.png`。
4. 来源确认拒绝竞态：创建 `源确认.md`，打开重命名弹窗（此时已生成来源凭据），在确认前通过 `run-as` 将同一路径替换为另一份文件；点击保存返回「重命名失败：原件或关联数据已变化，请重新核对：源确认.md」，文件未被改名或删除。重载后对同一文件正常改名成功（`源确认.md` → `源确认二.md`）。
5. 删除确认拒绝竞态：对 `源确认二.md` 打开删除确认，在确认前再次替换同一路径；点击删除返回「删除失败：原件或关联数据已变化，请重新核对：源确认二.md」，文件保留。重载后正常删除成功。
6. 清理测试文件并重载，隔离书库恢复测试前内容；测试过程未触碰正式包。

### SAF 隔离包

1. 启动后读取已授权树 `content://com.android.externalstorage.documents/tree/primary%3ALoreSAF-D4-r3pght1y6`，列出试验书两章、`资料/笔记.md`、`随笔.md`，打开 `随笔.md` 显示 `原文。`。
2. 以该树扫描结果构造 `SourceSelection` 并请求 `source_token`；随后用仅限隔离测试包的 `saf_probe external` 在真实系统提供方上改写 `随笔.md`。携带旧来源凭据调用 `mutate_vault` 改名，收到 `Reply { requestId, relPath: null, result: { status: "rejected", code: "conflict", message: "确认期间原位置已变化，请重新核对。" } }`；随后读取提供方字节为外部替换文本，确认没有发生改名或覆盖。测试结束后通过提供方把 `随笔.md` 恢复为 `原文。`。详见 `saf-source-reject.json`、`saf-open-document.json` 与截图 `saf-open-document.png`。

## 独立 macOS 应用

用 `pnpm tauri build --debug --no-bundle --ci --config '{"identifier":"app.lore.desktop.deskr3pght1y6"}'` 构建测试标识的调试二进制，以临时 `HOME` 和临时书库 `tmp/verify-r3pght1y6/macos-work/vault` 运行；未启动或修改已有 `~/Library/Application Support/app.lore.desktop` 应用数据（直接运行无 bundle 二进制时 WebKit 缓存位于 `~/Library/Caches/lore-app/WebKit`）。验证步骤：

1. 在真实 Tauri/WKWebView 窗口通过系统文件夹选择器选中临时书库；侧栏显示书、普通目录与嵌套目录，并显示与 Android / E2E 相同的嵌套书扫描提示（`macos-after-open-vault.png`）。
2. 点击章节「开篇」打开编辑器。通过系统输入法实际输入 ASCII 字母时，组字中的 `macos-verify` 显示为带下划线的 marked text，状态栏字数仍为 8；提交组字（回车）后变为正文，稍后自动保存使磁盘文件包含 `# 开篇\n山雨欲来。\n macos-verify`（38 字节，`macos-committed-saved.png`）。
3. `Cmd+Q` 退出后以同一临时 `HOME` 重启，应用恢复标签「开篇」、正文、字数 20 与「已保存」状态，扫描提示仍在（`macos-restart.png`）。这是真实 macOS WebView 与输入法路径，不是浏览器模拟；图片和日志在 `tmp/verify-r3pght1y6/macos-*.png`、`macos-app*.log`。

## 性能复核

在主机上以 release 配置运行独立小程序（源码与二进制在 `tmp/verify-r3pght1y6/perf/`），记录结果如下；这些是优化参考测量，不是发版性能门禁（[ADR-0010](../../adr/0010-tauri2-fixed-and-perf-deferred.md)）。

| 场景                                      | 结果（最新轮）                                                                                | 日志                |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------- |
| 保存 1 MiB（`lore-core` / `lore-vault`）  | 中位 15.2 ms / 13.0 ms，p95 17.2 ms / 15.7 ms（各 60 样本）                                   | `perf-save.log`     |
| 保存 16 MiB（`lore-core` / `lore-vault`） | 中位 28.8 ms / 28.6 ms，p95 30.6 ms / 31.2 ms（各 15 样本）                                   | `perf-save.log`     |
| 400 份普通文档草稿列表                    | 首次冷态 63.5 ms，后续 20.7–27.6 ms；400 项 `SourceSelection` 序列化 36,944 字节，读取 0.7 ms | `perf-recovery.log` |
| 改名 2,500 文件 / 2500 章（13.1 MB）      | `source_token` 86.5–92.5 ms，改名 288–291 ms，自身监听事件 0                                  | `perf-rename.log`   |
| 改名 10,000 文件 / 10000 章（150 MB）     | `source_token` 266.5–287.3 ms，改名 1.31–1.36 s，自身监听事件 0                               | `perf-rename.log`   |

与早先同一主机记录的 `tmp/rename-bench-aeCFvs/bench-before.out` 对照：2,500/10,000 文件改名时监听曾各上报 2 个自身事件（分别约 0.4–0.6 s / 2.2–5.5 s 的参考值）；本轮在相同规模下自身事件均为 0，耗时约 0.29 s / 1.35 s。恢复列表的目录扫描按页只读头部，未把 400 份草稿正文载入界面。

## 范围与限制

- Android 真机用例主要验证默认私有书库的会话损坏保护、扫描提示、来源确认拒绝与正常改名 / 删除，以及 SAF 隔离包的真实提供方来源确认；页面按键通过 CDP 模拟，未在本轮重新对每个最新控件做完整百度输入法候选 / 旋转 / 切库人工矩阵。此前第四阶段真机与 macOS 输入法验证仍是同机的历史证据，不能替代未来输入法回归。
- Gradle `SafStreamTest`、E2E 的 Tauri IPC / 组字、多数 Rust 故障注入是自动化模拟。真机 SAF 只覆盖一台设备、一个本机 `externalstorage` provider、已有限树；未验证真实磁盘耗尽、断电、远程提供方永久挂起、云同步延迟、低内存杀进程、多个 provider 或所有回调重建顺序。SAF 普通删除继续关闭。
- macOS 使用直接构建的无签名调试二进制与临时数据目录，不是最终签名发布包；只验证单书库、单章节、真实输入法组字与重启自动保存，未在 macOS 真机重复全部 SAF 语义或全量 IME 矩阵。
- 跨设备 / 同步目录、书 `.lore/` 与私有区改名计划的合并、快照 / 高亮迁移、自动化写入和正式发布兼容基线仍需在对应阶段补齐保障与验收；详见 [ADR-0017](../../adr/0017-vault-mutation-evidence-and-draft-safety.md) 的重评条件。
- 损坏 `localStorage` 当前会保留原值并提示，不自动清空或修复；用户可重新打开所需标签，后续若提供显式清理入口应保留原件导出或重新确认，不能静默覆盖。
