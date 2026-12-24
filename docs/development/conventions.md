# 目录与测试约定

## 目录

- `src/` 只放生产代码；`src/index.ts` 只做公开导出，不放实现。
- 文件变多后按职责 / 领域建子目录（如 `kernel/src/loader/`、`ui/src/components/`、`ui/src/workbench/`）；小包保持扁平，不造空目录。
- 不使用 `utils/`、`helpers/`、`common/` 这类含义不清的目录。
- 只在开发 / 构建期运行的 Node 脚本放 `apps/app/scripts/`，不混入 WebView 的 `src/`。
- 生成的类型放 `packages/host/src/generated/`，不手改、不移动。

## 测试

- **前端单元测试**：`src/**/__tests__/*.test.ts`，优先与被测模块同目录；测试 import 使用相对路径指向 `../`。
- **fixture**：放在使用它的 `__tests__/fixtures/` 下。
- **跨模块集成测试**：需要时放包级 `tests/`。
- **端到端测试**：根目录 `e2e/`，按领域拆成 `*.spec.ts`；共享的 Tauri mock 放 `fixtures/`，通用操作放 `helpers.ts`。
- **Rust**：单元测试用模块内 `#[cfg(test)] mod tests`（默认内联；测试多时用 `mod tests;` 拆到同模块目录 `tests.rs`，如 `crates/lore-mods/src/tests.rs`）；集成测试放 crate 根 `tests/`，只测公开 API（如 `crates/lore-core/tests/*.rs`）。
- `vitest.config.ts` 的 `include` 覆盖 `packages/*/src`、`apps/*/src`、`apps/*/scripts`、`mods/*/src`；新增测试目录时同步更新。

## 当前布局

```text
apps/app/
  src/                  WebView 生产代码
    __tests__/          应用侧单元测试
  scripts/              开发 / 构建脚本与测试
  src-tauri/src/
    commands/           Tauri 命令：vault、library、data、mods（仅平台装配）
crates/lore-mods/src/   官方 Mod 同步、读取与 tests.rs
packages/kernel/src/
  loader/               Mod 加载（URL import、注册脚本执行 / 串行队列、导出规范化）与 Blob 执行器
  __tests__/            单元测试与 fixtures
packages/editor-kernel/src/
                        core.ts（EditorCore）、chapter.ts（章节语法）、decorations.ts（装饰聚合）
  __tests__/            单元测试
packages/ui/src/
  components/           外壳、对话框与 EditorMount 等组件
    desktop/            桌面顶栏、侧栏、标签、路径栏、工具轨与状态栏
    mobile/             移动端页面视图、列表行、编辑栏与底部 sheet
    ui/                 自建基础组件（UiIcon / UiButton / UiIconButton / UiMenu / UiSheet / PaneSeparator）
  styles/               主题 token 与 base / ui / desktop / mobile 样式
  workbench/            状态、桌面布局、移动导航、动作、格式化与对应单测
  __tests__/            运行时单元测试
mods/<name>/src/        官方 Mod 源码
  __tests__/            单元测试
```
