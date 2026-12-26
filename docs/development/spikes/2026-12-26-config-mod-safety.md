# 应用配置和官方 Mod 的原件保护验证

## 假设与环境

如果只有能完整识别的配置才允许追加注册，异常时就不必依赖备份成功来保住原件。如果应用直接读取构建时的官方 Mod，更新和移除就无需判断用户目录里的文件能否删除。决策见 [ADR-0013](../../adr/0013-data-safety-recovery-watch-conflict.md)、[ADR-0011](../../adr/0011-mod-module-system.md) 和 [ADR-0015](../../adr/0015-pre-release-compatibility.md)。

基线为 `8559749`。环境为 Apple Silicon、macOS 15.7.3、Node 26.11.1、pnpm 12.30.1、Rust 1.98.1、Chrome 159.0.8154.108、Android NDK 28.2.13676358。复现程序、书库、应用数据和安装包样本均在独立临时目录。没有启动真实用户环境的应用或向设备安装 APK。

## 前后复现

在修改前用 `cargo build --locked --offline -p lore-vault -p lore-mods` 构建基线，使用 `rustc --edition=2024` 链接本次构建的 rlib，分别运行 `tmp/architecture-review-fdb01b2/repro/` 下的两份探针。修复后换空目录重跑。配置探针保持原样，另查原路径和备份。Mod 旧同步入口已移除，在临时副本中保留两个包的目录和相同的文件内容，改用 `OfficialMods::from_workspace`、`collect_mods` 与 `read_mod_file`。先验证原样本只有包名和版本时拒绝构建，再补全 `lore.mod` 和入口脚本，确认能加载官方脚本并提示旧目录。

| 场景                               | 基线                                     | 修复后                           |
| ---------------------------------- | ---------------------------------------- | -------------------------------- |
| 损坏配置，备份名可用               | 注册成功，原路径被改写，原字节只在备份中 | 拒绝注册，原位保留，不另建备份   |
| 损坏配置，10 个备份名均已占用      | 注册成功，目录中找不到原字节             | 拒绝注册，原件与 10 份备份均保留 |
| 字符串版本 `"future"`              | 注册成功，原字节丢失                     | 拒绝注册，原位保留               |
| 数字版本 `999`                     | 拒绝注册，原位保留                       | 同样保留，不采信其中的身份       |
| 官方 ID 下的 `notes/only-copy.txt` | 被删除，另一 ID 下的对照文件还在         | 两个文件均在，逐字节读回 `data`  |

## 文件系统回归

- `cargo test -p lore-vault config::tests` 覆盖并发首次注册、已有配置原样复用、追加 SAF 树、非法版本和字段、备份名耗尽、只读文件、链接、外部创建、删除及同时间戳改写。替换配置或改变注册路径后，核对普通文档草稿和正文原字节。恢复原配置后再次注册，读回原设备、书库 ID、草稿和回执。章节可带警告读取，临时身份不能认领或清理。
- `cargo test -p lore-app config_damage_never_renumbers_a_tree` 验证配置损坏或消失时不能重建 SAF 日志，恢复配置后仍能按原身份读回草稿。
- `cargo test -p lore-mods` 对照工作区读取和内嵌表序列化往返。覆盖更新、同版本重载、移除、注册表缺失或损坏、伪造标记、中断残留、只读旧目录、符号链接、外部改写和构建不完整。每次检查旧目录中的用户文件、第三方包、未决文件及独立数据。旧目录无法清理也不影响加载，因为没有运行时清理步骤。
- `pnpm test` 中的 `mod-build` 用例实际运行 tsdown。保留输出目录中的额外文件，拒绝链接到别处的目录、入口和 sourcemap。仓库中指定的常规构建输出仍会重新生成。

## 代码评审后的独立复测

评审时另外编译独立的 Rust 探针，并在临时目录用 tsdown 实际构建。修复后按新接口改动临时探针及预期断言，使用全新目录复测。原始评审的四种配置和两份笔记也再次核对。

| 评审反例                                                                                     | 修复前                              | 复测结果                                                                       |
| -------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------ |
| 本地路径末尾增加 `/.` 或 `/`、恢复缺少当前书库的旧配置、在大小写不敏感卷上仅留下 `Recovery/` | 生成新书库 ID，草稿列表为空且无警告 | 均拒绝注册并提示，未改动原配置或补建缺失配置。恢复完整配置后读回唯一草稿       |
| `build` 指向其他目录，构建目标为 `build/dist`                                                | 改写外部 `index.js`                 | 直接链接、上级链接均拒绝，外部内容不变                                         |
| 树 ID 为 `.`、`..`、`a/b`、`%ZZ`                                                             | 注册成功，恢复记录不接受            | 均在配置写入前拒绝。合法的 `%2F` 与 `%252F` 仍独立注册                         |
| 第三方包 2.0.0 入口为空、1.0.0 可读                                                          | 只列出 2.0.0，读取失败              | 提示跳过 2.0.0，读到 1.0.0。另用宿主单测验证清单无效时降级、加载失败时保留提示 |
| 删除工作区包清单后遗留 `dist/`                                                               | 无法生成官方表                      | 仍能生成包含正常包的表，残留文件原位保留                                       |
| 临时应用目录权限设为 `000`                                                                   | 列表整体失败                        | 提示读取错误，保留内嵌官方包，恢复权限后核对用户文件未变                       |

## 检查和构建

`pnpm check` 通过，含 390 个前端测试和 229 个 Rust 测试。与 Android 构建并行时，文件监听测试 `caps_debounce_wait_under_continuous_events` 曾一次超过 1.4 秒限制。单独重跑及后续全量检查通过，未调整阈值。`pnpm test:e2e` 通过 82 个用例，含注册降级、桌面和移动端旧目录提示、热重载、原版模式和 IME-12 模拟组字。`pnpm build`、桌面调试程序和两种 Android ARM64 配置均构建通过。

```sh
pnpm build
pnpm tauri build --debug --no-bundle --ci
export NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"
unset LORE_SAF_SPIKE
cargo check --locked -p lore-app --target aarch64-linux-android
pnpm tauri android build --debug --apk --split-per-abi --target aarch64 --ci
# 检查默认 APK 后再构建独立包，两次构建使用同一输出路径。
export LORE_SAF_SPIKE=1
cargo check --locked -p lore-app --target aarch64-linux-android
pnpm tauri android build --debug --apk --split-per-abi --target aarch64 --ci
(cd apps/app/src-tauri/gen/android && ./gradlew :app:testArm64DebugUnitTest --tests app.lore.desktop.SafStreamTest)
```

用 `aapt dump badging` 确认两个包分别为 `app.lore.desktop` 和 `app.lore.desktop.saf1226`，只有 `arm64-v8a`。检查 APK 条目，均无旧 `bundled-mods` 副本。两个原生库和桌面程序中，按 JSON 编码后的字数、对话分色脚本各出现一次。桌面与 Android 的内嵌表逐字节相同。仅独立包包含 `keep_local_archive` 命令，`SafStreamTest` 9 项通过。

## 限制

- 进程锁和提交前的原始字节检查不能封锁外部程序在最后一次检查与重命名之间的写入。如果配置和所有能表明旧注册存在的本机记录一起消失，无法区分首次启动。无法识别的配置需要核对原件或恢复可信备份。孤立的本地恢复目录会暂停所有新增本地注册，已有明确注册仍可用。
- 构建时检查从文件系统根到输出的所有目录，路径经过链接时须指定真实路径。检查后并发替换路径仍有竞争窗口。
- 应用数据中的旧 `mods/` 保留且不执行。需要的第三方包须经核对后放入 `installed-mods/<包名>/<版本>/`。本轮不自动迁移，也不回收旧目录空间。
- E2E 使用浏览器和模拟 IPC。未覆盖真实输入法、原生 WebView、设备 provider、断电或强停、签名发布包及其他操作系统。
