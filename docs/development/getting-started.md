# 环境与上手

面向贡献者。环境版本按 `pnpm-workspace.yaml` 和 `Cargo.toml` 固定；升级依赖见 `docs/adr/0009-scaffold-toolchain.md` 的重评条件。

## 1. 环境要求

| 工具         | 版本                                 | 备注                                                                                                         |
| ------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Node.js      | 26 LTS（`>= 26.11.1`，本机 26.11.1） | `package.json` 的 `engines` 约束                                                                             |
| pnpm         | 12.30.1                              | 用 pnpm 官方安装方式，不依赖 Corepack；`packageManager` 会固定版本                                           |
| Rust         | 稳定版（`stable` 频道，当前 1.98.1） | `rust-toolchain.toml` 声明了 `rustfmt`、`clippy` 和 Android targets；`Cargo.toml` 的 `rust-version = 1.98.1` |
| Tauri 2 前置 | 见下                                 | 版本以 `Cargo.toml` / `package.json` 为准（Tauri 2.13.x）                                                    |

### macOS

- Xcode 及命令行工具（`xcode-select --install`）。
- 不需要额外安装 Tauri CLI：项目 devDependencies 里有 `@tauri-apps/cli`，用 `pnpm tauri ...`。

### Android

在 Android Studio 的 SDK Manager 里安装 Android SDK Platform、Platform-Tools、Build-Tools、NDK (Side by side) 和 Command-line Tools，然后配置环境变量（以 macOS、zsh 为例）：

```bash
export ANDROID_HOME="$HOME/Library/Android/sdk"
export NDK_HOME="$ANDROID_HOME/ndk/29.0.13599879"   # 改成 SDK Manager 里已安装的 NDK 版本
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"  # JDK 17+，本机为 21
export PATH="$ANDROID_HOME/platform-tools:$PATH"
```

- `NDK_HOME` 是 Tauri 的命令行期望的变量名（不是 `ANDROID_NDK_HOME`）。
- Rust Android targets 已由 `rust-toolchain.toml` 声明；如果缺失，执行 `rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android`。
- 真机开启开发者选项和 USB 调试，`adb devices` 能看到设备。
- Android 生成工程已随仓库提交（`apps/app/src-tauri/gen/android/`），无需先 init；只有该目录缺失时才运行 `pnpm --filter @loreapp/app tauri android init --ci`。

WebView 基线（ADR-0008）：Android System WebView 119+、macOS / iOS WKWebView 17.4+。真机验证时记录系统、WebView、输入法版本。

## 2. 安装依赖

```bash
pnpm install
```

pnpm 通过 `pnpm-workspace.yaml` 的 `catalog` 统一版本；`@codemirror/view` 用了 `overrides` 防止多实例。

### Git hooks

`pnpm install` 时根目录 `prepare` 脚本经 simple-git-hooks 安装两个 hook（配置在 `package.json` 的 `simple-git-hooks` 字段）：

- `pre-commit`：经 lint-staged 只检查暂存文件（配置在 `package.json` 的 `lint-staged` 字段）。lint-staged 会先 stash 未暂存改动、在暂存快照上执行任务再恢复，所以部分暂存文件也按即将提交的内容精确检查。任务：JS/TS/Vue 等跑 oxfmt + oxlint `--fix`（带 `--deny-warnings`，warning 也会让提交失败，见第 4 节），json/css/yaml/toml/md 等跑 oxfmt，暂存区含 `.rs` 时跑 `cargo fmt --all -- --check`（失败时先 `pnpm format:rust` 再重新暂存）。typecheck、测试、clippy、depcruise 等全量检查仍走 `pnpm check`，不进 pre-commit。注意 lint-staged 恢复未暂存改动时若与格式化区域重叠可能冲突，改动会保存在 backup stash 中，用 `git stash list` 找回。
- `commit-msg`：经 commitlint 校验（配置在 `package.json` 的 `commitlint` 字段，规则直接采用 `@commitlint/config-conventional` 预设）。要点：`<type>(<scope>)<!>: <subject>`，type 限 `build/chore/ci/docs/feat/fix/perf/refactor/revert/style/test`，scope 可选，header / 正文 / 页脚每行不超过 100 字符，正文与页脚前空行仅警告；subject 不得为空、以句号结尾，英文 subject 不得为句首大写式（中文主题不受 case 规则影响）；Merge / Revert / fixup 自动放行（commitlint 默认忽略）。

紧急绕过用 `git commit --no-verify`，不要常态化。

## 3. 运行

```bash
pnpm gen:fixtures          # 可选：生成 tmp/fixtures/dev-vault 和 perf-vault（不提交）
pnpm dev                   # 桌面端：Vite + Tauri 窗口，启动后在应用里选择 tmp/fixtures/dev-vault
pnpm dev:web               # 仅浏览器 Vite（没有 Tauri IPC，只能看界面，不能打开书库或加载 Mod）
pnpm dev:mods              # 另开终端：tsdown watch 重建 mods/*/dist，Vite 监听到后发 lore:mod-updated 热重载页面
pnpm build:mods            # 仅构建 mods/* 下的官方 Mod
pnpm tauri android dev     # Android 真机 / 模拟器
LORE_SAF_SPIKE=1 pnpm tauri android build --debug --apk --split-per-abi --target aarch64 --ci  # 独立 SAF 验证包
LORE_TEST_INSTALL_ID=r3pght1y6 pnpm tauri android build --debug --apk --split-per-abi --target aarch64 --ci  # 隔离调试包名（仅测试安装）
node apps/app/scripts/android-saf.mjs inspect  # 核对已授权测试树，先按验证记录设置 SAF_PATH 与隔离安装 ID
(cd apps/app/src-tauri/gen/android && LORE_SAF_SPIKE=1 ./gradlew :app:testArm64DebugUnitTest --tests app.lore.desktop.SafStreamTest)  # SAF 流与超时单测
```

`dev:web` / `build:web` 先运行 `build:mods`。桌面开发直接读取仓库 `mods/*` 的清单和入口，`pnpm dev:mods` 重建后触发 HMR。桌面打包与 Android 使用同一份内嵌表，直接用 Cargo 编译移动端或发布版前先执行 `pnpm build:mods`。旧 `bundled-mods/` 副本不参与分发。

第三方包放在应用数据目录 `installed-mods/<包名>/<版本>/`。macOS 的应用数据目录为 `~/Library/Application Support/app.lore.desktop/`，Android 使用应用私有目录。旧 `mods/` 目录原样保留。核对来源后，只将需要的第三方包复制到未占用的安装位置，另行保留个人数据。见 [ADR-0011](../adr/0011-mod-module-system.md)。

首次启动窗口是隐藏的，前端首帧渲染后通过 `@loreapp/host` 调用 show 显示（性能预算第 6 条）。

生成 Rust → TS 类型：类型在 `cargo test` 时通过 ts-rs 导出到 `packages/host/src/generated/`，不要手改；改完 Rust DTO 后跑一次 `cargo test -p lore-core -p lore-vault -p lore-app` 并提交生成文件。

## 4. 检查与测试

```bash
pnpm check          # format:check → lint → lint:deps → check:rust-deps → format:rust:check → test:rust → typecheck → test → lint:rust
pnpm format         # oxfmt 写入
pnpm lint           # oxlint，有 warning 即失败（--deny-warnings）
pnpm lint:deps      # dependency-cruiser 检查 TS / Vue 依赖解析和架构边界
pnpm typecheck      # vue-tsc / tsc（TypeScript 6.0.3，见 ADR-0009）
pnpm test           # Vitest，包含架构规则回归和包级集成测试
pnpm test apps/app/scripts/__tests__/dependency-cruiser.test.ts  # 单跑架构规则回归
pnpm test:e2e       # Playwright：用本机 Chrome + 模拟 Tauri IPC 跑界面流程（需已装 Google Chrome）
# 默认连接 http://localhost:1420；dev 服务已在别处运行或端口被占用时可指定：
LORE_E2E_BASE_URL=http://localhost:1421 pnpm test:e2e
pnpm test:rust      # cargo test --workspace（同时导出 ts-rs 类型）
pnpm format:rust    # cargo fmt --all
pnpm lint:rust      # cargo clippy --workspace --all-targets -- -D warnings
```

`pnpm lint:deps` 按[仓库依赖规则](../architecture/monorepo.md#依赖规则)检查源码，包含类型导入和 Vue 组件脚本。无法解析的导入、缺少 TypeScript 或 Vue 3 编译器都会让检查失败。用 `pnpm exec depcruise --info` 核对解析能力。每个 worktree 单独执行 `pnpm install --frozen-lockfile`，避免共用或复制含有跨目录链接的 `node_modules`。升级 Vue 时同步更新 catalog 里的 `@vue/compiler-sfc`。

修改依赖规则时，在[架构规则回归测试](../../apps/app/scripts/__tests__/dependency-cruiser.test.ts)中同步维护合法和违规导入。测试在临时项目中运行实际配置，断言目标已解析且命中相应规则，由 `pnpm check` 的 Vitest 步骤执行。

oxlint 的 warning 按失败处理：`pnpm lint` 和 pre-commit 里的 oxlint 都带 `--deny-warnings`。warning 的退出码本来是 0，不挡 `pnpm check` 也不挡提交，会一直攒着。规则不适用时就在该处 `oxlint-disable` 并写明原因，不要把整条规则关掉。

debug 构建（`pnpm dev`、`pnpm test:rust`）把第三方依赖以 opt-level 2 编译，见工作区 `Cargo.toml` 的 `[profile.dev.package."*"]`；本仓库的 crate 仍不优化。所以更新依赖或更换目标后的第一次构建要重编全部依赖，会慢几分钟。

## 5. 当前脚手架包含什么

- `apps/app`：Tauri 2 + Vue 3 + Vite 壳；命令包括 `scan_vault`、`open_file`（二进制帧，含 `kind`）、`save_file`（显式 `checked` / `overwrite` 与文件身份核对）、`mutate_vault`（`VaultMutation`：新建书 / 卷 / 章 / 目录 / 文档、导入、改名、改标题、删除、另存草稿、删除草稿）、`source_token`、`read_recovery` / `write_recovery` / `clear_recovery`、`pending_rename` / `reconcile_rename`、`list_drafts` / `inspect_draft`，以及 `list_mods` / `read_mod_file`（只读目录与入口校验，桌面打包和 Android 共用 `build.rs` 内嵌表）；CSP `script-src 'self' blob:`；`scripts/lore-mods-plugin.ts` 提供开发期 Mod 端点与 `lore:mod-updated` 热重载事件。
- `crates/lore-core` / `crates/lore-vault`：章节路径与编码规则、原子写与防覆盖新建、书库扫描（`.lore/book.json`、`正文/` 卷章、普通目录 / 文档树与扫描提示）、统一提交入口与来源确认、持久化改名计划、文件操作、TXT 拆章导入与单文件普通文档导入、独立恢复记录与草稿目录。
- `packages/host`：`HostBridge`，唯一引用 `@tauri-apps/*`；按书库绑定 `VaultStorage` 适配器（本地记录 / SAF 检查点）、`Request` / `Reply` 回执校验；生成类型在 `src/generated/`。
- `packages/editor-kernel`：`EditorCore`（单个 `EditorView` + 每文档一个 `EditorState`，实现 `EditorBackend`；章节语法装饰、组字冻结），导出 `CODEMIRROR_SHARED_MODULES`。
- `packages/ui`：PC 三栏 / 移动端页面栈外壳、侧栏书库树、普通目录 / 文档页面、状态栏、名称 / 删除 / 导入结果弹窗；`useWorkbench` 连接 Runtime 持有的工作台，`WorkbenchStore` 装配书库、刷新与会话模块，把内核快照绑定到 Vue（见[前端架构](../architecture/frontend.md#51-工作台的状态所有权)）；`runtime.ts` 创建 `EditorCore` 并 `attach` 给 `ctx.editor`，接收共享模块表后异步加载 Mod。
- `packages/kernel`：Cordis 封装、错误上报、共享模块表、脚本加载（Blob 执行、同步 factory、导出规范化）、热重载、原版模式，以及根服务 `ctx.slots` / `ctx.commands` / `ctx.documents` / `ctx.editor`。
- `packages/mod-api`：清单 / 整合包 / 面板 schema、公开 slot 声明、`defineMod`、`defineEvents`、命令契约、`documents` / `editor` 接口、`SlotsApi`。
- `packages/ui-slots` / `packages/ui-renderer-vue`：框架无关 slot 核心与 Vue 渲染 / 错误边界。
- `packages/mod-build`：tsdown 构建预设（注册脚本 + CJS 工厂、精确共享模块 external、子路径构建期报错、`keepNames`、sourcemap、`onlyImport`）。
- `mods/word-count`：官方 Mod `@loreapp/mod-word-count`，经 `ctx.documents` 读当前章字数，通过 `statusbar.items` 与 `app.panels` 注册字数状态项和面板。
- `mods/dialogue`：官方 Mod `@loreapp/mod-dialogue`（对话分色），经 `ctx.editor` 注册装饰来源和主题扩展，带一条切换命令。
- `scripts/gen-fixtures.mjs`：生成开发 / 性能测试书库。

普通文档当前先提供基础原文编辑（不渲染完整 Markdown 表格 / 列表等富文本块），与章节共用自动保存、冲突、编码确认与会话恢复。尚未实现：完整 Markdown 文档 WYSIWYG、Markdown 目录 / 导入为书、导出、全局目标选择器、虚拟列表、SQLite 索引与搜索、快照 / 高亮、冲突合并、默认启用的 SAF 移动端书库访问。

- Android 的 `pick_mobile_vault` 默认打开应用私有书库。SAF 调试包只接受 `LoreSAF-` 开头的专用目录。设置 `LORE_TEST_INSTALL_ID=<小写字母数字>` 会在默认或 SAF 包名后追加 `.test<ID>`，用于保留数据更新隔离验证安装；安装前务必用 `aapt dump badging` 核对包名，禁止覆盖正式包。两种构建共用 APK 输出路径，按[第四阶段验证记录](spikes/2026-12-26-android-saf-refactor.md)用系统选择器新建唯一的 `LoreSAF-D4-` 空测试树，配置 `ANDROID_SERIAL` 和 `SAF_PATH` 后运行脚本。仅限当前空树执行一次 `seed`。`inspect` 依赖初始目录结构，改名后请按新路径核对。写探针和撤权只接受本机 externalstorage provider 的 D4 测试树。撤权后可从欢迎页的“本机恢复中心”查看记录，另存时用第二个专用测试目录。完整备份回读、新建中断与未决操作核对见[第三阶段验证记录](spikes/2026-12-26-android-saf-recovery.md)；本轮回执与来源确认验证见[2026-12-27 记录](spikes/2026-12-27-data-safety-verification.md)。禁止复用历史测试树或在个人书库上做故障注入。边界见[移动端架构](../architecture/mobile.md)。

首轮输入法验证记录在 `docs/development/spikes/2026-12-23-ime.md`；性能预算验证推迟到性能优化完成后进行（[ADR-0010](../adr/0010-tauri2-fixed-and-perf-deferred.md)）。待写文档和计划中的能力不要当成已实现的行为。
