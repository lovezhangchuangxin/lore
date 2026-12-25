# ADR-0012: 内核服务划分 —— `documents` / `editor` 与编辑器后端

## 背景

- 标签、脏状态、自动保存、编码转换确认和冲突处理都写在界面层：`@loreapp/ui` 的 `useWorkbench` 是一个 650 行的 Vue composable。Mod 读不到文档，字数 Mod 的数字是外壳当 slot 属性传进去的；后续的新建、恢复日志、快照、文档视图都要改这段逻辑。
- `ChapterEditor.vue` 直接创建 `EditorView`，并带 `:key="tab.id"`，每次切标签都销毁重建，撤销历史和滚动位置丢失（违反 EP-25）；Mod 没有扩展编辑器的入口。
- 保存冲突后“重试”仍带着旧的 mtime，必然再次冲突，唯一出口是放弃本地修改。
- 依赖规则（[monorepo.md](../architecture/monorepo.md)）：`kernel` 不引用 host / ui / Vue，`editor-kernel` 不依赖 Vue / host / Cordis，官方 Mod 只用 `mod-api` 和共享模块。CodeMirror 的 `@codemirror/state|view` 已在共享模块表里（ADR-0011）。

## 决定

### 1. `documents` 是内核服务，界面只做绑定

- `@loreapp/kernel` 提供 `DocumentsService`，与 `slots` / `commands` 一样挂在根上下文。它持有打开文档的全部状态（内容、已保存内容、mtime、编码、定时器、保存状态、待用户决定的事项），不依赖 Vue 和 DOM。
- 文件读写通过注入的 `DocumentStore`（`open` / `save`，以及可选的恢复日志 `readRecovery` / `writeRecovery` / `clearRecovery`）完成，由界面层用 `@loreapp/host` 适配；kernel 不引用 host。`save` 同时携带 `expectedMtimeMs` 与 `expectedHash`，`null` 表示不核对磁盘修改并覆盖写入。
- 对外发布**不可变快照**（标签状态数组、当前标签、版本号），标签状态含恢复提示；界面的 `useWorkbench` 只保留书库级状态，并对快照做 Vue 绑定。
- Mod 面向 `DocumentsApi`：`events`、`snapshot()`、`getText()`、`getKind()`、`getActiveId()`、`open()`、`activate()`、`close()`、`save(id, { overwrite? })`、`retry()`、`reload()`、`acceptNormalization()`、`discardAndClose()`、`cancelPending()`、`restoreRecovery()`、`discardRecovery()`、`dismissRecovery()`、`applyExternalChanges()`。事件为 `open` / `activate` / `change`（打字触发的状态同步按 150 ms 节流，保存和重载后立即发出，带状态）/ `save` / `close` / `reload`，经 Service 属性 `ctx.documents.events` 暴露，监听器归属调用方 Mod 的 fiber。离开书库时对每个文档发 `close`、最后发 `activate(null)`，编辑器后端和 Mod 据此丢弃每文档状态；后端收到的 `open` 总是指刚从磁盘读入的内容。
- `open()` 的并发语义：不同路径各开一个标签，标签按请求顺序排列，与文件读回的先后无关；只有“哪个标签在前”取最后一次要求激活的请求，失败的请求不算。同一路径还在读取时的重复调用与它合并。`activate: false` 在后台打开；会话恢复用它并行打开，结束时才激活上次的当前标签，恢复期间用户点开了别的就保留用户的选择。
- 需要用户决定的事（编码转换确认、放弃未保存修改）是文档状态上的 `pending`，由两个外壳渲染并回调 `acceptNormalization` / `discardAndClose` / `cancelPending`；界面不再自己保存这些状态。两种确认里都有“不保存并关闭”：此时磁盘上的文件没有被写过，关闭只丢掉内存里的修改，所以按钮放在一边并写明后果。
- `flushAll(purpose)` 在离开书库、关闭窗口或退出应用前保存所有未保存修改：多轮检查以覆盖保存期间其他标签的新编辑；遇到 `pending` 时不替用户决定，保存失败时不丢修改，都返回含标签标题的原因由外壳留在应用内展示。外壳在 flush 前先让编辑器后端等待刚提交的组字文本同步到内核（`flushPendingChanges`）。桌面关闭窗口、桌面退出和 Android 根页返回共用同一个退出闸门：只有 flush 成功才 `destroy()` 窗口或退出应用，进行中的重复触发共享一次 flush 和首个触发的最终动作（关闭窗口或退出应用）。桌面关闭请求经 `@loreapp/host` 拦截并 `preventDefault`；macOS / Windows 默认菜单的退出项改为事件进入同一流程，避免原生 `terminate:` / `PostQuitMessage` 绕过保存。

### 2. 生命周期与异步结果归属

- `WorkbenchStore` 是 Runtime 惰性创建、跨 Vue 外壳组件重挂载保留的书库会话对象；其 detached effect scope、文档订阅、宿主监听和前台监听由异步、幂等的 `dispose()` 对称释放。文件监听 start / stop 串行化；Runtime 替换时新 Workbench 等待旧 Workbench、编辑器视图和 Kernel 完成释放，避免旧 watcher 的延迟 stop 关闭新 Runtime 的监听。组件级监听仍由 Vue 组件 scope 管理；设备排版偏好归 Runtime 并在提交时直接调用 EditorCore，不挂在章节组件的 watcher 上。
- 文档读取登记一个可取消请求；close / detach 后旧结果不能插入标签。会话恢复以 session epoch 判断是否仍属于当前书库。激活意图在已激活标签上重复选择时也会推进，阻止较早的异步打开抢占焦点。
- 保存显式保留正在写入的文本快照。保存中继续编辑（包括撤回至旧磁盘正文）仍视为待写入；完成后以实际写入快照更新磁盘基线，再处理较新的正文。外部读取只可应用于它读取时的磁盘基线未被本地成功保存推进的文档。
- 恢复日志按 DocumentStore 与相对路径串行执行，不同书库之间互不阻塞。旧文档的 clear 在执行前检查同路径新文档；新文档已脏时跳过旧 clear。clear 已进入宿主后才产生的新编辑，在 clear 完成后补写恢复日志；成功保存当前正文仍会排队清理。
- Kernel 销毁与 Mod Fiber settle 并发时，迟到的 Fiber 会在登记为 active 前释放；加载 Promise 以 disposed 错误结束，不会把资源挂到已销毁的 Runtime。

### 2. `editor` 是薄服务，CodeMirror 留在 `editor-kernel`

- `@loreapp/mod-api` 定义 `EditorApi`（给 Mod）和 `EditorBackend`（给宿主），只用 `import type` 引用 `@codemirror/state` / `view`。
- `@loreapp/editor-kernel` 的 `EditorCore` 实现 `EditorBackend`：一个视图、每文档一个 `EditorState`、一个所有文档共用的 `Compartment` 放 Mod 扩展。它不依赖 Cordis。
- `@loreapp/kernel` 的 `EditorService` 把 Mod 的注册转给后端：注册挂在调用方 fiber 的 effect 上，卸载、热重载、原版模式挂起时自动撤销；监听 `documents` 的 `open` / `activate` / `close` / `reload` 驱动后端。界面层在装配运行时就 `attach` 后端（早于 Mod 加载）；后端尚未挂载时的注册先记下，挂载时一次转发。扩展由后端逐条校验，加载不了的按归属 Mod 上报并丢弃，不影响该 Mod 的其他注册和之后打开的文档；同一视图类型下组合后的扩展集也校验（例如同一个 `Compartment` 出现两次），组合非法时丢弃最新的那条并按归属上报。
- `EditorApi`：`events`（`activate` / `selection`）、`registerExtension(ext, { kind? })`、`registerDecoration(provider, { order?, kind? })`、`invalidateDecorations()`、`getActiveDocumentId()`、`getSelection()`、`dispatch(spec)`、`scrollTo()`、`focus()`。`kind`（`chapter` / `document`）让章节写作视图和普通文档视图分开配置，注册时可以只作用于其中一种。

### 3. 单视图 + 每文档 `EditorState`

- `EditorCore` 只持有一个 `EditorView`；每个打开的文档保留自己的 `EditorState`，撤销历史是 state 字段，所以随文档保留。
- 切走时保存 `scrollSnapshot()` 和精确像素偏移，切回后先用快照定位；只有视口尺寸未变化且排版版本号未变化时在下一帧恢复精确偏移，旋转、键盘尺寸变化或排版实际应用后以快照按行定位；排版版本号在 CSS 变量写入视图时递增，组字期间被延后的修改不会提前标记。视图有焦点或正在组字时切标签销毁重建视图，否则用 `view.setState()`：CodeMirror 6.44.4 的 `setState` 对进行中的组字没有保护，且 Android / 百度输入法会把未提交的拼音留在 WebView 的 `InputConnection` 里而不发 DOM 组字事件，重建视图才能拿到干净的输入连接（首轮 IME-10 与真机回归验证通过）。
- 首次显示或重新挂载的文档没有滚动快照：新视图从顶部开始，长章节若光标在视口外，把光标移到首个正文行，保证首次打开时光标可见、可直接输入。
- 组字用 `compositionstart` / `compositionend` 跟踪；组字中的 preedit 不向内核上报。失焦、切标签、关闭章节、进入阅读模式或卸载时丢弃未提交的 preedit 并恢复组字前状态，重建成干净视图后不保存任何半截拼音。`compositionend` 后在下一帧才到内核的已提交文本，会在退出 flush 前由 `flushPendingChanges()` 等待同步；组字中的 preedit 仍不上报也不保存。

### 4. 装饰聚合

- 章节语法插件泛化为一个聚合 ViewPlugin：按 `order` 依次调用所有装饰来源（只对可见行），合并成一份 `DecorationSet`。章节语法是第一个内置来源。
- 组字期间只把已有装饰映射过变更、不重建，`compositionend` 后强制重建；这条逻辑保持不变，是 CodeMirror 源码校验的方式（装饰偏移过期会让组字文本与文档对不上）。
- 某个来源抛错或返回不合法的值时跳过它并按归属 Mod 上报（同一文档上的同一失败只报一次），不影响其他来源和宿主流程；不合法的值包括不是宿主 CodeMirror 的 `Decoration` 和超出文档范围的范围。CodeMirror 会停用抛错的插件，聚合插件因此对每个来源单独隔离。依赖外部状态的装饰由 Mod 调用 `invalidateDecorations()` 触发重建。

### 5. 公开 slot 只传身份

`statusbar.items` 和 `app.panels` 的属性只保留 `shell` 和 `tabId`；字数、保存状态等文档数据由 Mod 通过 `ctx.documents` 读取。在冻结契约前去掉外壳直传数据的做法，避免两套数据通路。

### 6. 保存冲突的两个出口

Rust `save_file` 的 `expected_mtime_ms` 改为可选：`None` 表示跳过磁盘校验并覆盖写（父目录存在时可重建被外部删除的文件）。冲突后界面提供“覆盖磁盘（保留本地）”和“加载磁盘版本”，“合并”留到冲突处理完整实现时。冲突判定同时比对 mtime 与内容哈希（`expected_hash` 可选）；恢复日志与文件监听已由 ADR-0013 接入，详见 `architecture/rust-core.md`。

## 理由

- 文档生命周期是后面所有功能的地基：先抽成服务再叠功能，比叠完再抽便宜，也让 Mod 能读到文档。
- 异步文件读写按具体 store、文档实例与磁盘基线校验；比全局取消令牌或多套状态机更直接，也覆盖书库切换和同路径关闭重开。
- kernel 不碰 CodeMirror、`editor-kernel` 不碰 Cordis，两个包各自可单测，边界由 dependency-cruiser 强制。
- 每文档一个 `EditorState` 是性能预算里写明的设计（“只保留已打开标签的 EditorState”），单视图切换比每个标签一个隐藏视图更省 DOM，也避开多个 contenteditable 带来的焦点和输入法问题。
- 装饰聚合复用已验证的组字冻结逻辑，Mod 装饰自动获得同样的保护（IME-12）。

## 后果

- 好处：切标签保留撤销记录和滚动位置；冲突不再只有放弃；Mod 可以读取文档、扩展编辑器；会话恢复有了唯一的落点。
- 代价：`useWorkbench` 与编辑器挂载组件需要重写；`EditorApi` 一旦有第三方 Mod 使用就难以改动；`setState` 会重建所有 ViewPlugin，插件不能在实例上保存需要跨标签保留的状态。

## 备选方案与否决理由

| 方案                                         | 否决理由                                                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 每个标签一个 `EditorView`，隐藏非当前视图    | 多个 contenteditable 带来焦点和输入法风险；`display: none` 会丢滚动位置，仍要手动恢复；DOM 和内存成倍增加 |
| `kernel` 直接依赖 `@codemirror/*` 并创建视图 | kernel 变成依赖 DOM，无法保持“只管生命周期和状态”                                                         |
| `editor-kernel` 直接做成 Cordis `Service`    | 违反“`editor-kernel` 只用 CodeMirror 与 `mod-api` 类型”的依赖规则，渲染层无法替换                         |
| 继续由外壳通过 slot 属性传文档数据           | 契约里出现两套数据通路，Mod 无法订阅变化，后续难以收回                                                    |
| 组字中切标签先 blur 强制提交组字             | 行为随平台和输入法而异；丢弃未提交 preedit 并销毁重建是已在真机验证过的路径                               |

## 重评触发条件

- CodeMirror 提供带组字保护的视图切换，或 `setState` 的插件重建成为可度量的性能问题。
- 出现多个编辑器同时可见的布局（分屏、对照预览），单视图模型不再够用。
- 普通文档视图接入时发现 `kind` 过滤不足以隔离两套配置。
- 自动化网关（ADR-0005）要求 `documents` 提供事务级接口。

## 参考

- [ADR-0008](0008-cordis-integration.md)、[ADR-0011](0011-mod-module-system.md)、[ADR-0010](0010-tauri2-fixed-and-perf-deferred.md)
- [architecture/mod-system.md](../architecture/mod-system.md)、[architecture/frontend.md](../architecture/frontend.md)、[architecture/monorepo.md](../architecture/monorepo.md)
- [design/editor-parity.md](../design/editor-parity.md)、[design/ime-matrix.md](../design/ime-matrix.md)
