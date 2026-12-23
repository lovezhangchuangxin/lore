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

## 3. 运行

```bash
pnpm gen:fixtures          # 可选：生成 tmp/fixtures/dev-vault 和 perf-vault（不提交）
pnpm dev                   # 桌面端：Vite + Tauri 窗口，启动后在应用里选择 tmp/fixtures/dev-vault
pnpm dev:web               # 仅浏览器 Vite（没有 Tauri IPC，只能看界面，不能打开书库）
pnpm tauri android dev     # Android 真机 / 模拟器
```

首次启动窗口是隐藏的，前端首帧渲染后通过 `@loreapp/host` 调用 show 显示（性能预算第 6 条）。

生成 Rust → TS 类型：类型在 `cargo test` 时通过 ts-rs 导出到 `packages/host/src/generated/`，不要手改；改完 Rust DTO 后跑一次 `cargo test -p lore-core -p lore-vault -p lore-app` 并提交生成文件。

## 4. 检查与测试

```bash
pnpm check          # format:check → lint → lint:deps → check:rust-deps → format:rust:check → test:rust → typecheck → test → lint:rust
pnpm format         # oxfmt 写入
pnpm lint           # oxlint
pnpm lint:deps      # dependency-cruiser（host 独占 Tauri；editor-kernel / ui-slots / mod-api / kernel / 官方 Mod 的依赖边界）
pnpm typecheck      # vue-tsc / tsc（TypeScript 6.0.3，见 ADR-0009）
pnpm test           # Vitest（packages/*、mods/*、apps/* 下的 src/**/*.test.ts）
pnpm test:e2e       # Playwright：用本机 Chrome + 模拟 Tauri IPC 跑界面流程（需已装 Google Chrome）
pnpm test:rust      # cargo test --workspace（同时导出 ts-rs 类型）
pnpm format:rust    # cargo fmt --all
pnpm lint:rust      # cargo clippy --workspace --all-targets -- -D warnings
```

## 5. 当前脚手架包含什么

- `apps/app`：Tauri 2 + Vue 3 + Vite 应用壳；窗口、命令声明、capabilities。命令：`scan_vault`、`open_chapter`（二进制帧：4 字节小端头长度 + JSON 头 + UTF-8 正文）、`save_chapter`（同目录临时文件 + 原子重命名，校验 mtime）。
- `crates/lore-core`：章节路径规则、自然排序、编码探测与换行统一、原子写；`OpenChapterMeta`、`SaveResult`、`NewlineKind` 的 ts-rs 类型。
- `crates/lore-vault`：扫描顶层书目录（`.lore/book.json`）、`正文/` 下的章与卷。
- `packages/host`：`HostBridge`，唯一引用 `@tauri-apps/*` 的包；生成类型在 `src/generated/`。
- `packages/editor-kernel`：CM6 `EditorView` 封装，章节写作视图最小配置（章节语法装饰、组字期间冻结装饰、纯 TS 不依赖 Vue）。
- `packages/ui`：Vue 界面层与外壳装配：共享 `useWorkbench` 状态、PC 三栏外壳、移动端页面栈外壳（书库书架 → 书页面 → 章节页，右上角切换写作 / 阅读）、侧栏 / 标签页、状态栏、编码转换提示、自动保存 2 秒；`runtime.ts` 负责创建 Kernel 并装载内置官方 Mod。
- `packages/kernel`：Cordis 4 封装：错误上报、Mod 加载（组件 / URL）、热重载、原版模式、`ctx.slots` 服务与注册方归属。
- `packages/mod-api`：Mod 清单 / 整合包 / 面板元数据 Zod schema、公开 slot 声明、`defineMod`、`SlotsApi` 类型。
- `packages/ui-slots`：框架无关的 slot 核心（single / list / keyed / chain / hoc、不可变快照）。
- `packages/ui-renderer-vue`：slot 的 Vue 渲染层与条目错误边界。
- `packages/mod-build`：tsdown Mod 构建预设（共享模块 external、`keepNames`、sourcemap、`onlyImport` 产物校验）。
- `mods/word-count`：首个官方 Mod `@loreapp/mod-word-count`，通过 `statusbar.items` 与 `app.panels` 注册字数状态项和面板；当前由应用静态装配，动态加载待 Tauri 壳接入。
- `scripts/gen-fixtures.mjs`：固定测试数据 ① 2 万字单章 ② 5 万字单章 ③ 500 章 / 150 万字 ④ 2000 章目录，以及小型 `dev-vault`。

尚未实现（不要当成已有行为）：Tauri 壳里的 import map / 共享模块与动态 Mod 加载、`defineEvents` / 监听器异常隔离、编辑器扩展 API；普通文档视图与普通目录 UI、虚拟列表（当前只是超过 100 章的书默认折叠）、SQLite 索引与搜索、快照 / 高亮 / 恢复日志、SAF 移动端书库访问。

- Android 文件夹选择（开发期临时方案）：`tauri-plugin-dialog` 移动端不支持目录选择，`HostBridge` 捕获 `Folder picker is not implemented on mobile` 后改用 `dev_vault_dir` 返回的应用私有目录 `/data/user/0/app.lore.desktop/vault`。调试 APK 可用 `adb shell "run-as app.lore.desktop sh -c '...'"` 写入测试书库；正式方案是 SAF，见 `docs/architecture/mobile.md`（待写）。

首轮输入法验证记录在 `docs/development/spikes/2026-12-23-ime.md`；性能预算验证推迟到性能优化完成后进行（[ADR-0010](../adr/0010-tauri2-fixed-and-perf-deferred.md)）。待写文档和计划中的能力不要当成已实现的行为。
