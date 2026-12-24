# 数据安全三件套（应用配置 / 恢复日志 / 冲突检测与文件监听）验证记录

## 假设与通过标准

假设：

- 应用配置 `config.json` 与书库 ID 注册可以稳定隔离普通文档恢复日志，同时在旧版本、未来版本、损坏与并发读写时保留身份 / 注册表，不破坏现有 `localStorage` 中的书库路径与标签会话。
- 恢复日志在编辑时防抖原子写入，正常保存 / 放弃 / 关闭后清理；启动恢复会话或打开文档时发现与磁盘不一致的日志会提示来源设备与时间，并由用户决定恢复、丢弃或稍后处理；日志读取 / 写入 / 清理失败与无法识别的日志不静默吞掉。
- 保存冲突同时校验 mtime 与内容哈希，保留“覆盖磁盘 / 加载磁盘版本”和 `expectedMtimeMs: null` 覆盖语义。
- Rust 侧防抖文件监听能够抑制自身写入，外部修改 / 删除按无修改自动重载、有修改保留本地并写恢复日志 / 删除转为冲突处理；移动端回前台重扫核对，加载或动作进行中记下待重扫并补跑。
- 自动外部重载等待输入法组字结束并同步已提交正文，磁盘读取完成后再次检查组字状态，不打断 preedit 或覆盖读取期间提交的输入。
- 恢复提示“稍后处理”只隐藏提示、保留未决日志；关闭标签、重命名、本地编辑或外部自动重载不静默删除或覆盖它，重开时再次提示；提醒只针对当前活动标签。
- 编码转换确认、放弃确认等 `pending` 状态不自动替用户决定，本地内容不丢。

通过标准：

- Rust 单测覆盖恢复日志原子写 / 清理、章节与普通文档路径、书库 ID 隔离、路径安全、配置迁移 / 只读 / 备份 / 并发锁 / 设备名、hash+mtime 冲突、覆盖重建已删除文件、自身写入抑制与防抖上限、监听器 generation 竞态；
- 前端单测覆盖 `DocumentsService` 恢复 / 冲突 / 稍后处理 / 组字 guard / 错误提示状态机、`EditorCore` 组字等待、`useWorkbench` 登记失败降级、监听生命周期、移动端前台重试、活动标签恢复提示、恢复提示界面交互、Bridge 载荷校验；
- e2e 覆盖恢复提示、稍后处理保留日志、活动标签恢复提示、注册与监听失败降级、恢复日志失败提示、组字期间外部修改、外部修改冲突、外部删除、关闭窗口保护与移动端返回键 / Escape；
- 既有前端单测、Rust 单测、e2e 不回退；`pnpm check` 与 `pnpm test:e2e` 通过；
- Android 目标 `cargo check` 通过，并在 macOS 与 Android 真机走查关键路径。

## 环境

| 项         | 版本 / 说明                                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| 日期       | 2026-12-24                                                                                                                  |
| 系统       | macOS（Apple Silicon）                                                                                                      |
| 工具链     | 仓库锁定 Node.js / pnpm / Rust 1.98.1 / Tauri 2.13.1                                                                        |
| 浏览器测试 | Playwright + Chromium headless，模拟 Tauri IPC                                                                              |
| macOS 真机 | `pnpm dev`（Tauri 2.13.1 开发窗口 + 真实 IPC / 文件监听）                                                                   |
| Android    | Xiaomi 2407FRK8EC / Android 14 真机，`pnpm tauri android dev` 构建安装；另通过 `cargo check --target aarch64-linux-android` |

## 实现要点

- `lore-core`：`write_text_atomic_checked` 同时校验 mtime 与规范化正文 SHA-256；`expected_mtime_ms: None` 跳过校验（覆盖写入）。原子写用进程内序号 + `create_new` 防临时文件碰撞；`write_text_new` 同样经唯一临时文件排他发布。
- `lore-vault`：`config.rs` 管理设备 / 书库注册表与宽容迁移、只读高版本、损坏备份、进程锁、设备名（含旧占位替换）；`recovery.rs` 实现章节 / 普通文档日志路径、原子写与清理、路径安全、`stale` 与损坏保留；`watch.rs` 用 `notify` 去重防抖、最长 1 s 出批、自身写入哈希抑制与过期清理；`paths.rs` / `ops.rs` 支持覆盖写入时解析缺失的最终文件。
- `apps/app/src-tauri`：只做命令装配（`register_vault`、恢复日志、`start_watching` / `stop_watching`、`save_file` 的 `expectedHash` 与 `expectedMtimeMs: null`、改标题登记自身写入）；`WatchState` 用 generation 串行化启停，推送 `lore://vault-changed`。
- `@loreapp/host`：新增配置 / 恢复 / 监听命令与 `onVaultChanged` 订阅，校验完整事件载荷；`saveFile` 增加 `expectedHash`。
- `@loreapp/kernel` / `editor-kernel` / `ui`：`DocumentsService` 接入恢复日志读写清、错误状态、稍后处理与恢复 / 丢弃、mtime + 哈希冲突与覆盖重建、外部变化状态机及组字 guard；`EditorCore` 提供组字等待 / 结算；`@loreapp/ui` 接入 `RecoveryDialog`、失败提示、切换书库卸载顺序与移动端前台重扫补跑。行为细节见 [rust-core.md](../../architecture/rust-core.md)、[mobile.md](../../architecture/mobile.md)、[frontend.md](../../architecture/frontend.md)。

## 步骤与验证结果

### Rust 单测

`pnpm test:rust`（`cargo test --workspace`）通过：共 81 项（`lore-app` 7 + `lore-core` 18 + `lore-mods` 6 + `lore-vault` 50，含 ts-rs 导出绑定测试）。

覆盖重点：

- `lore-core`：同 mtime 改内容被 hash 检出、匹配 hash 成功、覆盖写入跳过校验、并发原子写无临时文件碰撞 / 残留。
- `lore-vault`：
  - `config`：书库 ID 稳定复用与隔离、设备标识稳定、旧版本迁移保留注册表 / 身份、旧配置占位“未知设备”替换并保留身份与表项、未来版本只读不覆盖、损坏备份不覆盖第一份、并发注册不丢项、主机名可读；
  - `recovery`：普通文档 / 章节（含卷）路径、原子写后无临时残留、读取与清理、修剪空目录、书库 ID 隔离、非法路径 / 非法 vault ID / 符号链接拒绝、`book.json` 丢失保持书内位置、大写扩展名、损坏 / 不匹配 / 高版本日志报错保留、同设备与另一设备较早日志标 `stale`；
  - `watch`：自身写入抑制（含保存后哈希匹配、重复批次保留记录）、外部修改、外部删除、隐藏 / `.lore` / 临时文件忽略、重复事件防抖合并、持续事件 1 s 内出批、停止后不再上报；
  - `paths` / `ops`：覆盖路径允许最终文件缺失，仍校验父目录存在、扩展名与符号链接逃逸。
- `lore-app`：保存命令 hash + mtime 冲突与覆盖写入、外部删除后覆盖重建文件且父目录缺失仍冲突；`WatchState` 停止中断启动不安装旧监听、重叠启动只保留最新 generation。

### 前端单测

`pnpm test` 通过：29 个文件 / 245 项。

覆盖重点：

- `DocumentsService`（`documents-recovery.test.ts`，16 项）：恢复提示暴露与恢复后自动保存、丢弃、稍后处理后保留日志且关闭标签 / 重开再次提示、未决期间编辑 / 外部冲突不覆盖日志、与磁盘一致的日志自动清理、防抖写入最新内容与保存后清理、干净文档外部自动重载保留未决日志并重新提示并刷新基线、有修改保留本地写恢复日志与覆盖解决、同 mtime 哈希冲突、外部删除（干净 / 脏）冲突与覆盖重建、另一设备较早日志与编码转换确认不自动决定、保存失败保留日志与放弃关闭清理、组字期间挂起重载、磁盘读取后复查并保留读取期间提交文本、恢复日志读 / 写 / 清失败提示及成功后清除。
- `EditorCore`（`core.test.ts`，16 项）：组字状态与 `whenCompositionSettled` 等待提交后同步正文、切标签丢弃组字时结算等待者，及原有撤销 / 滚动 / 装饰 / 扩展测试。
- `useWorkbench`（`workbench.test.ts`，新增 8 项）：恢复提示只针对活动标签、注册与监听启动失败降级并提示且使用 fallback 书库 ID、停止监听失败提示与切换生命周期、切换前保存并先卸载旧书库避免过渡期丢失编辑、移动端前台重扫在加载 / 活动期间记下并重试、外部重载等待组字并 flush、fallback ID 稳定隔离。
- 恢复提示界面（`recovery-dialog.test.ts`，3 项）：来源设备 / 时间 / 较早修改中性文案、同设备过期说明、Escape 关闭且组字时不误关、按钮事件与 `WorkbenchDialogs` 接线。
- `HostBridge`（`bridge-events.test.ts`，10 项）：`onVaultChanged` 载荷与每个变化项校验、忽略畸形载荷与卸载清理，及关闭 / 退出 / 返回键监听生命周期。

### 端到端

`pnpm test:e2e` 通过：57 项（既有 51 项 + 新增 6 项，并调整过期文案断言）。

新增 / 覆盖场景（`e2e/data-safety.spec.ts` 等）：

1. 编辑后恢复日志写入，刷新应用显示活动标签恢复提示、恢复后正常自动保存并清理；
2. 较早修改的日志显示中性说明，丢弃不改磁盘文件；
3. 稍后处理保留日志，关闭标签不删除，重开章节再次提示并可丢弃；
4. Escape / Android 返回键关闭恢复提示等同稍后处理并保留日志，重开再次提示，不退出应用；
5. 会话恢复多个含恢复日志标签时只对当前标签弹窗，后台标签激活时才提示；
6. 书库注册与启动监听失败时降级打开并显示横幅提示；
7. 恢复日志读取 / 写入失败在状态栏显示，后续成功后清除；
8. 输入法组字（CDP 真实 composition 管线）期间遇到外部修改会等提交后保留本地输入、进入冲突并写恢复日志；
9. 外部修改无本地修改自动重载；有修改保留内容、写日志、覆盖磁盘解决并清理；
10. 外部删除按冲突处理、加载磁盘失败提示、覆盖磁盘重建文件；
11. 外部修改冲突时关闭窗口留在应用并提示，解决后可关闭；
12. 移动端底部 sheet 恢复提示、丢弃、返回键与 Escape 稍后处理。

### 构建与平台检查

- `pnpm check`（格式、oxlint、依赖边界、Rust 依赖检查、Rust fmt、Rust 测试、类型检查、前端单测、clippy）通过。
- `cargo check -p lore-app --lib --target aarch64-linux-android` 通过（`notify` 与 Android 设备名原生调用可编译）。
- 真机回归记录：
  - **macOS `pnpm dev`**（P1 修复后已走查）：编辑后恢复日志防抖写入、2 秒自动保存清理且监听不误报自身写入；外部修改干净文档自动重载；外部冲突保留本地并支持“覆盖磁盘 / 加载磁盘版本”；外部删除在真实 Rust 路径下点“覆盖磁盘”成功重建文件、冲突时关窗被阻止并显示原因；种子另一设备恢复日志显示来源设备 / 时间 / 过期说明；“稍后处理”后关闭标签不删日志，重开再次提示，丢弃后清理且不改磁盘；`kill -9` 崩溃后重启会话恢复并提示恢复日志内容。
  - **Android 真机（Xiaomi 2407FRK8EC / Android 14）**：
    - 修复审查前用 `pnpm tauri android dev` 真机走查通过：编辑写入应用私有 `.lore/recovery` 并自动保存清理；外部修改后回前台重扫：干净文档自动重载，有本地修改保留内容、写恢复日志并显示冲突条，点“覆盖磁盘”成功保存清理；种子另一设备恢复日志后强杀重启显示底部 sheet，来源设备 / 时间正确，按返回键关闭 sheet 等同“稍后处理”且保留日志，再次重启选择“恢复内容”后写入磁盘并清理日志；真实软键盘弹出与状态栏布局正常。
    - 修复全部 P1 / P2 / P3 后重新用最新代码运行 `pnpm tauri android dev` 编译、安装并复测通过：旧 `config.json` 中的占位 `deviceName: "未知设备"` 启动后迁移为 `2407FRK8EC`，`deviceId` 与书库注册表保持不变；外部删除第 1 章后冲突条显示“文件已在外部删除”，点“覆盖磁盘”成功重建文件并写入本地内容；种子另一设备第 2 章恢复日志后提示来源“另一台电脑”与时间，点“稍后处理”并关闭标签后日志保留，重开再次提示，点“丢弃日志”清理日志且磁盘正文不变；种子另一设备第 5 章恢复日志后按 Android 返回键关闭提示等同“稍后处理”、日志保留，重开再次提示并可丢弃；真实按 HOME 退后台期间外部向第 3 章追加内容，回到应用后自动重载新内容且无冲突条；通过 WebView DevTools CDP 驱动真实组字管线（`Input.imeSetComposition` 输入 `tai`），组字期间外部修改第 4 章并触发前台重扫，未打断 / 替换 preedit，提交 `叹` 后进入外部修改冲突且恢复日志包含已提交正文，点“覆盖磁盘”保存本地正文且不写入外部内容、清理日志；损坏第 4 章恢复日志显示“读取恢复日志失败：unsupported format…原始文件已保留”，`chmod 500 recovery` 后编辑显示“写入恢复日志失败：Permission denied”，恢复权限保存时显示“清理恢复日志失败：Permission denied”，再次编辑保存成功后错误提示清除、日志清理；测试后已从备份还原设备书库。

## 问题与限制

1. **IME 逐项矩阵待补**：本轮已在 Android 真机用 WebView DevTools 驱动真实 composition 管线验证组字期间外部重载等待提交、不打断 preedit 并在提交后进入冲突 / 写恢复日志；系统中文输入法逐项矩阵（IME-07 / 08 / 09 / 10 / 15 等）仍按 `docs/design/ime-matrix.md` 安排人工回归。
2. **启动扫描范围**：启动时通过会话恢复重新打开标签后检查对应恢复日志，打开任意文档时也检查；未在启动时主动扫描不属于当前打开 / 恢复标签的孤立日志（例如会话记录丢失或文件已被外部删除且不再重开的日志）。这些日志仍保留在磁盘，后续可加启动扫描 / 清理入口。
3. **SAF 未接入**：当前 Android 仍使用应用私有目录；SAF 下的临时文档 + 替换 / 恢复日志兜底、不假设原子重命名与监听差异已写入 `docs/architecture/mobile.md`，但具体 SAF provider 读写尚未实现与真机验证。
4. **冲突合并未实现**：仍提供“覆盖磁盘 / 加载磁盘版本”两个出口，三路 / 自动合并留待后续。
5. **性能未测量**：按 ADR-0010 性能验证推迟；恢复日志防抖 400 ms、监听防抖 120 ms 与最大 1 s 出批仅按设计约束实现，未做性能基准。
6. **Windows / Linux 监听与菜单路径**：只在本机 macOS 编译测试；`notify` 跨平台 API 可编译到 Android，但 Windows / Linux 真机未走查。

## 复现

```bash
pnpm install
pnpm check
pnpm test:e2e
cargo check -p lore-app --lib --target aarch64-linux-android
# 真机走查（需解锁设备 / 连接设备）
pnpm dev
pnpm tauri android dev   # 需设置 ANDROID_HOME / NDK_HOME / JAVA_HOME 并连接设备
```

## 结论

数据安全三件套已实现并验证：保存同时校验 mtime 与哈希，覆盖可重建已删除文件；编辑防抖写恢复日志，打开 / 会话恢复时提示，稍后处理保留未决日志，只有丢弃或成功保存当前版本才清理；配置宽容迁移并保留身份 / 注册表；桌面 `notify` 监听与移动端前台重扫共用外部变化状态机，等待组字提交并抑制自身写入；失败向用户提示并降级。`pnpm check`（81 项 Rust / 245 项前端）、57 项 e2e 与 Android 目标 `cargo check` 通过；macOS 历史真机回归与修复后 Android 真机复测通过。剩余限制见上：IME 逐项矩阵、SAF provider、启动孤立日志扫描、冲突合并，以及性能与 Windows / Linux 未验证。
