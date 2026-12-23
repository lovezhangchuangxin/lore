# 2026-12-23 退出前 flush 与保存失败保护

## 假设与通过标准

假设：关闭桌面窗口、桌面退出菜单 / 快捷键（macOS / Windows）、Android 书库根页返回退出应用前，都可以用 Tauri 2 窗口事件 / 宿主桥接先等待已提交的输入法文本同步到内核，再 flush 内核里的所有文档；失败时保留窗口和应用，并把原因与现有确认弹窗交给用户处理。

通过标准：

- 桌面关窗、桌面 Quit 与 Android 根页返回只在已提交文本同步且 `flushAll("exit")` 成功后真正关闭窗口 / 退出应用；
- flush 因保存失败、冲突或编码转换 / 放弃确认未决定而失败时留在应用内，显示含标签标题的原因，不绕过用户决定，也不丢内存里的修改；
- 重复关窗、重复 Quit、重复按 Android 返回只触发一次 flush 和一次最终关闭 / 退出；
- Android 返回键原有逐级逻辑（确认弹窗 → sheet → 章节 → 书 → 书库）不变；
- 组件卸载时清理窗口关闭、退出与返回键监听；
- `pnpm check` 与 `pnpm test:e2e` 通过。

## 环境

| 项          | 版本 / 说明                                                                        |
| ----------- | ---------------------------------------------------------------------------------- |
| 系统        | macOS 15.7.3，Apple Silicon                                                        |
| Node / pnpm | v26.11.1 / 12.30.1                                                                 |
| Rust        | rustc 1.98.1                                                                       |
| Tauri       | 2.13.1（`@tauri-apps/api` 2.13.0）                                                 |
| 浏览器测试  | Playwright 1.66.1，Chrome headless；Tauri IPC 与窗口 / 退出 / 返回事件用 mock 模拟 |

## 实现要点

- `DocumentsService.flushAll(purpose)` 区分“切换书库”和“退出”文案，并做多轮检查（最多 4 轮）：每轮先检查所有标签的 `pending`（编码转换确认、放弃确认），存在时直接拒绝，不替用户接受或放弃；再逐标签保存未落盘修改。保存期间其他标签或同一标签又有新编辑时，下一轮会再次写入，超过轮数则拒绝退出而不是返回成功。等待进行中的失败保存时不再自动重试写盘，交给用户决定。失败原因包含标签标题与实际保存错误（含冲突提示），并保留文档状态与本地修改。
- `@loreapp/editor-kernel` 的 `EditorCore` 增加 `flushPendingChanges()`：等待 `compositionend` 后的 rAF + setTimeout 延迟对账，再只把非组字状态下的当前正文同步给内核。组字中的 preedit 依旧不上报、不保存；`reportedText` 避免对账重复上报。
- `@loreapp/host` 增加 `onCloseRequested` / `destroyWindow` / `onQuitRequested`：
  - `onCloseRequested` 用 Tauri 2 `getCurrentWindow().onCloseRequested`，收到请求立即 `preventDefault()`，把是否关闭留给外壳在 flush 成功后调用 `destroyWindow()`（`getCurrentWindow().destroy()`）；因此处理期间窗口不会先被销毁，`destroy()` 也不会再次触发关闭请求。
  - 所有监听注册都包在异步错误处理中：纯浏览器环境里 `getCurrentWindow()` 同步抛错、IPC 拒绝或卸载清理拒绝都只告警，不冒泡成未处理异常；注册落定前卸载会立刻取消监听。
  - `capabilities/default.json` 补 `core:window:allow-destroy`；`onQuitRequested` 监听 Rust 发出的 `lore://quit-requested`。
- Rust 侧在 macOS 与 Windows 把默认菜单的预定义 Quit 项替换为自定义菜单项：校验首个子菜单最后一项是预定义项且标签符合平台默认 Quit（macOS `Quit ...`、Windows `&Exit`），结构不符时启动即 panic，避免 Tauri 升级后静默回退到绕过保存的原生项。macOS 保留原标签与 `CmdOrCtrl+Q`；Windows 保留 `&Exit` 且不额外添加快捷键。点击 / 快捷键发 `lore://quit-requested` 交给 WebView 走同一退出流程，避免原生 `terminate:` / `PostQuitMessage` 绕过保存。
- 界面 `createExitGate` 把 flush、失败原因处理和最终动作合并：进行中的关闭 / 退出请求共享同一个 Promise，只保存一次、只执行首个触发请求的最终动作（`destroyWindow` 或 `exitApp`）；失败后下一次触发重新尝试。回调抛错会被隔离。`useWorkbench` 在 `flushAll` 前等待 `editorCore.flushPendingChanges()`；桌面 `DesktopWorkbench` 在挂载时注册关闭 / 退出监听、卸载时清理；移动端根页返回复用同一个 `exitApp`。
- e2e mock 补齐事件回调注册表、`plugin:event|listen/unlisten`、`plugin:window|destroy` 计数、`plugin:app|exit` 计数，以及模拟窗口关闭 / Quit / Android 返回事件的测试夹具。

## 步骤与验证结果

### 静态检查与单元测试

`pnpm check` 退出码 0：

- dependency-cruiser 无依赖违规；fmt / oxlint / clippy / typecheck 通过；
- Vitest 21 文件 / 181 项通过（较上轮新增 12 项）；
- Rust 31 项通过，`cargo check --workspace` 与 `cargo check -p lore-app --target aarch64-linux-android` 通过。macOS 目标编译并覆盖菜单替换代码；Android 目标只编译移动端分支，不编译 macOS / Windows 菜单代码；本机没有 Windows Rust 目标，Windows 菜单分支仅按源码核对，未做编译或真机验证。

新增 / 补充单测覆盖：

- `createExitGate`（6 项）：成功 flush 后执行一次 finish；并发重复请求共享一次 flush 与首个最终动作（含先关窗后 Quit 时只执行先到的关窗）；flush 被拒绝时报告原因、不执行 finish，下一次可重试；flush 抛错与 finish 抛错分别上报且不误执行 finish；默认“退出应用失败”文案；回调抛错不导致 Promise reject。
- `HostBridge`（9 项）：关闭请求阻止默认关闭并转发、卸载后不再转发；注册落定前卸载关闭 / Quit 监听会立刻取消；`destroyWindow` 调用 Tauri destroy；Quit 监听与清理；`exitApp` 传退出码 0；纯浏览器无 Tauri 时同步抛错只告警；注册失败与清理拒绝均被捕获。
- `EditorCore`（14 项）：原有组字丢弃与切标签用例之外，覆盖仍组字时 flush 不保存 preedit、`compositionend` 后等待延迟对账再同步已提交文本。
- `DocumentsService`：`flushAll("exit")` 成功写盘；编码转换 / 放弃确认未决定时拒绝并保留 `pending`；保存冲突失败时带标签标题与原因拒绝且不丢本地编辑；已有保存失败标签时不重复写盘并拒绝；保存期间编辑其他标签或当前标签时下一轮补写；加入失败的进行中保存时不自动重试写盘；已回到已保存内容但仍有确认时提示“未完成的确认”。

### 端到端

`pnpm test:e2e` 25 项通过（原有 18 项全部不回退）：

| 场景                                                            | 结果                                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 桌面关窗前保存未落盘修改，重复触发两次 close-requested          | 只保存一次、只 destroy 一次，未调用 app exit                                                            |
| 桌面 Quit 前保存未落盘修改，重复触发两次 quit-requested         | 只保存一次、只 exit 一次，未 destroy 窗口                                                               |
| 关窗时保存冲突失败                                              | 显示“未能写入 / 已取消退出”错误横幅，窗口未销毁、文本保留；点“覆盖磁盘”解决后再次关窗成功，错误横幅清除 |
| 非 UTF-8 章节关窗触发编码转换确认                               | 显示原有确认弹窗与错误横幅，不写盘不关窗；“转换并保存”后再关窗才销毁                                    |
| Android 返回优先关闭目录 sheet 与编码转换确认弹窗               | 只关闭当前浮层 / 取消确认，不退出应用、不保存该章；原有逐级返回顺序不被跳过                             |
| Android 从章节页连续按返回（章节 → 书 → 书库 → 退出）并重复一次 | 在书库根页退出前保存，只保存一次、只退出一次                                                            |
| Android 返回退出时保存冲突失败                                  | 留在应用内并显示错误横幅，重新进入章节仍能看到未保存文本；覆盖磁盘后返回可退出                          |

退出相关 e2e 在触发窗口关闭 / 退出 / 返回前会先断言状态为“未保存”，避免 2 秒自动保存先完成导致测试虚假通过。

### 人工真机走查

- **macOS 15.7.3 真实桌面**：编辑后立即 `Cmd+W` 关窗、立即 `Cmd+Q` 退出，磁盘均写入新内容后窗口 / 应用退出；关窗时制造外部修改冲突，窗口保留并显示“有未保存的修改未能写入磁盘…已取消退出”，本地修改保留，点“覆盖磁盘”后再次关窗成功；GBK 章节关窗弹出编码转换确认且磁盘未变，点“转换并保存”后再次关窗成功转为 UTF-8 并包含修改。
- **Android 14 真机（Xiaomi 2407FRK8EC，百度输入法）**：输入“你好”后立即逐级返回至书库根页退出，退出前保存成功并回到桌面；退出时制造保存冲突，应用留在书库页并显示错误横幅，重进章节保留本地文本，点“覆盖磁盘”保存后再返回退出成功；GBK 章节根页返回退出被编码确认弹窗和错误横幅阻止，磁盘保持不变，“转换并保存”后再次返回退出成功。评审修改后重新构建安装最终 APK，再冒烟“组字提交后立即返回至根页退出”，保存成功并退出。
- **仍待核对**：Windows 真实关窗 / `Alt+F4` / File → Exit 未验证（本机没有 Windows 目标）；macOS Dock 右键退出、系统关机、强制杀进程仍可能绕过（见问题与限制）；输入法刚提交中文后立即关窗 / 按返回的专门时序目前由单测覆盖，发版前可按 [native-feel.md](../../design/native-feel.md) 与 [ime-matrix.md](../../design/ime-matrix.md) 一起补走查。

## 问题与限制

1. **macOS Dock 退出 / 系统关机 / 强制终止仍可能绕过**：自定义菜单项覆盖了应用菜单 Quit 和 Cmd+Q，窗口关闭按钮与“关闭窗口”菜单走关闭事件；Dock 右键退出直接调用 AppKit `terminate:`，不经过我们的菜单项，系统关机 / 强制杀进程也无法拦截。这些路径的兜底依赖后续恢复日志。
2. **Linux 默认菜单没有 Quit 项**：Linux 上只保护窗口关闭请求；默认菜单本身没有退出项，未来若加原生菜单退出需同样接入事件。Windows 的自定义 File → Exit 已按源码接入，但本环境未编译 / 运行验证。
3. **桌面 Quit 依赖 WebView 存活**：`lore://quit-requested` 只在 WebView 监听器已注册时起作用；WebView 崩溃、重载中、卡死或监听尚未注册时，⌘Q / 菜单退出没有反应，也没有 Rust 侧兜底退出；后续可加“前端就绪”握手与兜底 `app.exit`。若以后应用常驻（例如托盘），最后一个窗口销毁后没有 WebView 监听，也需要单独处理。
4. **慢保存期间不锁定编辑**：flush 期间界面仍可输入；多轮检查会继续保存新编辑，超过 4 轮则拒绝并提示后再试。flush 成功到 `destroyWindow` / `exitApp` 完成之间的极端输入窗口没有额外锁定。
5. **桌面外壳重挂时有短暂监听空档**：`app.root.wrapper` HOC 变化导致 `DesktopWorkbench` 卸载重挂时，旧监听已清理、新监听注册完成前存在极短的无保护间隙。
6. **退出失败需要再次触发**：因编码转换或放弃确认阻塞时，不替用户决定；错误横幅会带标签标题，但 Android 书库根页不提供直接跳转失败标签的入口，用户处理完弹窗或进入对应章节后需要再次关窗 / 按返回退出。
7. **共享退出闸门执行首个最终动作**：关窗进行中再按 Quit（或反向）共享同一次 flush 与先到的最终动作；若先到动作成功，最后一个窗口销毁时应用会随事件循环退出；若先到动作失败，后续触发需要重新发起退出。
8. **Android 返回键原有逻辑不变**：确认弹窗优先取消、面板 / 目录 sheet 先关闭、章节页先收键盘再逐级返回；只有到书库根页才触发退出 flush。

## 复现

```bash
pnpm install
pnpm check
pnpm test:e2e
pnpm dev                              # macOS：编辑后立即点关闭 / Cmd+Q
pnpm tauri android dev                # Android：编辑后返回至书库根页再按返回
```

## 结论

关闭窗口、桌面退出菜单 / 快捷键与 Android 根页返回现在的共同路径都是先等待已提交组字文本同步到内核，再 `flushAll("exit")`，成功才真正关闭 / 退出；失败、冲突与待确认事项会保留窗口 / 应用、保留本地修改并显示带标签标题的原因。重复触发由共享退出闸门去重，监听在卸载时清理，原有返回键层级和确认弹窗行为保持不变。自动化单测与 e2e 通过，macOS 与 Android 真机走查通过（Windows 与部分系统退出路径见限制）。
