# ADR-0011: Mod 模块表、工厂脚本与传输层

## 背景

Tauri 2 WebView 需要在不使用 import map、本地 HTTP 服务或自定义协议的前提下，统一加载官方与第三方 Mod。

## 决定

- **共享模块表**：宿主直接持有真实模块对象并传入 Mod 工厂的 `require(specifier)`：`@loreapp/kernel` 提供 `cordis`、`@loreapp/mod-api`，`@loreapp/editor-kernel` 提供 `@codemirror/state|view|language`，`apps/app` 提供 `vue`；Kernel 构造时合并。清单以 `@loreapp/mod-build` 的 `SHARED_MODULES` 为准，只接受精确模块名，子路径导入构建期报错。
- **Mod 产物**：`@loreapp/mod-build` 把 TypeScript / ESM 源码编译为注册脚本 + CJS 工厂：

  ```js
  globalThis.__LORE_MOD_LOADER__.register({
    id: "@loreapp/mod-word-count",
    factory: (require) => {
      /* 共享模块 -> require("vue") 等；其余依赖已内联 */
      return module.exports;
    },
  });
  ```

  构建保持 `keepNames`、sourcemap 与 `onlyImport` 校验；应用不静态 import 任何 Mod。

- **Kernel 加载**：`loadModFromScript(id, source, options)` 串行执行脚本并捕获注册，用宿主模块表物化同步 factory，规范化默认导出，再走 `ctx.use()` / `fiber.settle()` / 卸载清理流程；错误归属到对应 Mod。支持 revision 热重载、原版模式挂起/恢复与加载期间的竞态清理。
- **传输层**：`ModScriptSource.read(revision)` 返回脚本文本，Kernel 用 Blob URL + 经典 `<script>` 执行。开发 / e2e 由 Vite 插件提供 `/mods/index.json` 与 `/mods/<id>/<version>/<path>`；Tauri 由 Rust `list_mods` / `read_mod_file` 读取应用数据 `mods/<包名>/<版本>/`。
- **官方 Mod 同步**：官方产物打包在 `apps/app/src-tauri/bundled-mods/`，`build.rs` 同时生成内嵌表供 Android 等无文件系统资源目录的壳使用。Rust 把官方 Mod 同步到应用数据并写入 `mods/.official.json`，清理旧官方版本；同一 id 只保留最高 semver。第三方 Mod 使用同一目录布局、产物格式与加载器，仅 `official` 标记、来源和原版模式行为不同。
- **开发热重载**：tsdown watch 重建 `dist/`，Vite 插件去抖后原子同步 `bundled-mods/` 并发送 `lore:mod-updated`，页面调用 `kernel.reloadMod(id)`。`src-tauri/.taurignore` 忽略生成目录，debug 构建优先读取源码树副本，避免 Tauri dev 重启。
- **CSP**：桌面的 `csp` 与 `devCsp` 使用 `script-src 'self' blob:`；不再需要内联 import map 或 script hash。Blob 执行前剥离 `sourceMappingURL` 并加 `sourceURL=lore-mod/<id>.js`。
- **原版模式**：`setVanilla(true)` 保留官方 Mod、挂起非官方 Mod；退出时按原 source 重新读取并恢复。

## 参考

- [ADR-0008](0008-cordis-integration.md)、[architecture/mod-system.md](../architecture/mod-system.md)
- [2026-12-23-mod-loader.md](../development/spikes/2026-12-23-mod-loader.md)
