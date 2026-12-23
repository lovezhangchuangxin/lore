# 2026-12-23 Mod 共享模块表与动态加载验证

## 假设与通过标准

宿主提供共享模块对象表，Mod 产物为 `globalThis.__LORE_MOD_LOADER__.register({ id, factory })` 注册脚本 + CJS 工厂；Kernel 用 Blob 经典脚本执行，官方与第三方 Mod 共用格式、加载器与 CSP。

通过标准：

- `@loreapp/mod-word-count` 从构建产物动态加载，应用包无静态 Mod 代码；
- 共享模块表覆盖 `SHARED_MODULES`，共享模块子路径在构建期报错；
- e2e 覆盖动态加载、热重载、第三方 Mod 与原版模式；
- macOS `pnpm dev` 改 `mods/*/dist` 后真实 HMR 热重载，不重启 Tauri 应用；
- Android WebView 119+ 的 debug APK 能同步并加载官方 Mod；
- `pnpm check` 通过。

## 环境

| 项           | 版本 / 说明                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------- |
| 系统         | macOS 15.7.3，Apple Silicon                                                                   |
| Node / pnpm  | v26.11.1 / 12.30.1                                                                            |
| Rust / Tauri | Rust stable 1.98.1；Tauri 2.13.1（`tauri-build` 2.8.1）                                       |
| 浏览器测试   | Playwright 1.66.1，Chrome headless                                                            |
| Android      | Android 16 模拟器 `Medium_Phone_API_36.0`，System WebView `133.0.6943.137`；NDK 29.0.13599879 |

## 验证结果

### 静态检查与单元测试

`pnpm check` 通过：dependency-cruiser 84 模块 / 148 依赖无违规；Vitest 11 文件 / 69 项通过；Rust 30 项通过（`lore-app` 8、`lore-core` 15、`lore-vault` 7）；fmt / lint / clippy / typecheck 通过。

覆盖重点：脚本加载与共享模块表、重叠加载 facade 清理、同步 factory、类实例导出、原版模式竞态、dispose 竞态、官方注册表与旧版本清理、多版本 semver 选择、`.official` 伪造忽略、损坏条目跳过、符号链接逃逸、Mod 构建精确 external 与子路径拒绝、Vite Mod 端点路径保护、`loadHostModSources` 去重。

### 构建与 e2e

- `pnpm build:mods` 产出 `mods/word-count/dist/index.js`（2.51 kB）与 `.map`：外层为 `__LORE_MOD_LOADER__.register`，共享模块编译为 `require("vue")` / `require("@loreapp/mod-api")`。
- `pnpm build` 的 `dist/assets/*.js` 不含 `当前章节字数` 或 `@loreapp/mod-word-count` 静态代码。
- `pnpm test:e2e` 7 项通过：官方 Mod 动态加载、热重载后仅一份注册且面板更新、模拟安装的第三方 Mod 走同一读取链路并在原版模式挂起/恢复、移动端外壳；mock 校验脚本内容类型。

### macOS 真实热重载

`pnpm dev`：

- 官方 Mod 同步到 `~/Library/Application Support/app.lore.desktop/mods/@loreapp/mod-word-count/0.1.0/`，`mods/.official.json` 记录 `{"@loreapp/mod-word-count":"0.1.0"}`；状态栏显示 `目标 · 未打开章节`，右侧出现“字数”面板。
- 修改 `mods/word-count/dist/index.js`（`目标 · ` → `目标H · `）后：dev 日志无新增 `Compiling` / `Running` / `Rebuilding application`；`target/debug/bundled-mods` 保持旧内容，源码树与应用数据副本更新；窗口状态栏无需重启即变为 `目标H · 未打开章节`。重新构建后恢复。
- `pnpm --filter @loreapp/app tauri build --debug --ci --bundles app` 产物位于 `Contents/Resources/bundled-mods/word-count/`，与 Rust 资源查找路径一致；未单独启动该 debug `.app`。

### Android 模拟器

- debug APK 构建并安装；`run-as` 查看 `mods/`：包含 `mods/.official.json` 与 `mods/@loreapp/mod-word-count/0.1.0/{package.json,dist/index.js,dist/index.js.map}`，无包内 `.official`。
- 应用私有 `vault/` 写入测试书与章节后，进入章节页：状态栏显示 `目标 · 12 字`，辅助面板显示 `当前章节字数 12`。Blob 脚本、CSP 与共享 Vue 实例在 Android WebView 133 正常。

## 问题与限制

- Blob 执行前剥离 `sourceMappingURL`，调试映射后续再接。
- Android 无文件系统资源目录（`resource_dir()` 返回 `asset://localhost/`），官方 Mod 通过 `build.rs` 内嵌表同步；官方 Mod 变更需重编译 Rust，且同一内容同时存在于 APK assets。
- `bundled-mods/` 由 `dev:web` / `build:web` 生成；直接 `cargo build` / `cargo test` 不保证其有内容。
- 未验证：release APK / AAB、真实 Android 设备、WebView 119、Android 热重载、macOS 原生目录选择器；`@codemirror/*` 共享模块仅验证表键覆盖，尚无 Mod 实际 `require`。

## 复现

```bash
pnpm install
pnpm check
pnpm test:e2e
pnpm dev                       # 另开终端 pnpm dev:mods 可配合改源码热重载
NDK_HOME="$ANDROID_HOME/ndk/29.0.13599879" pnpm --filter @loreapp/app tauri android build --debug --apk --target aarch64 --ci
adb install -r apps/app/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

## 结论

动态 Mod 加载、共享模块表、真实 HMR 热重载、原版模式与官方身份 / 版本管理在 macOS WKWebView 与 Android WebView 133 验证通过。
