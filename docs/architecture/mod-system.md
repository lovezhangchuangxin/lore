# Mod 系统

说明 Mod 运行时如何接入 Cordis、内核提供哪些服务、界面 slot 与编辑器扩展怎么工作、Mod 如何构建加载，以及热重载和原版模式。字段、类型与校验规则以 `@loreapp/kernel`、`@loreapp/mod-api`、`@loreapp/ui-slots` 的代码和测试为准；界面布局约定见 [frontend.md](frontend.md)。

## 1. 运行时分层

- **`@loreapp/kernel`**：创建 Cordis 根 `Context`，装配宿主服务、内置功能、官方与第三方 Mod；封装 Cordis 的集成规则（ADR-0008），业务代码和 Mod 不直接依赖 Cordis 内部实现。
- **`@loreapp/mod-api`**：Mod 作者使用的薄 API：`defineMod`、`SlotsApi` / 公开 slot 类型、`defineEvents` / `EventsApi` 事件辅助、`CommandsApi` 命令契约，以及 Mod 清单 / 整合包 / 面板元数据的 Zod schema 与 JSON Schema 生成。事件辅助同时提供类型化接口与隔离分发语义，不把 Cordis 的 `EventEmitter`、`Fiber` 或实验符号直接暴露给 Mod。
- **`@loreapp/ui-slots`**：不依赖框架的 slot 核心；**`@loreapp/ui-renderer-vue`** 负责把 slot 条目渲染为 Vue 组件。
- Mod 源码按标准 TypeScript / ESM 编写，经构建预设封装为普通注册脚本 + 工厂函数，在 WebView 中执行并物化导出，拥有完整能力、不是沙箱（ADR-0003、ADR-0011）；信任靠官方 / 认证 / 社区标签、签名、安装告知、原版模式与版本回退管理。

## 2. 内核服务与内置功能

- 宿主服务通过 Cordis `Service` 提供并挂在 `ctx` 上；Mod 在 `inject` 中声明依赖，缺少依赖时保持 `PENDING`，不执行 `apply`。当前内核根服务（`slots`、`commands`、`documents`、`editor`、`search`、`navigation`）直接注册在根上下文，运行时仍要求 Mod 声明 `inject`，但 Cordis 对根服务不强制拦截未声明访问——迁入组件服务或补充检查是后续项。
- 计划中的其余服务按职责划分（尚未实现，落地时名称以代码中的 `declare module 'cordis'` 为准）：`vault`（书库与文件操作）、`notifications`、`settings`、`locale`、`storage`。
- **内核功能也是 Mod**：书库、章节写作视图、普通文档视图、阅读、搜索、快照、设置等内置功能默认启用、不可卸载，但与第三方使用同一套注册 API；内核只保留外壳框架和必需服务。
- **`documents`**（ADR-0012、ADR-0017）：打开文档的状态全部在内核：`DocumentsService` 管标签会话，每个打开的文档是一个 `OpenDocument` 实例，持有正文、磁盘基线（内容、mtime、内容哈希、文件身份与编码）、自动保存与状态同步定时器、保存失败、待用户决定的事项及恢复日志。文件与恢复记录读写通过注入的 `DocumentStore` 完成，界面用 `@loreapp/host` 的 `VaultStorage` 适配：每次接入书库按路径和书库 ID 绑定适配器，决定走本地独立草稿记录还是 SAF 检查点（带 `revision`，分别核对草稿与未决操作），保存、恢复记录读写清理、结构变更与改名核对沿用 `Request` / `Reply` 回执，区分已提交、明确拒绝和未确认。普通保存核对 `checked` 基线，显式覆盖须单独核对；SAF 还绑定提供方身份、条目类型与初始字节摘要。对外部修改 / 删除自动重载或进入冲突；手动“加载磁盘版本”与监听器通知读取前后都等待组字结束。恢复日志在打开时逐份提示，用户可恢复、丢弃或稍后处理，读写清失败记录为文档状态上的错误并显示给用户；恢复中心可另存可读草稿，并对原稿已变化或找不到原稿、归属一致的已解析草稿显式二次确认删除（未知、归属不符或仍匹配当前原稿的记录保留）。退出时 `flushAll("exit")` 等待在途草稿写入与清理，随后由 `lockForExit()` 冻结新编辑，最终关闭动作失败时解锁。服务只发布不可变快照；界面把快照绑定到 Vue，自己不保存文档状态。停止输入约 2 秒自动保存，状态按 150 ms 节流同步。编码转换确认和放弃未保存修改是文档状态上的 `pending`，两个外壳照着渲染，两者都有“不保存并关闭”（此时磁盘上的文件没有被写过，只丢内存里的修改）；同意转换后对当前读到的文件持续有效，重新读取文件后重置。`open()` 对不同路径各开一个标签、按请求顺序排列，只有当前标签取最后一次要求激活的请求；`activate: false` 在后台打开，会话恢复用它，恢复期间用户选了别的标签就不抢。保存被磁盘变更拒绝、写入结果未确认或恢复稿仍待核对时，文档带冲突 / 待核对状态，普通保存被拒，出口是覆盖磁盘、加载磁盘版本或经恢复入口核对，“合并”待冲突处理完整实现时补。对 Mod 公开的 `DocumentsApi` 只有快照读取、打开 / 激活 / 关闭、保存和恢复决定；来源版本与路径预留、待打开等待、外部变更刷新、`flushAll`、接入 / 卸载与退出锁是工作台使用的内核内部能力，不再暴露绕过退出保存的 `closeAll` / `detachVault`。离开书库和退出前先等待组字并 `flushAll`，用 `detachIfSettled` 确认所有文档已落稳且没有新编辑；卸载时对每个文档发 `close`、最后发 `activate(null)`，编辑器后端和 Mod 据此释放每文档状态，这期间发布的空快照不属于任何书库，界面不把它记进会话。
- 文档内部只有一个联合类型的阶段：空闲（带保存失败与待决定事项）或写入中（带在途写入）。“有未保存修改”和“已保存 / 保存中 / 保存失败”由正文、磁盘基线和阶段派生，不单独保存，写入中与待决定事项不会同时存在。保存失败只描述仍待写入的正文，写入期间正文被撤回到磁盘内容后失败随之消失；`conflict` 表示磁盘文件与文档最后一次读到或写到的不一致，普通保存会被拒，直到用户覆盖或加载，因其它原因重试失败时它保持不变。每个 `OpenDocument` 实例对应一次打开生命周期，只有它能推进自己的磁盘基线；关闭后实例作废，迟到的宿主结果不再改变任何状态。
- 读取与保存的开始都会推进读版本：一次磁盘读取只有在它仍是最新读取、且其后没有保存开始时才生效，过期的结果和错误（包括 not-found）都不落地，所以迟到的旧读取不会回滚编辑器、不会把旧正文显示成已保存，也不会产生假的删除冲突。手动“加载磁盘版本”和监听器通知是两个入口：前者丢弃本地修改，进行中的加载被后续请求加入，被更新的读取或保存取消、而文档并没有因此得到更新的磁盘内容或保存时向用户报告；后者对干净文档采纳磁盘、对有修改的文档保留正文并进入冲突，被取代时静默。外部删除先按冲突处理，与保存撞上时等保存完成后回读。
- 保存只写一个正文快照，进行中的保存被后续请求加入。自动保存、关闭标签和 `flushAll` 各自最多写 4 轮，正文在此之后仍在变化就保留未保存状态并拒绝退出 / 切换书库，不会无限等待。
- 文档实例串行处理日志操作，重开同一路径等待上次在途任务结束。本地未决记录、本轮编辑和读取警告可同时存在。Mod 只看到当前待决定的草稿和独立错误，日志回执由内核保存。恢复或丢弃只处理当前记录，“稍后处理”保留该稿并转到下一份。未保存或正在写入时不能通过恢复替换新输入。

## 3. 生命周期、错误与隔离

- 挂载 Mod 使用 `ctx.use()`，结果是 `Fiber`；加载器用 `fiber.settle()` 检查状态，`PENDING` 或 `FAILED` 立即卸载并上报，不留残留 fiber。
- 内核必须监听 `ctx[Context.components]` 的 `error` 事件，记录并展示加载、监听器、清理阶段的错误；错误报告带 Mod ID、fiber 名称和组件名，不依赖 WebKit 中不完整的错误栈拼接。加载器的脚本读取、工厂执行、未知共享模块与导出校验错误同样归属到对应 Mod。
- **事件封装与监听器隔离**：`defineEvents()` 基于 Cordis `EventEmitter` 包装出类型化事件对象，监听器是注册方 fiber 上的 effect，Mod 卸载、热重载或原版模式挂起时自动移除。事件对象必须通过 Service 属性暴露给 Mod（如 `ctx.someService.events`），这样 Cordis 追踪能把监听器绑定到访问方 Mod 的 fiber；直接传递/持有原始 emitter 时，监听器归属创建它的上下文，不受使用方卸载清理。每个监听器独立捕获同步抛错与异步拒绝，按注册方归属上报到内核错误报告；一个有 bug 的 Mod 不能中断宿主 `emit` / `emitAsync` / `cascade` 流程，也不能影响其他 Mod 的监听器。
  - `emit` 同步广播给所有监听器；`emitAsync` 并发执行并等待全部结束；单个监听器异常均被上报并隔离，调用方不会收到 `AggregateError`。`bail` / `bailAsync` 按注册顺序返回首个非空结果；抛错的监听器记为跳过，同步 `bail` 不等待监听器返回的 Promise，`bailAsync` 对异步拒绝上报并跳过。
  - `cascade` 以末参终止回调运行洋葱链：监听器不调用 `next()` 是正常的短路，后续监听器与终止回调不执行；监听器抛错或拒绝时上报并隔离，若尚未调用 `next()` 则继续调用以保留宿主流程。来自 `next()` 下游（宿主终止回调）的错误始终原样传播，即使监听器捕获后改抛新错误也不归咎于该 Mod（仅附带上报监听器自己的错误）；同一个 `next()` 重复调用会在监听器内抛错，未捕获时按监听器异常上报隔离并保留已得到的下游结果。
- **搜索与导航**由宿主管理当前挂载、索引和落点。基础跳转与搜索不可卸载，使用命令、`editor.overlay` 和 `app.panels`。Mod 可显式注册独立的结果来源，来源异常按所属 Mod 报告，卸载或暂停会中止查询。见[接入示例](../mods/search-and-navigation.md)。
- **命令服务**：`ctx.commands` 提供命令注册、查询与执行，接口契约在 `@loreapp/mod-api`，实现由 `@loreapp/kernel` 提供。注册挂在调用方 Mod 的 fiber effect 上，卸载、热重载、原版模式切换后自动撤销；Mod 注册的命令归属 Mod ID，调用方传入的 `owner` 不能冒充。重复 id、非法定义与未知命令直接抛错，重复注册不会覆盖已有命令。执行命令返回 `Promise` 并传递处理函数结果，处理函数抛错或拒绝时按命令归属的 Mod 上报运行时错误并继续向调用方抛出。
- 所有注册都通过 `ctx.effect()` 或服务提供的可撤销注册完成；Mod 卸载、禁用、热重载时自动撤销 slot、命令、事件监听、CM6 扩展、样式和定时器，不留残留。
- 渲染层为 slot 条目建立错误边界：Vue 组件异常按条目的注册方归属到对应 Mod，其余界面继续渲染。

## 4. 界面 slot

- slot 核心维护声明表与条目表，向渲染层发布**不可变快照**（数组和条目冻结），不能返回被原地修改的数组，否则 Vue 的 `computed` 不会触发更新。
- 五种 kind（`single` / `list` / `keyed` / `chain` / `hoc`）的语义、初始公开 slot 和 PC / 移动端能力映射见 [frontend.md](frontend.md) 第 4 节。
- 注册必须指向已声明的 slot；注册未声明的 slot、重复 id、`single` slot 的第二个条目、非函数的 `chain` 条目、非法 kind 在注册 / 声明期直接抛错。注册返回 disposer，并挂在调用方 fiber 的 `ctx.effect` 上。
- slot 名称按语义 / 能力命名，不绑定像素位置；同一个面板在 PC 上放进右侧栏，在移动端呈现为页面或底部 sheet，由外壳决定，Mod 不写两端两份 UI。
- 条目记录注册方（Mod ID / fiber 名称，子 fiber 追溯到所属 Mod），用于错误归属和诊断；渲染层不直接修改核心状态。`hoc` 中宿主内容抛错单独上报，不归咎于最内层 Mod。
- `single` 的唯一性、`hoc` 的包裹顺序、`chain` 的执行顺序、空链原样返回与异常归属在核心测试中固定。

## 5. 编辑器扩展

- Mod 通过 `ctx.editor` 注册 CM6 扩展和装饰来源，不直接操作编辑器 DOM。`editor` 是 `@loreapp/kernel` 里的薄服务，CodeMirror 视图由 `@loreapp/editor-kernel` 的 `EditorCore` 持有（实现 `mod-api` 定义的 `EditorBackend`），两者在界面层装配：界面层创建运行时就把后端 `attach` 给服务（早于 Mod 加载），后端未挂载期间的注册先记下、挂载时一次转发。扩展由后端逐条校验（`checkExtension`），CodeMirror 加载不了的（例如对着另一份 `@codemirror/state` 构建的扩展）按归属 Mod 上报并丢弃，不影响该 Mod 的其他注册和之后打开的文档。同一视图类型下组合后的扩展集也校验（例如同一个 `Compartment` 出现两次），组合非法时丢弃最新的那条并按归属上报。
- 注册和装饰来源都挂在调用方 Mod 的 fiber effect 上，卸载、热重载、原版模式挂起时自动撤销。注册可以指定 `kind`（`chapter` / `document`）只作用于一种视图；章节写作视图和普通文档视图分开配置，互不影响。
- **一个视图，每文档一个 `EditorState`**：切标签保留撤销历史；滚动位置用 `scrollSnapshot()` 加精确像素偏移恢复；视图聚焦或正在组字时销毁重建视图，避免 Android WebView 的原生 `InputConnection` 残留组字，其余情况用 `setState`。首次显示的长章节保持顶部并把光标放到首个正文行；失焦、切标签或关闭章节时丢弃未提交的 preedit，不写入文档。
- Mod 扩展放在所有文档共用的一个 `Compartment` 里；注册或撤销时对每个已打开文档重新配置。
- **只读镜像**：`ctx.editor.createReader(element)` 在给定元素里再渲染一个只读 `EditorView`（带 `data-lore-reader`），用于手机预览这类「同一份正文的另一种宽度」。镜像由 `@loreapp/editor-kernel` 用同一份配置建（内置语法、Mod 扩展与装饰、排版变量），固定为阅读呈现，没有历史、组字和焦点，正文上的装饰来源里不含查找高亮。内核 `editor` 服务让它跟随当前标签和已确认文字（与状态同步同样按 150 ms 节流，组字中的拼音不会进入），Mod 能做的只有 `setScale(scale)`（把排版按比例缩小，像素值变小、折行比例不变，供放进面板的手机用）和 `destroy()`。宿主让镜像跟随编辑器的滚动：编辑器滚动或切换文档后，把编辑器顶端的段落与段内位置交给镜像；镜像按比例重新排版后也按最近一次的位置重新对齐。渲染到的段落按真实坐标对齐，远处的先交给 CodeMirror 自己的滚动目标再精调。反过来，用户在镜像上滚动（滚轮、按住滚动条）时，镜像把顶端位置报给宿主，宿主让写作视图滚到同一处；宿主自己对齐镜像时写下的滚动不算用户的，用户的输入则作废还在排队的旧对齐。镜像随调用方 Mod 的 fiber 一起销毁，后端更换时一并销毁。它不持有文档，ADR-0012 的「一个视图」说的是写作视图。
- **装饰聚合**：内核只有一个聚合 ViewPlugin，按 `order` 依次调用所有装饰来源（只给可见行），合并成一份 `DecorationSet`；章节语法是第一个内置来源。组字期间只映射已有装饰、不重建，提交后再重建（IME-11、IME-12）。某个来源抛错或返回不合法的值时跳过它并按归属 Mod 上报（同一文档上的同一失败只报一次），不影响其他来源和宿主流程；不合法的值包括不是宿主 CodeMirror 的 `Decoration` 和超出文档范围的范围。CodeMirror 会停用抛错的插件，聚合插件因此对每个来源单独隔离。装饰依赖外部状态时由 Mod 调用 `invalidateDecorations()`。
- 扩展随 Mod 卸载自动移除；装饰较多的 Mod 不能每次击键全量重建。
- 选区、命令、快捷键统一经 `commands` / `editor` 服务，原生菜单和移动端工具条从同一份命令注册表取入口。

## 6. 清单、整合包与 schema

- `@loreapp/mod-api` 用 Zod 定义并导出 Mod 清单（`package.json` 的 `lore.mod` 字段）、整合包与面板元数据，导出 TS 类型并通过 `getJsonSchemas()` 生成 JSON Schema；字段以 schema 为准，本文不复述清单。
- 清单中的权限只是安装时的告知与标签，**不限制 Mod 能力**（ADR-0003）。
- `platforms` 在加载时生效，而不只是安装时的告知：声明了它的 Mod 只在列出的平台加载，其余平台跳过、只在控制台记一条 info，更早的版本若未声明仍可被选中；未声明视为全平台。平台按 WebView 的 user agent 判定（`@loreapp/ui` 的 `detectPlatform`，iPadOS 的 Macintosh 标识按触点识别为 ios），官方与第三方走同一条路径。桌面专用 Mod 写 `["macos", "windows", "linux"]`，例如 `mods/preview`。
- 整合包（Modpack）固定一组 Mod 的版本，记录官方整合包 ID（`loreapp.` 前缀）或第三方 ID；安装时可离线使用本地整合包，缺失或不兼容版本逐项说明。
- 文档只引用代码中的 schema 和 JSON Schema，不复述字段清单；`docs/mods/` 面向 Mod 作者的教程在 API 定稿后补齐。

## 7. 构建预设与共享模块

- `@loreapp/mod-build`（tsdown）把 TypeScript / ESM 编译为注册脚本 + CJS 工厂：`globalThis.__LORE_MOD_LOADER__.register({ id, factory })`。只外置 `SHARED_MODULES` 的精确模块名（`vue`、`cordis`、`@loreapp/mod-api`、`@codemirror/state|view|language`），子路径导入构建期报错；其余依赖内联。开启 `keepNames`、sourcemap、`onlyImport` 校验。
- 宿主持有真实模块对象表：`kernel` 提供 `cordis` / `@loreapp/mod-api`，`editor-kernel` 提供 `@codemirror/*`，`apps/app` 提供 `vue`，Kernel 构造时合并。工厂通过 `require(specifier)` 取到唯一实例，Mod 不得自带第二份 Vue / Cordis / CM6。
- 不使用 import map 或 script hash；CSP 为 `script-src 'self' blob:`。Blob 执行前剥离 `sourceMappingURL` 并加 `sourceURL`；Mod 样式后续以 `<style>` 注入并随卸载清理。

## 8. 加载、热重载与原版模式

- `lore-mods` 从仓库 `mods/*` 读取官方包的清单和指定入口。桌面开发直接读取，桌面打包与移动端由 `build.rs` 将同一份表内嵌到程序。应用更新即切换整份表。无须在用户目录安装、标记或清理官方副本，也没有中断后需要补做的目录删除。
- 第三方安装包只从应用数据 `installed-mods/<包名>/<版本>/` 发现。仅检查包名、可选作用域和版本这几层，目录与清单必须一致。同 ID 官方优先，Rust 按 semver 降序列出入口可读、非空的第三方候选，宿主按清单 schema 取首个有效版本。已经开始执行的脚本失败时提示并停止该包加载，避免叠加多个版本的副作用。应用数据目录不可用时仍提供内嵌官方包。异常项、符号链接和重名包保留并提示。旧 `mods/` 混有用户文件、第三方包和可能已退役的脚本，整目录留给用户核对。即使 `.official.json` 存在也不读取其中的路径或身份。
- 安装目录只放包产物。持久化用户数据应另行存放，宿主不会通过清空安装目录管理用户数据。当前未实现 Mod 数据存储服务。
- `list_mods` 返回包列表及提示。`read_mod_file` 按来源、包名、版本和声明入口读取脚本，逐层拒绝符号链接，来源变化时禁止回退。两类包共用清单校验、`ModScriptSource.read(revision)`、Blob URL 经典脚本和同步工厂，再走 `ctx.use()` / `fiber.settle()`。浏览器测试由 Vite 提供清单和脚本。
- **热重载**：桌面开发时 tsdown watch 重建入口，Vite 去抖后发送 `lore:mod-updated`。卸载旧 fiber 后按新 revision 重新读取、注册并挂载。构建不清空 `dist/`，分发不遍历其中的其他文件。缺少 `package.json` 的残留目录原位跳过，清单存在但损坏、缺少入口或遇到链接时构建失败。
- **原版模式**：只保留内核功能与官方 Mod；非官方 Mod 挂起并在退出后按原 source 恢复。脚本读取、执行、挂载期间切换原版模式也不会留下激活状态。Kernel dispose 与 `fiber.settle()` 并发时，迟到的 Fiber 会先释放，不会登记到已销毁 Kernel。
- 内核记录 `active` / `suspended` / `failed` 状态与错误，供后续 Mod 管理界面使用。验证见 [2026-12-23-mod-loader.md](../development/spikes/2026-12-23-mod-loader.md)。

## 9. 信任与错误提示

- 不设能力沙箱；通过官方 / 认证 / 社区三档标签、签名、安装时的告知、原版模式和版本回退管理风险（ADR-0003）。
- 加载、导入、运行时（监听器、命令处理函数）、清理失败都进入内核错误报告（有界缓冲 + `onError` 回调；回调抛错时回退到 `console.error`）；监听器与命令错误附带 Mod ID，报告可带事件名或命令 id。slot 渲染错误也记录在运行时错误列表。Mod 管理界面的错误展示待实现，不以控制台日志作为唯一出口。
- 签名、商店、撤销名单与自动更新属于可选的云端服务，离线不影响本地功能；分发细节在 `distribution.md` 中补充。

## 10. 参考

- [ADR-0002](../adr/0002-use-cordis.md)、[ADR-0003](../adr/0003-full-trust-mods.md)、[ADR-0004](../adr/0004-mod-naming-and-modpacks.md)、[ADR-0008](../adr/0008-cordis-integration.md)、[ADR-0011](../adr/0011-mod-module-system.md)、[ADR-0012](../adr/0012-kernel-document-editor-services.md)
- Cordis 验证报告：[docs/development/spikes/2026-12-22-cordis.md](../development/spikes/2026-12-22-cordis.md)
- 内核服务与编辑器扩展验证报告：[docs/development/spikes/2026-12-23-editor-services.md](../development/spikes/2026-12-23-editor-services.md)
- 界面骨架与 slot 清单：[frontend.md](frontend.md)
- Mod 作者文档：[docs/mods/README.md](../mods/README.md)
