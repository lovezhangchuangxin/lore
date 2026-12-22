# DSH（DeepSeek Harness）插件设计研读与借鉴

> 调研日期：2026-12-21
> 研读对象：`/Users/keqing/Desktop/projects/sources/deepseek-harness`（根 `package.json` 版本 `0.2.2-rc.5`，HEAD `2e39e70496`，MIT）
> 方法：直接读源码与仓库内文档（`docs/`、`packages/extensions/`、`packages/client/ui-slots/`、`packages/client/modules/`、`packages/client/hmr/`、`packages/boot/plugin-manager/`、`vendor/`），未运行代码。
> 目标：为我们的小说 App（Tauri 2 + Vue 3 + TS + pnpm monorepo + CodeMirror 6，macOS + Android 优先）的插件系统提供参照。

---

## 0. 一句话总结

DSH 的插件体系 = **Cordis 微内核**（服务 + 依赖注入 + 类型化事件 + 可逆副作用）

- **一切皆插件**（模型适配器、工具注册表、会话日志、agent loop 本身都是可替换插件，没有特权内核）
- **Host / Client 双半插件**（Node 侧逻辑 + 浏览器侧 UI，同一 npm 包）
- **声明合并的类型化 Slot UI 系统**（5 种组合形态，可加面板、可替换、可包裹）
- **图同步式热重载**（Host 推插件图，浏览器按 revision 替换 bundle，依赖方级联重载）
- **profile / bundle / patch 分层组合** + **npm/git 插件市场索引**
- **Agent 运行期动态写插件**（不可变包、审批、run 身份、渲染失败上报）。

---

## 1. 微内核：Cordis

来源：`docs/cordis-primer.zh.md`、`vendor/README.md`、`docs/cookbook/extension-cookbook.zh.md`。

五个核心概念：

| 概念           | 含义                                                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **插件**       | 实现 Service 的对象：带可选 `inject` / `apply(ctx)` 的函数，或 `Service` 子类；生命周期由 Cordis 挂到当前上下文                                                                              |
| **上下文 ctx** | 服务的容器。服务占稳定 key（`ctx.tools`、`ctx.llm`、`ctx.sessions`…），插件按 key 找服务，不 import 具体实现                                                                                 |
| **inject**     | 声明依赖的服务；依赖就绪才启动，用依赖关系代替手工启动顺序                                                                                                                                   |
| **类型化事件** | TS `declare module` 声明合并注册事件名，5 种分发模式：`emit`（观察）、`waterfall`（环绕中间件，可短路/包装）、`parallel`（并行扇出）、`serial`（按序，有返回值）、`bail`（停在首个 bail 值） |
| **可逆副作用** | 提示词片段、工具 schema、适配器、监听器都通过 `ctx.effect()` / `ctx.on()` 安装；reload / teardown 时自动撤销（每个注册都有 disposer）                                                        |

**Waterfall** 是策略/拦截的主要机制：监听器收 `(...args, next)`，调用 `next()` 走下游，不调用即短路；用于权限门禁、提示词装配、请求改写等。

**Cordis 本身**：上游 `cordiverse/cordis` 4.0.0-rc.12（npm `cordis` 4.0.0-rc.16，2026-12-20 发布，MIT，活跃）。DSH 以 vendor 方式把 cordis、loader、include、group、timer、hmr、logger-console、cosmokit、schemastery 共 9 个包复制进仓库并做了本地补丁（如 V6 fiber 生命周期加固），包名改为 `@deepseek-ai/cordis` 等；`vendor/README.md` 记录了每处改动、上游版本与 commit。

---

## 2. 一切皆插件与组合层

来源：`docs/architecture.zh.md`、`docs/cookbook/extension-cookbook.zh.md`。

- 运行中的 `dsh` 是**一棵插件树**："不存在需要打补丁的特权内核；扩展 dsh 的方式是把插件挂载到其他插件旁边，所有注册都是副作用，插件卸载时撤销。"
- **profile**：具名组装（`web` / `headless` / `sdk` / `sdk-minimal` / `acp` / `desktop`），存于用户目录，列出自己的组合包、已安装的外部插件和 `cordis.patch.yml`。
- **bundle（组合包）**：插件分发格式；`package.json` 的 `dsh.bundle` 指向一个 patch 文件（`cordis.patch.yml`），声明要插入哪些插件条目。
- **分层叠加**：profile 的有序 bundle → `cordis.patch.yml` → home patch → 启动 `--patch` overlay；patch 按条目 id 替换 config 或插入新条目；`dsh --dump-config` 打印完整配置树，"打印出的任何条目都可以被你的 patch 替换"。
- 功能 → 机制映射表：模型适配器 → `ctx.llm.registerAdapter`；工具 → `ctx.tools.register`；权限门禁 → `tools/pre-execute` 事件；MCP → 每服务器一插件；cron → 插件注册调度工具；UI → 监听 `agent/assistant-stream` / `session/event`；插件热重载 → 每个注册是 `ctx.effect`，由 HMR 直接生效。

---

## 3. 双半插件：Host + Client

来源：`packages/client/modules/README.zh.md`、`docs/subsystems/client-modules.zh.md`、`packages/client/ui-goal/package.json`、`apps/web/tests/fixtures/plugins/*`。

一个可带 UI 的 npm 包声明：

```json
{
  "name": "@deepseek-ai/dsh-client-ui-goal",
  "exports": {
    ".": "./lib/index.js",
    "./client": "./lib/client.js"
  },
  "dsh": {
    "client": {
      "platform": "web",
      "inject": ["@deepseek-ai/dsh-client-ui-renderer", "..."],
      "external": ["..."]
    }
  }
}
```

- **Host 半**（`index.js` / `lib/index.js`）：Node 侧的 Cordis 插件，`export const inject = [...]` + `export function apply(ctx)`；提供服务、工具、后端能力。
- **Client 半**（`lib/client.js`）：浏览器 bundle，包在模块加载器工厂里：

```js
window.__ModuleLoader__.load({
  id: '@fixture/layout-bottom',
  factory(require) {
    const React = require('react')
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('fixtureBottom', { en: {...}, zh: {...} }))
        ctx.slots.inject('shell.bottom', () => ctx.slots.register(
          { name: 'shell.bottom', locale: 'fixtureBottom' }, Bottom))
      },
    }
  },
})
```

- **模块加载机制**（`dsh-client-modules`）：
  - Host 扫 Loader 条目里带 `dsh.client` 的包，合成启动图（`WebBootEntry[]`：id、revision 化的单资源/组合脚本 URL、`inject` 包依赖边、`external` 非基座模块请求、同步过来的 volatile 配置），在 `/plugins` 下提供 bundle 与资源；
  - 浏览器侧 `ctx.modules` 惰性加载：bundle 执行只注册 factory，模块副作用在物化时运行；首次使用前什么都不跑；
  - **冻结的共享模块表**（React 等基座）：每个动态 bundle 的 external 只能解析到这张表，避免多份 React / 依赖冲突；
  - 资源走内容 revision（SHA-1 前 12 位）URL，长期 immutable 缓存；SVG 带 `script-src 'none'` CSP；
  - **release 守卫**：Host 版本或 commit 变化时页面不应用新图，只提示刷新——保证页面里每个模块属于同一 release；
  - **配置同步**：Config 顶层 `.volatile()` 字段随图下发；secret 字段永不下发（`role('secret')`）；非 owner 页面拿到空值；变化按字段 JSON 比较，插件不重新挂载，通过 `SyncedConfigRef` 读到最新值。
- **Host ↔ Client 通信**：经 Web 的 RPC / Remote 流（`@Remote` 标注的 Host 方法可被页面调用；插件图通过 `pluginEvents/follow` Remote 流推送；页面侧也可向 Host 发 query）。

---

## 4. UI 扩展：类型化 Slot 系统

来源：`packages/client/ui-slots/README.zh.md`、`src/index.ts` 及各 `ui-*` 包。

- 每个 UI 包通过 **`declare module '@deepseek-ai/dsh-client-ui-slots' { interface SlotMap { 'xxx': {...} } }`** 声明自己提供的插槽（候选者的 props、scope、child slots 类型）。
- **五种 slot kind**：
  - `single`：单个占位者；
  - `list`：有序条目；
  - `keyed`：按键分派（如按工具名选视图）；
  - `chain`：条目自行提名、按 priority 选中，全部 null 时走 fallback；
  - `hoc`：高阶组件包裹 owner 的 children（每层至多渲染一次；可带 `key` 只作用于相同 `entryKey`）——这是"修改/包裹现有 UI"的机制。
- **注册方式**：`ctx.slots.inject('shell.bottom', () => ctx.slots.register({ name: 'shell.bottom', ... }, Component))`；`ctx.slots.registerFactory()` 声明可复用 Component Factory，用 `renderFactorySlot()` 渲染 occurrence。
- **声明纪律**：注册未声明的 slot、重复声明子项、缺少 `select` 的 chain 等在加载期直接抛错；条目 disposer 递归移除其子 slot 与 store 挂载——注册与生命周期绑定。
- **props 由框架 share 推导**：runtime share（owner、会话标准工具包、全局席位）、child render share（`renderSlot`）、factory share、store share（selector hooks、draft actions）、业务 share（`inject` 推导）；组件引用推导出的 props 别名，不重复定义。
- **Store 席位**：`store: defineStore({ init, actions })`，组件经 selector 读、经烘焙回调写——插件 UI 状态的响应式管理。
- **已存在的 slot 例子**（grep 结果）：`shell.bottom`、`shell.overlay`、`settings.section`、`settings.general.item`、`sidebar.right.pane.tab`、`sidebar.right.tab.document`、`conversation.chat.node`、`conversation.view`、`tool.call.toolview`、`forge.diff.line.annotation`、`workspace.toast`、`context-menu` 等。
- **主题可被插件改**：`packages/client/ui-goal` 同级的 `ui-theme`；fixture `fixture-icon-skin` 直接 `ctx.theme.register({ id, colorScheme, tokens, icons: { 'dsw-icon-...': svg } })` 并 `ctx.theme.setTheme(id)`——主题 token 与图标都是可注册资源。
- **语言**：`ctx.locale.register(ns, { en: {...}, zh: {...} })`，slot 注册里的 `locale` 名称传给组件 `t`。

---

## 5. 热重载与动态组合

来源：`packages/client/hmr/README.zh.md`、`docs/subsystems/client-modules.zh.md`。

- 开发：`pnpm run dev:web` 同时起 Host 与重建 watcher；任何插件包重建后**逐个替换进运行中的浏览器**，无需刷新页面或重启 Host。
- 传输：Host 监听每个带完成标记的入口产物（`lib/client.js` 等），提供鉴权的 `pluginEvents/follow` Remote 流：每代先发 `baseline`（完整插件图 + 同步配置），随后 `graph`、`rebuilt` 增量；revision 用入口 mtime/ctime/size 标识，无需哈希；断线重连以新 baseline 覆盖遗漏帧。
- 浏览器侧替换顺序：旧模块失效 → 预取新单资源脚本 → 删除注册表 runtime → 等旧 fiber 清理 → 清除样式 → 物化新导出 → `entry.refresh()` 经 Loader 挂载 → 注入 CSS。失败显示在插件页面并可重试。
- **级联**：fiber 激活 epoch 串着服务提供方 uid，替换提供方会触发 Cordis 自身重载所有依赖方；HMR 侧不需要额外簿记。
- **代价**：被重载插件内的组件状态丢失；会话、工作区、连接状态保留。配置变化（volatile 字段）不重挂载。
- Host 半热重载由 `dsh-hmr`（`cordis-plugin-hmr`）+ loader 完成；YAML 控制是否启用 HMR；未启用时配置改动需重启。

---

## 6. 安装、管理与市场

来源：`packages/boot/plugin-manager/README.zh.md`、`docs/user/guide/plugin-market.zh.md`。

- **插件管理器**：Web 侧边栏插件页；启停单个插件条目、选择 bundle、安装/删除外部 bundle；通过 `pnpm` 在 profile 目录执行（`pnpm add` / `remove` / `view`）；兼容性检查（`engines.dsh` 或 `@deepseek-ai/dsh*` peer 依赖）；更新时先移除旧版再装，失败回滚重装；未启用 HMR 时返回 `restart-required`；安装有 pnpm 参数校验与 `expected: {name, version}` 防掉包。
- **`plugin_manager` 工具**让 agent 也能操作插件管理，但要求 `danger-full-access` 或本次调用批准；批准不改变会话权限模式。
- **文档明确的安全提示**：已安装的 Host 代码"在宿主进程内运行，不受工作区沙箱限制"。
- **插件市场**：不是内置源，而是一份可自托管的 JSON 索引（`format: 1`）：插件列表含 name / 多语言 title、description / icon（内联 data: 或相对 URL）/ author / homepage / repository / metadata / versions（`version`、`publishTimestamp`、`source: {type:'npm', registry?} | {type:'git', url, commit: 40位, path?}`、`engines.dsh`）；支持 `metadata.categories/labels/sortKeys`（如 `github_stars`、`npm_weekly_downloads`）；发布者把它放任意静态主机，用户在"发现"页添加索引源；安装前确认框显示来源；DSH 不验证第三方声明的元数据，只校验格式。
- 附带：参考生成器 `apps/plugin-market-generator` 从纯文本列表生成索引（只读包数据，不执行代码）。

---

## 7. Agent 运行期动态插件（extensions 子系统）

来源：`docs/subsystems/extensions.zh.md`、`packages/extensions/*/src/index.ts`。

- `ctx.dynamicCordisRunner` 是**面向 agent 的动态插件注册表 + Host 半生命周期**：
  - `define()`：为 Session 定义插件并追加**不可变 Package**（源码 + 声明半区）；
  - `run(agent, pluginId, packageId, mode)`：激活；**未授权的 Client 半会等待用户批准**；整插件级授权覆盖后续版本（`approveFutureVersions`）；
  - `getClientCode(agent, pluginId, runId)`：只给**确切的活跃 run** 发 Client 源码；浏览器侧加载后 `settleUserRun` / `resolveRequestRun` 结算；
  - `invoke(pluginId, pluginRunId, method, args)`：只接受活跃 run，拒绝过期调用；
  - `reportRenderFailure` / `reportClientGuardFailure`：渲染或守卫失败上报；
  - `stop` / `undefine`：停止运行；`undefineFromPanel` / `stopFromPanel` 同时把状态变化排给模型下一步。
- GUI 插件自己也走 Cordis + 上述契约；插件可以在面板里显示、让用户审批、报告失败。
- 意义：**AI 可以在会话里现写现用插件**（工具 + UI），而不用发 npm 包；安全依赖审批与 run 身份，而非权限沙箱。

---

## 8. 安全模型与已知缺口（源码自述）

- `packages/client/script-realm/README.zh.md`：Script Realm"保留直接引用，**不是安全沙箱**"；隔离请求/能力匹配/环境复用尚未实现。
- `packages/client/script-realm-iframe/README.zh.md`："同源访问不提供恶意代码隔离"。
- Host 插件代码：直接跑在 Host 进程里，无工作区沙箱（`plugin-manager` 文档明说）。
- 市场索引：第三方元数据不做验证。
- 结论：DSH 面向开发者工具场景，信任模型是"安装/批准的代码 = 受信代码 + 事故隔离（run 身份/失败上报/审批）"，**不是**面向普通消费者的权限沙箱。我们要做面向作者的插件市场，必须比它更严格。

---

## 9. 对小说 App 的映射：借什么、改什么、避什么

我们的栈：Tauri 2 + Vue 3 + TS + pnpm monorepo + CodeMirror 6；macOS + Android 优先；桌面优先实现。没有 Electron/Node 主进程，JS 只跑在 WebView（以及 Worker）里；Host 能力在 Rust 侧。

### 9.1 直接借

| DSH 机制                                                                  | 我们的形态                                                                                                                                         |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cordis 式微内核：服务 + `inject` + 5 种事件分发 + `ctx.effect` 可逆副作用 | TS 应用层内核（`packages/kernel` 或直接采用 Cordis 4）                                                                                             |
| 一切皆插件                                                                | 标签页、侧栏、状态栏、命令面板、搜索面板、阅读模式、高亮、主题、AI 面板全部实现为"内置插件"，用同一套 API；Rust 只保留文件/索引/快照/AI 网关等原语 |
| Host / Client 双半包                                                      | `package.json` 的 `lore`（或 `dsh` 类似）字段声明 `main`（headless/worker 半）与 `client`（UI 半）；共享模块表（vue、CM6 由 editor 服务代理）      |
| 类型化 Slot + 5 种 kind（single/list/keyed/chain/hoc）                    | Vue 组件版的 `ctx.slots`：声明合并给 slot 提供类型；hoc 用来包裹/增强现有 UI（如给编辑区套一层专注模式）                                           |
| 主题 token + 图标注册                                                     | `ctx.theme.register({ tokens, icons })`、`ctx.theme.setTheme`                                                                                      |
| 可逆副作用                                                                | 插件禁用/卸载/热重载时自动清理所有注册（slot、命令、快捷键、CM6 扩展、事件、样式）                                                                 |
| 图同步式 HMR                                                              | dev：监听插件目录 + 重建后按 revision 重载 ESM bundle、级联依赖方、失败在插件页可重试；状态留在内核服务里（文档缓冲、标签、选区）                  |
| 组合层（profile/bundle/patch）                                            | v1 不做完整 YAML patch；先做"启用的插件列表 + 默认内置插件集 + 用户禁用覆盖"；v2 视需求加配置层                                                    |
| 插件管理 + JSON 索引                                                      | 先做本地目录安装 + 开发模式 link；再做插件仓库索引（可自托管 JSON，npm/git 源、engines、多语言元数据、图标）                                       |
| `scripts` 约定 & Agent 动态插件                                           | 后期：AI 在会话中写小工具/小面板插件，走"不可变版本 + 用户批准 + run 身份"                                                                         |
| 共享模块表 / release 守卫                                                 | 插件 bundle 只能 require 白名单共享模块；APP 版本变化后旧插件标记不兼容而不是硬跑                                                                  |

### 9.2 必须改

| 维度        | DSH                                            | 我们                                                                                                                                                                                                                                                                                                   |
| ----------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 渲染层      | React 18（client 插件直接 `require('react')`） | **Vue 3**。`ui-slots` 核心保持框架无关；组件即 Vue 组件/`defineComponent`；`ctx.slots.inject(...)` / `register(...)` 语义照搬                                                                                                                                                                          |
| Host 运行时 | Node.js 主进程（Electron 桌面 / CLI）          | 没有 Node 主进程：**受信插件 JS 跑在 WebView 主世界或 Worker**；Rust 提供 `@app/host` 桥（文件、索引、快照、加密、AI 网关）。Rust 不做第三方原生插件加载（安全/ABI 原因）；重逻辑插件可用 Worker/WASM                                                                                                  |
| 编辑器      | 无长文编辑器核心                               | 新增 `editor` 服务：注册 CM6 `Extension`、命令、装饰数据、光标/选区查询、事务提交；**IME 守卫**：组合期间冻结插件 decoration 重排；高亮/批注走高亮 provider；编辑器内核不认识 Vue                                                                                                                      |
| 安全模型    | 安装即受信；无权限沙箱                         | **双档**：受信插件（realm 内、可全 UI/编辑器扩展，manifest 列权限、安装明示）与受限插件（Worker + RPC，网络经 Rust 代理、域名白名单、可超时终止，移动端默认）；`ctx` 服务按权限逐项授权（fs scope、net、ui、editor、clipboard、shell 等）；插件市场人工/自动审核 + 签名；移动端插件按 `platforms` 降级 |
| 移动端      | 以桌面 Web/Electron 为主                       | Android 优先：WebView 里插件系统同构；受限档为默认；不使用 Node 专属模块；原生能力经 Tauri 插件                                                                                                                                                                                                        |
| 配置 schema | Schemastery + `cordis.patch.yml`               | 用 Schema（zod/valibot 或自研）做 settings 声明；配置存 JSON，不用 YAML patch（until power users need it）                                                                                                                                                                                             |
| 存储        | Session JSONL、SQLite                          | 文件真相（md/txt）+ SQLite 派生索引 + 快照；插件配置进 app data                                                                                                                                                                                                                                        |
| 插件分发    | npm / git                                      | 前期本地目录/zip/tar + 社区索引；后续 npm 源可选                                                                                                                                                                                                                                                       |

### 9.3 需要提前定下的接口草案（给 `plugin-api` 包）

**服务（ctx.\*）**：`workspace`（书库、书、章）、`documents`（缓冲、dirty、保存、事务、撤销组）、`editor`（CM6 扩展/命令/装饰/选区）、`commands`（命令注册/执行）、`keybindings`、`slots`（UI）、`theme`、`locale`、`settings`、`notifications`、`dialogs`、`status`、`ai`（工具注册/provider/上下文）、`automation`（对外 MCP/CLI 的命令总线）、`storage`（插件私有 KV）。

**Slot 草案**（Vue 版，5 种 kind 全保留，便于"改 UI"）：
`shell.titlebar.actions`（list）、`sidebar.left.top`（list）、`sidebar.left.panels`（keyed）、`sidebar.right.tabs`（list/keyed）、`editor.overlay`（list）、`editor.gutter`（list）、`editor.toolbar.actions`（list）、`editor.context-menu`（keyed）、`reading.page.overlay`（list）、`reading.toolbar`（list）、`statusbar.left|right`（list）、`settings.section`（list）、`settings.general.item`（list）、`command-palette.providers`（list）、`ai.chat.footer`（list）、`app.root.wrapper`（hoc，供主题/护眼/布局包裹）。

**插件包形态**：

```jsonc
// package.json
{
  "name": "lore-plugin-word-goal",
  "version": "1.0.0",
  "exports": { ".": "./dist/index.js", "./client": "./dist/client.js" },
  "lore": {
    "client": {
      "platform": ["desktop", "android"],
      "inject": ["lore-plugin-api"],
      "external": ["vue"],
    },
    "permissions": ["editor:write", "statusbar", "settings:own"],
  },
}
```

- `index.js`（headless/worker 半）：`export const inject = [...]`、`export function apply(ctx)`；
- `client.js`（UI 半）：工厂式注册，`apply(ctx)` 里做 slot/theme/command/editor 注册，全部返回 disposer / 走 `ctx.effect`。

### 9.4 关于内核：用 Cordis 4 还是自研薄内核？

| 维度      | 直接用上游 `cordis`（MIT，4.0.0-rc.16）             | 自研薄内核（照搬概念）      |
| --------- | --------------------------------------------------- | --------------------------- |
| 概念匹配  | 完全一致（inject/services/events/waterfall/effect） | 需自己实现并踩生命周期坑    |
| 成熟度    | DSH 生产使用 + 本地补丁（生命周期加固）；仍 RC      | 完全可控，但早期有 bug 风险 |
| 体积/依赖 | 需看 tree-shake 与浏览器适配                        | 最轻                        |
| 学习/调试 | 文档偏少（DSH 是最好的文档）                        | 自己说了算                  |
| AI 编程   | 两种方式 AI 都能写                                  | 同                          |

建议：**2 天 spike**：在 Vite + Vue 3 里跑 `cordis@4` 的最小 demo（ctx、inject、effect、waterfall、自定义事件、动态挂载/卸载 + 一个 slot 注册），同时评估 `@cordisjs/plugin-loader` 是否可用于浏览器端插件加载；不顺手就自研薄内核（约 800–1500 行以内）。结论写入 ADR。

### 9.5 落地顺序（建议）

1. **P0 内核与契约**：`packages/plugin-api`（类型、manifest schema、权限模型）、内核（ctx/services/events/effect）、`ui-slots` 核心（框架无关）+ Vue renderer、`editor` 服务与 CM6 扩展注册、`theme`/`locale`/`commands` 服务。
2. **P1 官方插件化**：把核心非必要功能（高亮、字数目标、专注模式、章节统计、阅读模式、AI 面板）拆成 workspace 内的官方插件，验证 API 足够；对标 DSH fixture 写插件测试。
3. **P2 加载与热重载**：本地插件目录加载器（ESM bundle，共享模块白名单）、manifest 校验、启停、开发态 watch + 级联重载、错误隔离与失败提示、安全模式。
4. **P3 打包工具链**：`create-lore-plugin` + `lore-plugin build`（tsdown/vite lib，自动 external 共享模块）+ 类型模板 + 测试 harness。
5. **P4 分发**：本地安装/更新/回滚；社区索引（JSON 格式参考 DSH，npm/git 源可后置）；签名与审核；移动端兼容性降级。
6. **P5 AI 专属**：插件注册 AI 工具 → 暴露到内部 Tool Registry/MCP；AI 动态写插件（不可变包 + 审批 + run 身份）。

---

## 10. 关键源码 / 文档索引

- 概念：`docs/cordis-primer.zh.md`、`docs/cordis-tutorial/`、`docs/cordis-api/`
- 架构与扩展点：`docs/architecture.zh.md`、`docs/cookbook/extension-cookbook.zh.md`、`docs/subsystems/extensions.zh.md`
- 客户端模块与 slot：`docs/subsystems/client-modules.zh.md`、`packages/client/modules/README.zh.md`、`packages/client/ui-slots/README.zh.md` + `src/index.ts`
- HMR：`packages/client/hmr/README.zh.md`、`vendor/hmr/`
- 插件管理/市场：`packages/boot/plugin-manager/README.zh.md`、`docs/user/guide/plugin-market.zh.md`、`packages/client/ui-plugin-manager/`、`packages/client/ui-plugin-market/`
- 动态插件（agent 写插件）：`packages/extensions/cordis-host-runner/src/index.ts`、`packages/extensions/cordis-client-runner/`、`packages/extensions/ui-cordis/`
- vendor 与补丁：`vendor/README.md`、`vendor/cordis/src/fiber.ts`
- 最小示例：`apps/web/tests/fixtures/plugins/fixture-layout-bottom/`（slot）、`fixture-settings-section/`（settings）、`fixture-icon-skin/`（theme/icons）、`fixture-forge-extension/`（toolbar/menu/slot）
- 我们的对照材料：`docs/research/agent-app-frameworks.md`（AI 编程 App 技术栈）、`docs/research/rune-feasibility.md`、`docs/research/oss-novel-software.md`

---

## 11. 结论

DSH 的插件设计验证了三件事，并且可以直接搬到我们的产品里：

1. **"万物皆插件 + 可逆副作用"能让 UI 和功能同时被插件修改**，关键是服务容器、事件（尤其 waterfall 拦截）和 slot 系统这三件套；UI 需要类型化 slot（含 hoc/chain）而不是只给几个固定挂载点。
2. **热重载是架构的自然结果**：注册都是可逆副作用 + 插件图由 Host 推送 + 依赖方级联重载；插件组件状态会丢，但文档/标签/选区这些内核状态不受影响。
3. **安全要按我们的用户重新设计**：DSH 信任模型是"安装/批准即受信"，面向作者的产品必须做权限声明 + 双档执行 + 审核签名 + AI 写入审阅；这正好和我们之前定的插件双档、AI propose-edit 架构契合。

需要改造的最大两处是：**Vue 3 渲染层（slot 核心保持框架无关）** 和 **无 Node 的 Tauri 运行时（JS 逻辑半在 WebView/Worker，原生能力走 Rust 桥）**。是否直接采用上游 Cordis 4 作为内核，留待 2 天 spike 后定。
