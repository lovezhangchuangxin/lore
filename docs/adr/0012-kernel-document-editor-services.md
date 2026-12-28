# ADR-0012: 内核服务划分 —— `documents` / `editor` 与编辑器后端

## 背景

最初的工作台把标签、保存和冲突处理放在一个 Vue 组件逻辑里。切标签会销毁编辑器状态，Mod 依赖界面传入字数，保存冲突也只有放弃修改这一条出路。需要让界面和 Mod 共用一份文档状态，并保留各文档的编辑历史。

- 依赖规则（[monorepo.md](../architecture/monorepo.md)）：`kernel` 不引用 host / ui / Vue，`editor-kernel` 不依赖 Vue / host / Cordis，官方 Mod 只用 `mod-api` 和共享模块。CodeMirror 的 `@codemirror/state|view` 已在共享模块表里（ADR-0011）。

## 决定

### 1. `documents` 是内核服务，界面只做绑定

- `@loreapp/kernel` 提供 `DocumentsService`，与 `slots` / `commands` 一样挂在根上下文。它持有标签会话；每个打开的文档是一个 `OpenDocument` 实例，持有正文、磁盘基线、定时器、保存失败、待用户决定的事项和恢复日志。两者都不依赖 Vue 和 DOM。
- 文件读写通过注入的 `DocumentStore`（`open` / `save`，以及可选的恢复记录 `read` / `write` / `clear`）完成，由界面层把 `@loreapp/host` 按书库绑定的 `VaultStorage` 适配后注入；kernel 不引用 host。本地路径保存提交 mtime、原始字节哈希与文件身份组成的受检基线，或经核对的覆盖基线；SAF 适配器把同一接口映射为带提供方身份与 `revision` 的检查点。保存、恢复记录读写清理与结构变更统一走 [ADR-0017](0017-vault-mutation-evidence-and-draft-safety.md) 的 `Request` / `Reply` 回执，区分已提交、明确拒绝与未确认。
- 对外发布**不可变快照**（标签状态数组、当前标签、版本号），标签状态含恢复提示；界面的 `WorkbenchStore` 把快照绑定到 Vue，并装配书库级模块。状态所有权与切换顺序见[前端架构](../architecture/frontend.md#51-工作台的状态所有权)。
- Mod 面向 `DocumentsApi`：`events`、`snapshot()`、`getText()`、`getKind()`、`getActiveId()`、`open()`、`activate()`、`close()`、`save(id, { overwrite? })`、`restoreRecovery()`、`discardRecovery()`、`dismissRecovery()`。事件为 `open` / `activate` / `change`（打字触发的状态同步按 150 ms 节流，保存和重载后立即发出，带状态）/ `save` / `close` / `reload`，经 Service 属性 `ctx.documents.events` 暴露，监听器归属调用方 Mod 的 fiber。待打开等待、来源版本与路径预留、外部变更刷新、待决定处理、`flushAll`、书库接入 / 卸载与退出锁是内核提供、工作台调用的能力，不在公开 Mod API 中；离开书库前必须确认已落稳（`detachIfSettled`），卸载时对每个文档发 `close`、最后发 `activate(null)`，编辑器后端和 Mod 据此丢弃每文档状态，不再提供绕过退出保存的 `closeAll` / `detachVault`；后端收到的 `open` 总是指刚从磁盘读入的内容。
- `open()` 的并发语义：不同路径各开一个标签，标签按请求顺序排列，与文件读回的先后无关；只有“哪个标签在前”取最后一次要求激活的请求，失败的请求不算。同一路径还在读取时的重复调用与它合并。`activate: false` 在后台打开；会话恢复用它并行打开，结束时才激活上次的当前标签，恢复期间用户点开了别的就保留用户的选择。
- 需要用户决定的事（编码转换确认、放弃未保存修改）是文档状态上的 `pending`，由两个外壳渲染并回调 `acceptNormalization` / `discardAndClose` / `cancelPending`；界面不再自己保存这些状态。两种确认里都有“不保存并关闭”：此时磁盘上的文件没有被写过，关闭只丢掉内存里的修改，所以按钮放在一边并写明后果。同意转换对当前读到的这份文件持续有效（写入失败后重试不再询问），重新读取文件后重置。
- `flushAll(purpose)` 在离开书库、关闭窗口或退出应用前保存所有未保存修改：最多 4 轮写入以覆盖保存期间的新编辑，之后正文仍在变化就拒绝离开而不是返回成功；遇到 `pending` 时不替用户决定，保存失败时不丢修改，都返回含标签标题的原因由外壳留在应用内展示。退出用途还会等待在途恢复记录队列（含保存后的草稿清理）收尾；切换书库不等待与正文已分离的草稿队列。外壳在 flush 前先让编辑器后端等待刚提交的组字文本同步到内核（`flushPendingChanges`）。桌面关闭窗口、桌面退出和 Android 根页返回共用同一个退出闸门：只有 flush 成功才调用 `lockForExit()` 冻结新编辑，再 `destroy()` 窗口或退出应用；最终动作失败时解除锁定，进行中的重复触发共享一次 flush 和首个触发的最终动作（关闭窗口或退出应用）。桌面关闭请求经 `@loreapp/host` 拦截并 `preventDefault`；macOS / Windows 默认菜单的退出项改为事件进入同一流程，避免原生 `terminate:` / `PostQuitMessage` 绕过保存。

### 2. 生命周期与异步结果归属

- `WorkbenchStore` 是 Runtime 惰性创建、跨 Vue 外壳组件重挂载保留的书库会话对象；其 detached effect scope、文档订阅、宿主监听和前台监听由异步、幂等的 `dispose()` 对称释放。文件监听 start / stop 串行化；Runtime 替换时新 Workbench 等待旧 Workbench、编辑器视图和 Kernel 完成释放，避免旧 watcher 的延迟 stop 关闭新 Runtime 的监听。组件级监听仍由 Vue 组件 scope 管理；设备排版偏好归 Runtime 并在提交时直接调用 EditorCore，不挂在章节组件的 watcher 上。
- 文档读取登记一个可取消请求；close / detach 后旧结果不能插入标签。会话恢复以 session epoch 判断是否仍属于当前书库。激活意图在已激活标签上重复选择时也会推进，阻止较早的异步打开抢占焦点。
- 文档内部状态是一个联合类型的阶段：空闲（保存失败 + 待决定事项）或写入中（在途写入）。脏与保存状态由正文、磁盘基线和阶段派生，不另存标志，写入中不可能同时挂着待决定事项。保存只写一个正文快照，进行中的保存被后续请求加入；保存中继续编辑（包括撤回至旧磁盘正文）仍视为待写入，完成后以实际写入的快照更新磁盘基线。自动保存、关闭标签与 `flushAll` 各自最多 4 轮，不再递归等待。保存失败只描述仍待写入的正文：写入期间正文被撤回到磁盘内容，失败随之消失。`conflict` 表示磁盘文件与文档最后一次读到或写到的不一致（被改、被删、写入结果未确认或恢复稿仍需核对），普通保存会被拒，直到用户覆盖、加载或经恢复入口核对；因其它原因重试失败时它保持不变。
- 读取与保存的开始都推进读版本：磁盘读取只有在仍是最新读取、且其后没有保存开始时才生效，过期的结果和错误（包括 not-found）都不落地。手动“加载磁盘版本”丢弃本地修改，进行中的加载被后续请求加入，被取代而文档没有得到更新的磁盘内容或保存时向用户报告；监听器通知对干净文档采纳磁盘、对有修改的保留正文并进入冲突，被取代时静默。每个 `OpenDocument` 实例对应一次打开生命周期，`dispose` 之后迟到的回调不能再发布或排入新工作。
- 每次打开文档都有独立的日志队列。恢复来源区分本地独立记录与 SAF 检查点：本地分别跟踪待读取或待决定的记录、本次写入的回执和等待清理的回执，SAF 按 `revision` 核对草稿与未决操作。只有用户明确恢复或丢弃才接管对应的旧稿。自动保存、冲突处理和放弃本轮编辑都不能替用户决定其他版本。未保存或正在写入时暂停展示和处理恢复提示，防止迟到的操作替换新输入。关闭后仍按书库和文档路径等待在途任务，同路径重开先等队列结束。
- Kernel 销毁与 Mod Fiber settle 并发时，迟到的 Fiber 会在登记为 active 前释放；加载 Promise 以 disposed 错误结束，不会把资源挂到已销毁的 Runtime。

### 3. `editor` 是薄服务，CodeMirror 留在 `editor-kernel`

- `@loreapp/mod-api` 定义 `EditorApi`（给 Mod）和 `EditorBackend`（给宿主），只用 `import type` 引用 `@codemirror/state` / `view`。
- `@loreapp/editor-kernel` 的 `EditorCore` 实现 `EditorBackend`：一个视图、每文档一个 `EditorState`、一个所有文档共用的 `Compartment` 放 Mod 扩展。它不依赖 Cordis。
- `@loreapp/kernel` 的 `EditorService` 把 Mod 的注册转给后端：注册挂在调用方 fiber 的 effect 上，卸载、热重载、原版模式挂起时自动撤销；监听 `documents` 的 `open` / `activate` / `close` / `reload` 驱动后端。界面层在装配运行时就 `attach` 后端（早于 Mod 加载）；后端尚未挂载时的注册先记下，挂载时一次转发。扩展由后端逐条校验，加载不了的按归属 Mod 上报并丢弃，不影响该 Mod 的其他注册和之后打开的文档；同一视图类型下组合后的扩展集也校验（例如同一个 `Compartment` 出现两次），组合非法时丢弃最新的那条并按归属上报。
- `EditorApi`：`events`（`activate` / `selection`）、`registerExtension(ext, { kind? })`、`registerDecoration(provider, { order?, kind? })`、`invalidateDecorations()`、`getActiveDocumentId()`、`getSelection()`、`dispatch(spec)`、`scrollTo()`、`focus()`。`kind`（`chapter` / `document`）让章节写作视图和普通文档视图分开配置，注册时可以只作用于其中一种。

### 4. 单视图 + 每文档 `EditorState`

- `EditorCore` 只持有一个 `EditorView`；每个打开的文档保留自己的 `EditorState`，撤销历史是 state 字段，所以随文档保留。
- 桌面端在排版后的正文直接读写。为避免触屏误输入，手机打开已有文件时锁定编辑，点笔才允许输入，新建文件直接可写。阅读和编辑共用正文、排版与页面栈位置。源码工具独立于这个开关，只在明确选择时展开全文标记。
- 切走或卸载时保存 `scrollSnapshot()` 和像素偏移，切回或重挂时按行恢复。只有视口和排版版本未变时才校正小幅像素偏差。排版版本在 CSS 变量实际应用时递增。
- 首次显示没有滚动快照，从顶部开始。若文末光标不可见，定位到首段正文。已有快照的标签只在视图无焦点、无组字且可编辑性一致时用 `view.setState()`，其余情况重建视图。这样既不会沿用旧滚动偏移，也能断开 Android 上仍缓存拼音的输入连接。
- `composition/` 同时处理 DOM 与 `EditContext` 事件。组字期间保留已提交状态，只向内核发布确认后的文字。失焦、切标签、进入只读或卸载时丢弃未提交的拼音。取消替换要恢复原选区与撤销历史。
- 兼容只发 `input` 的 WebKit 和延迟提交的 Android WebView。能确认的内容立即同步，延迟的变更复核后去重。退出前先用 `flushPendingChanges()` 等待同步，详见[编辑器回归](../development/spikes/2026-12-28-editor-experience.md)。

### 5. 装饰聚合

- 单一 ViewPlugin 按 `order` 汇合可见范围内的装饰。内置来源按 `kind` 选择章节或普通文档，源码模式关闭排版装饰。
- 组字期间仅将已有装饰映射到新位置，确认或取消后再重建，避免装饰偏移与预编辑文本错位。
- 某个来源抛错或返回不合法的值时跳过它并按归属 Mod 上报（同一文档上的同一失败只报一次），不影响其他来源和宿主流程；不合法的值包括不是宿主 CodeMirror 的 `Decoration` 和超出文档范围的范围。CodeMirror 会停用抛错的插件，聚合插件因此对每个来源单独隔离。依赖外部状态的装饰由 Mod 调用 `invalidateDecorations()` 触发重建。

### 6. 公开 slot 只传身份

`statusbar.items` 和 `app.panels` 的属性只保留 `shell` 和 `tabId`；字数、保存状态等文档数据由 Mod 通过 `ctx.documents` 读取。在冻结契约前去掉外壳直传数据的做法，避免两套数据通路。

### 7. 保存冲突与另存

本地保存必须提交完整基线（mtime 和原始字节哈希）或显式选择覆盖，两者都校验文件身份。冲突时保留本地编辑，可覆盖磁盘或加载磁盘版本。父目录仍在时可以覆盖重建文件。使用本地恢复记录的书库还可另存为新文档，原冲突与草稿保留。改章节标题使用受检提交。完整规则见 [ADR-0017](0017-vault-mutation-evidence-and-draft-safety.md) 和 [ADR-0013](0013-data-safety-recovery-watch-conflict.md)。

## 理由

- 文档生命周期是后面所有功能的地基：先抽成服务再叠功能，比叠完再抽便宜，也让 Mod 能读到文档。
- 异步结果按文档实例、请求身份、会话 epoch 和读版本判断是否仍有效。读版本比“读完后比较磁盘基线”直接：读取开始后只要又有读取或保存就作废，迟到的结果与错误没有机会落地；也比全局取消令牌或多套状态机简单，同时覆盖书库切换和同路径关闭重开。
- kernel 不碰 CodeMirror、`editor-kernel` 不碰 Cordis，两个包各自可单测，边界由 dependency-cruiser 强制。
- 每文档一个 `EditorState` 是性能预算里写明的设计（“只保留已打开标签的 EditorState”），单视图切换比每个标签一个隐藏视图更省 DOM，也避开多个 contenteditable 带来的焦点和输入法问题。
- 装饰聚合复用已验证的组字冻结逻辑，Mod 装饰自动获得同样的保护（IME-12）。

## 后果

- 好处：切标签保留撤销记录和滚动位置；冲突不再只有放弃；Mod 可以读取文档、扩展编辑器；会话恢复有了唯一的落点。
- 代价包括维护 `EditorApi` 的公开契约，以及处理 `setState` 重建 ViewPlugin 的开销。跨标签保留的状态不能只放在插件实例上。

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
- 章节与普通文档新增配置，`kind` 过滤无法隔离两套扩展。
- 自动化网关（ADR-0005）要求 `documents` 提供事务级接口。

## 参考

- [ADR-0008](0008-cordis-integration.md)、[ADR-0011](0011-mod-module-system.md)、[ADR-0010](0010-tauri2-fixed-and-perf-deferred.md)
- [architecture/mod-system.md](../architecture/mod-system.md)、[architecture/frontend.md](../architecture/frontend.md)、[architecture/monorepo.md](../architecture/monorepo.md)
- [design/editor-parity.md](../design/editor-parity.md)、[design/ime-matrix.md](../design/ime-matrix.md)
