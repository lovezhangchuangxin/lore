# 视觉语言与界面组件

桌面端的视觉基准是 Flutter 版 Lore 的默认浅色 / 深色主题：暖白纸面、克制的蓝色强调色、细边界和紧凑的工具密度。新增界面先复用这里的变量和组件，不另起一套配色或圆角风格。

变量定义在 `packages/ui/src/styles/tokens.css`，组件在 `packages/ui/src/components/ui/`。旧的 `--lore-*` 变量仍是公开主题层，编辑器与 Mod 可以覆盖。

## 颜色与角色

| 角色        | 变量                                         | 用途                                 |
| ----------- | -------------------------------------------- | ------------------------------------ |
| 画布        | `--lore-surface`                             | 编辑区与页面底色                     |
| 最低表面    | `--lore-surface-lowest`                      | 顶栏、标签栏、菜单、弹窗、底部动作表 |
| 低表面      | `--lore-surface-low`                         | 侧栏、工具轨、输入框填充             |
| 容器表面    | `--lore-surface-container`                   | 徽标、选中项的底色                   |
| 主色        | `--lore-primary`                             | 主操作、激活图标、焦点与选中描边     |
| 主色容器    | `--lore-primary-container`                   | 选中行、激活工具入口                 |
| 文本        | `--lore-on-surface`                          | 标题与正文                           |
| 次文本      | `--lore-on-surface-variant` / `--lore-muted` | 说明、路径、元信息                   |
| 边线        | `--lore-border` / `--lore-outline-variant`   | 分隔线、卡片描边                     |
| 错误        | `--lore-error` / `--lore-error-container`    | 破坏性操作、保存失败                 |
| 成功 / 警告 | `--lore-success` / `--lore-warning`          | 状态反馈                             |

悬停通过 `--lore-hover`（5.5%）和 `--lore-pressed`（9%）叠色表达，不写死新的灰色。

## 排版与密度

- 界面字体使用系统无衬线栈，`--lore-font-ui`；品牌字标使用内置的霞鹜文楷子集（`assets/fonts/LXGWWenKai-Brand.woff2`，OFL-1.1，许可证同目录）。
- 章节编辑与阅读使用随应用打包的霞鹜文楷（`LXGWWenKai-Regular.woff2`，OFL-1.1，按 GBK 字符集裁切，见下文[内置字体](#内置字体)）；用户导入的字体排在它前面，行为见[编辑器功能](../product/features/editor.md)。默认章节排版：正文 18px / 行高 1.55 / 字距 0.2px / 首行缩进 2em / 段间距 1.1em / 正文净宽 800px；章标题 1.35em、左对齐（可设居中）、下方留白 1.4em；正文每行下方有可关闭的浅色虚线信纸网格，空段只占一行高度、不叠加段距和网格。品牌字标加载只含 “Lore” 的 1KB 子集，不阻塞正文。
- 章节排版面板上方保留样张，下方分为正文、页面、信纸三组。手机上固定组别位置，短屏优先保留可滚动的控件。普通文档使用界面字体和独立的标题、列表、引用、表格、代码样式。源码统一使用等宽字体。
- 桌面书库树行高 30px，每级缩进 17px，展开符占 16px，类型图标 18px。深层缩进为名称与操作按钮留出空间，悬停可查看完整名称。书使用主色，卷使用次色，目录与文档使用次文本色。章节靠缩进对齐，省去重复的文件图标。悬停与选中底色铺满整行，当前文件名加粗，折叠后的所属分支以主色提示。
- 界面图标使用内部 SVG 图标表，默认 2px 线宽；`PanelMeta.icon` 可填图标名（如 `type`），未知字符串按文本字形回退。
- 桌面顶栏 46px、标签栏 38px（标签高 24px）、路径栏 38px、状态栏 34px、侧栏底栏 34px；菜单项 34px，桌面按钮 34px，弹窗主/次按钮 40px。
- 移动端顶栏 52px + 状态栏安全区，可点控件至少 40px，列表行至少 44px；安全区内边距放在顶栏、底栏和 sheet 上，不使用 `:hover` 表达触摸状态。键盘可见（`data-ime-visible="true"`）时隐藏底部上下文栏，避免挤压编辑区。
- Android 原生层把系统栏 / 刘海 / 输入法状态写入 `--lore-inset-*` 与 `data-ime-visible`，CSS 用 `--lore-safe-*` 取原生值和 `env(safe-area-inset-*)` 的较大值：横屏时顶栏避开状态栏且让出侧边刘海，手势条不遮挡底栏和 sheet；浅 / 深色切换时重新应用系统栏图标对比度。
- 圆角：按钮/输入/弹窗 8–10px、卡片/浮层 10–14px、行与标签 7px、菜单项 5px、药丸徽标 999px。仅菜单、弹窗、抽屉和浮层使用 `--lore-shadow`。
- 焦点环统一为 2px 实色主色：全局 `outline-offset: 2px`，菜单项、列表行和工具轨入口使用负偏移避免被裁切。

### 内置字体

打包的是霞鹜文楷 1.522 按 GBK 字符集裁切的版本：保留字体里能用 GBK 编码的全部码点，加 ASCII、Latin-1、通用标点、中文标点和全角字符，共 22,034 个码点、4.9MB（完整字体 8.0MB，解压后约 25.6MB）。依据是 15 本网络小说共 4,774 万个汉字的实测：这一档没有漏掉任何汉字，`祂` `炁` `箓` `犼` `曌` `龘` 等网文常用字都在；GBK 之外的字以扩展 A 为主，回退到字体栈里的系统字体。OFL 允许为 WebView 交付做子集并保留字体名，条件是不作为可安装的桌面字体分发。

字符表在 `scripts/fonts/lxgw-wenkai-gbk.txt`，每个码点一个字符。重新生成需要 Python 3 以及 `fonttools`、`brotli`（`pip install fonttools brotli`）：

1. 取回完整字体：`git show 230198b:packages/ui/src/assets/fonts/LXGWWenKai-Regular.woff2 > /tmp/LXGWWenKai-full.woff2`，或用上游同版本的文件。
2. 从字体重新生成字符表：

   ```python
   from fontTools.ttLib import TTFont

   cps = set(TTFont("/tmp/LXGWWenKai-full.woff2").getBestCmap())
   ranges = [(0x20, 0x7E), (0xA0, 0xFF), (0x2000, 0x206F), (0x3000, 0x303F), (0xFF01, 0xFF60)]
   keep = set()
   for c in cps:
       try:
           chr(c).encode("gbk")
           keep.add(c)
       except UnicodeEncodeError:
           pass
   keep |= {c for c in cps if any(lo <= c <= hi for lo, hi in ranges)}
   open("scripts/fonts/lxgw-wenkai-gbk.txt", "w", encoding="utf-8").write("".join(map(chr, sorted(keep))))
   ```

3. 裁切（这个字体几乎没有 TrueType 指令，去不去 hinting 体积一样，所以保留）：

   ```bash
   pyftsubset /tmp/LXGWWenKai-full.woff2 --text-file=scripts/fonts/lxgw-wenkai-gbk.txt \
     --flavor=woff2 --layout-features='*' --name-IDs='*' --name-legacy --name-languages='*' \
     --notdef-outline --output-file=packages/ui/src/assets/fonts/LXGWWenKai-Regular.woff2
   ```

4. 核对：字符表 22,030 个码点，字体 cmap 22,034 个（排版闭合会多带几个），文件约 4.9MB；跑 `pnpm exec playwright test e2e/typography.spec.ts e2e/chapter-layout.spec.ts`，再在应用里看一眼正文。

- 动效时长 120–180ms，`--lore-ease` 为统一缓动；`prefers-reduced-motion` 下关闭过渡和抽屉动画。

## 桌面布局

| 区域         | 默认  | 范围 / 规则                                         |
| ------------ | ----- | --------------------------------------------------- |
| 左侧栏       | 276   | 220–420，可收起；宽度以拖动结束后的值为准           |
| 中间编辑区   | 弹性  | 至少 480px；两侧同时拉大时优先压缩右侧面板          |
| 右侧面板内容 | 320   | 240–480；窗口宽度小于 1180px 时折回工具轨           |
| 最右工具轨   | 50    | 固定；面板入口显示图标与文字                        |
| 分隔条命中区 | 9 / 7 | 左 / 右；视觉为 1px 线，悬停、聚焦、拖动时 2px 主色 |

- 分隔条支持鼠标拖动、方向键（16px，`Shift` 为 64px）、双击恢复默认；拖动中 `Escape` 取消。
- 左栏收起状态与两侧宽度保存在 `localStorage` 的 `lore.layout.panes.v1`；宽度在松手或键盘调整时写入，不按书库区分。
- 窄窗口下点击工具轨入口会以浮层展开面板，不改变正文宽度，也不覆盖已保存的面板宽度；关闭后下一次点击可再次打开，窗口变宽时自动停靠。
- 没有 `app.panels` 条目时不显示工具轨和右侧区域。

## 自建组件

`packages/ui` 不依赖第三方 UI 组件库或图标库。基础组件保持小而完整，先被两个以上界面复用再通用化。

| 组件            | 职责                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `UiIcon`        | 内部 SVG 图标表（`icons.ts`），统一线宽和尺寸                                                                            |
| `UiButton`      | primary / secondary / ghost / danger / danger-ghost，两档高度                                                            |
| `UiIconButton`  | 带可访问名称的图标按钮，支持选中态与禁用态                                                                               |
| `UiMenu`        | 锚定菜单：边缘翻转、点击外部关闭、方向键 / Home / End / 字母跳转、Esc 返还焦点、Tab 交还下一个控件；禁用项不进入焦点序列 |
| `PaneSeparator` | 可拖拽分隔条：指针捕获、键盘调宽、双击复位、取消拖动、卸载时取消预览                                                     |
| `UiSheet`       | 移动端底部 sheet 外壳，接入 `useModalFocus` 的焦点陷阱、Esc 关闭与焦点归还                                               |

对话框（`PromptDialog`、`ConfirmDialog`、`DiscardChangesDialog`、`NormalizeFormatDialog`、`MobileActionSheet`、`ImportReportDialog`）以及 `UiSheet` 都通过 `useModalFocus` 管理焦点陷阱与 Esc 关闭（输入法组字中的 Esc 不关闭），关闭后焦点归还触发者。拖动分隔条、关闭面板、收起侧栏后同样把焦点移到对应的工具轨入口或展开按钮，不落回 `<body>`。

## 移动端

移动端沿用同一套颜色、圆角、图标和控件，不复制桌面三栏：

- 书库顶栏显示当前书库名、新建或导入入口和“更多操作”。“书架 / 文件”固定在顶栏下方，切栏不增加返回层级。空分栏直接提供可用的新建和导入操作，省去重复的顶栏加号。
- 书架单列显示书名和章数，书名完整换行，章数靠右对齐。文件列表在同一层显示目录、文档和书，以图标区分类型。两栏共用页面底色、左右边距和细分隔线，书库与目录的操作热区至少 44px。
- 书名只在书页面顶栏出现一次。“正文”显示章数、打开正文、新建章节及按卷分组的目录。“资料”使用普通目录的文件列表和新建入口，避免长篇作品把书内文档推到数百章之后。
- 普通目录逐级进入，标题上方显示父路径以区分同名目录。章节和文档全屏显示。顶栏最右侧固定为笔或眼睛，控制是否允许输入。阅读和编辑沿用同一排版。
- 弹层统一为底部 sheet，使用 `UiSheet` 管理焦点陷阱与 Esc 关闭，带安全区留白和键盘不遮挡的编辑区；关闭弹层或保存确认后焦点回到触发入口。
- 窄窗口右栏浮层带圆角、内边距和阴影，不盖住工具轨；点击工具轨可切换或关闭面板，`Escape` 关闭后焦点回到对应入口。

## 验收

- 新增或修改桌面界面时，在 1440×900、1200×800、1024×768、900×600 下检查浅色 / 深色，并与参考桌面应用对照主要表面、字号层级、控件高度和间距。
- 键盘可到达菜单、分隔条、弹窗与工具轨；焦点可见，弹窗关闭后焦点归还触发者。
- 不把颜色、圆角和控件高度写死在业务组件里；需要扩展时先补变量或基础组件。
