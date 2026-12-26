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
- **传输层**：`ModScriptSource.read(revision)` 返回脚本文本，Kernel 用 Blob URL + 经典 `<script>` 执行。浏览器测试由 Vite 插件提供资源。Tauri 通过 `list_mods` 和 `read_mod_file` 读取清单及其入口，读取时绑定列表中的来源、ID 和版本，禁止跨来源回退。
- **官方 Mod 分发**：桌面和移动端随应用内嵌官方包的清单和注册脚本，随应用更新或移除。官方身份来自构建输入。第三方安装目录为应用数据下的 `installed-mods/<包名>/<版本>/`，同 ID 官方优先，第三方按 semver 降序选取入口可读取且清单通过校验的首个版本。应用数据目录不可用时仍加载官方包并提示。两者共用产物格式和加载器。读取过程不写磁盘。旧混合目录 `mods/` 可能含个人数据或已退役脚本，原位保留并提示人工核对，禁止据其注册表授予官方身份或执行清理。
- **开发热重载**：桌面开发时直接从仓库 `mods/*` 读取相同的构建输入。无清单的残留目录不参与构建。构建写入前逐层检查输出路径，禁止经由链接改写其他文件。tsdown watch 重建入口，Vite 插件去抖后发送 `lore:mod-updated`，页面调用 `kernel.reloadMod(id)`。
- **CSP**：桌面的 `csp` 与 `devCsp` 使用 `script-src 'self' blob:`；不再需要内联 import map 或 script hash。Blob 执行前剥离 `sourceMappingURL` 并加 `sourceURL=lore-mod/<id>.js`。
- **原版模式**：`setVanilla(true)` 保留官方 Mod、挂起非官方 Mod；退出时按原 source 重新读取并恢复。

## 参考

- [ADR-0008](0008-cordis-integration.md)、[architecture/mod-system.md](../architecture/mod-system.md)
- [2026-12-23-mod-loader.md](../development/spikes/2026-12-23-mod-loader.md)
