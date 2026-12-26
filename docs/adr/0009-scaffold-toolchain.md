# ADR-0009: 脚手架工具链选型

## 背景

`architecture/monorepo.md` 的搭建顺序第 1–3 步要落地根配置、`apps/app` 和最小流程，其中多项工具链留了“或 / 待定”：库构建、lint、schema、Rust → TS 类型生成、Markdown 解析器。项目规则是依赖优先取最新稳定版，只有在实际不兼容时才降级，并把版本固定进仓库。

搭建脚手架时（2026-12-22）对候选做了兼容性验证，结果如下。

## 决定

### 1. 版本策略与唯一降级：TypeScript 6.0.3

- 依赖默认取 npm / crates.io 最新稳定版，并在 `pnpm-workspace.yaml` 的 `catalog` 中集中固定。
- **TypeScript 取 6.0.3，不取最新的 7.1.2**：
  - `vue-tsc@3.4.4` + `typescript@7.1.2` 实测 `vue-tsc --noEmit` 崩溃：`ERR_PACKAGE_PATH_NOT_EXPORTED`（`typescript` 7 不再导出 `./lib/tsc`）；`vue-tsc@3.4.4` + `typescript@6.0.3` 实测通过。
  - `typescript-eslint@8.77.0` 的 peer 范围是 `typescript >=4.8.4 <6.1.0`，同样不支持 TS 7。
  - Vue Language Tools v4（基于 TS 7 content mapper）仍是 `4.0.0-alpha`，不采用。

### 2. 前端与库

| 领域              | 选型                                                              | 版本                            | 理由                                                                                                                                                             |
| ----------------- | ----------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 运行时            | Node.js LTS                                                       | 26.x（本机 26.11.1）            | Vite 8 / Vitest 5 / tsdown 0.23 都支持 Node 26；`engines.node >= 26.11.1`                                                                                        |
| 包管理            | pnpm                                                              | 12.30.1                         | `packageManager` 固定；`catalog` 管版本，`overrides` 解决 CodeMirror 重复实例                                                                                    |
| 框架              | Vue + `@vitejs/plugin-vue` + `vue-tsc`                            | 3.5.48 / 6.1.2 / 3.4.4          | 与 TS 6.0.3 组合实测通过                                                                                                                                         |
| 应用构建          | Vite                                                              | 8.4.5                           | Rolldown 内核；构建 target 对齐 WebView 基线（Chrome 119 / Safari 17.4）                                                                                         |
| 库 / Mod 构建     | **tsdown**                                                        | 0.23.11                         | 基于 Rolldown，和 Vite 8 同内核；支持 `keepNames`、sourcemap、external，符合 ADR-0008 的 Mod 构建预设。不选 tsup（esbuild 内核不同、`keepNames` 需另验）         |
| 测试              | Vitest + happy-dom + `@vue/test-utils` + Playwright               | 5.1.2 / 21.0.4 / 2.6.0 / 1.66.1 | 单测与组件测试用 Vitest；浏览器级端到端用 Playwright；`@vue/test-utils` 已定版，组件测试接入时启用                                                               |
| 检查 / 格式化     | **oxlint + oxfmt**                                                | 1.99.0 / 0.84.0                 | 项目决定。注意：oxlint 对 `.vue` 只能解析 `<script>`，模板级规则尚不完整，后续跟上游进展补强                                                                     |
| 依赖边界          | dependency-cruiser + `scripts/check-rust-deps.mjs`                | 18.9.1                          | 强制 `monorepo.md` 的依赖规则：只有 `host` 引用 Tauri、`editor-kernel` 不依赖 Vue / host；Rust 侧用 `cargo metadata` 禁止 `crates/*` 依赖 Tauri                  |
| Schema            | **Zod**                                                           | 4.6.7                           | 内置 `z.toJSONSchema()`、支持 Standard Schema V1，生成 Mod 清单 / 整合包 / slot 的 JSON Schema 最省事。Valibot 1.6.0 体积更小，但 JSON Schema 需要额外包，暂不选 |
| Markdown / 编辑器 | `@lezer/markdown`、`@codemirror/lang-markdown`、CodeMirror 6 各包 | 1.8.3 / 6.5.3 / 6.x             | GFM 扩展内置。`@codemirror/view` 通过 `pnpm-workspace.yaml` 的 `overrides` 固定为 6.44.4，避免多个 CM6 实例（`@codemirror/commands` 默认会解析到另一份）         |

### 3. Tauri 与 Rust

- Tauri 取 2.x 稳定线的 `tauri@2.13.1`、`tauri-build@2.8.1`、`@tauri-apps/cli@2.13.1`、`@tauri-apps/api@2.13.0`；Tauri 3 仍是 alpha，不采用。
- 本阶段插件：`tauri-plugin-dialog@2.9.0`、`tauri-plugin-log@2.10.2`、`tauri-plugin-single-instance@2.5.5`（仅桌面目标）。插件 JS 包同样只允许在 `@loreapp/host` 引用。
- Rust 使用稳定版 1.98.1（`rust-toolchain.toml` 用 `stable` 频道并固定组件 / Android targets，`Cargo.toml` 的 `rust-version = 1.98.1` 提供下限），edition 2024。
- **Rust → TS 用 ts-rs 12.0.1**：稳定版，生成纯类型到 `packages/host/src/generated/`，`HostBridge` 手写 invoke 包装。不选 tauri-specta：1.0.2 是 2023 年的旧版本，当前维护线 `2.0.0-rc.30` / `specta 2.0.0-rc.29` 仍是 RC，会引入第二个 RC 依赖（Cordis 已是必要的 RC）。
- 文本处理：`encoding_rs@0.8.44` + `chardetng@1.0.0`；原子写用标准库临时文件 + 重命名；哈希 `sha2@0.11.3`。
- 后续按需接入：`rusqlite@0.44.0`（bundled + FTS5）、`notify@9.0.1`、`tokio@1.55.0`。

### 4. 目录与命令

- 实际结构、根脚本和命令见 `AGENTS.md` 的“常用命令”与 `docs/development/getting-started.md`。
- 根检查入口 `pnpm check`：格式检查 → oxlint（`--deny-warnings`，2026-12-26 起）→ 依赖边界 → Rust 依赖边界 → `cargo fmt --check` → `cargo test --workspace` → 类型检查 → 前端单测 → `cargo clippy -D warnings`。

## 理由

- 只对实测不兼容的 TypeScript 降一个大版本（7 → 6），其余依赖全部取最新稳定版，减少未来的升级积压。
- tsdown、Vite 8 同为 Rolldown 体系，后续 Mod 构建预设和 Web 构建可以共享认知与配置方式。
- ts-rs 只负责类型生成，不绑定 Tauri 的 invoke 包装，`@loreapp/host` 仍是唯一接触 Tauri 的包。
- Zod 与 ts-rs 都是生成契约的工具，字段仍以 Rust / Zod 代码为准，文档不重复字段清单。

## 后果

- 好处：已接入的工具链都有当日实测版本（仅写入 catalog、尚未接入的 tsdown、Zod、`@lezer/*`、`@vue/test-utils` 在接入时再实测）；`pnpm check` 一条命令覆盖主要门禁；类型从 Rust 单向生成到 host，减少手写偏差。
- 代价：TypeScript 暂时落后一个大版本，需要等 Vue 工具链支持 TS 7 后补一次升级；oxlint 对 Vue 模板的规则覆盖不足，模板问题主要靠 `vue-tsc` 与测试兜底；tsdown 仍是 0.x，需要精确锁版本。

## 备选方案与否决理由

| 方案              | 否决理由                                                                     |
| ----------------- | ---------------------------------------------------------------------------- |
| TypeScript 7.1.2  | `vue-tsc` 3.4.4 实测崩溃；typescript-eslint peer 不支持                      |
| tauri-specta      | 稳定线停在 2023 年，现行维护线仍是 RC                                        |
| tsup              | esbuild 内核，与 Vite 8 的 Rolldown 体系不一致；tsdown 覆盖相同需求          |
| Valibot           | 体积更小，但 JSON Schema 生成要另装包；Zod 4 内置，生态更成熟                |
| ESLint + Prettier | 模板规则更全，但项目决定采用 oxlint + oxfmt；边界检查交给 dependency-cruiser |
| Tauri 3 alpha     | 非稳定版，不用于脚手架                                                       |

## 重评触发条件

- Vue Language Tools v4 / `vue-tsc` 稳定支持 TypeScript 7 后：单独提 PR 升级 TypeScript，并跑输入法、性能与全量 `pnpm check`。
- oxlint 的 Vue 模板规则支持成熟，或现有 oxlint + `vue-tsc` 漏检导致问题时：重评 lint 规则集或引入补充检查。
- `@codemirror/*` 包之间不再出现重复实例时：移除 `overrides`。
- Cordis 发布稳定版或 ts-rs / tsdown 出现不兼容升级时：按现有 ADR-0008 与本文规则单独提 PR。

## 参考

`docs/architecture/monorepo.md`、`docs/adr/0008-cordis-integration.md`、`docs/development/README.md`、`docs/architecture/data-model.md`
