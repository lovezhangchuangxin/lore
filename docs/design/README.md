# 体验与验收

这里写“做成什么样才算过关”。每项都要能检查、能复现，结果记入发布检查单（`docs/development/release.md`，待写）。

| 文档 | 内容 | 级别 |
|---|---|---|
| [editor-parity.md](editor-parity.md) | 编辑体验验收表：小说结构、章节写作视图、普通文档视图、排版、高亮、手机预览 | 发版必过 |
| [native-feel.md](native-feel.md) | 原生手感的维度、指标与必须使用的系统能力 | 发版必过 |
| [ime-matrix.md](ime-matrix.md) | 中文输入法真机测试矩阵与已知风险 | **首轮真机验证 + 每次发版** |
| [performance-budgets.md](performance-budgets.md) | 启动、打字、切章、搜索、内存的预算 | 发版必过 |
| `visual-language.md` | 设计变量、字体、主题规范 | 待写 |

写法要求：

- 每条验收项都有编号和期望结果。
- 能写数字的地方必须写数字，不写“流畅”“不卡”“通过”。
- 已知的平台问题写明 issue 编号和记录日期。
- 实现方式变了只改“实现层”，不降低验收标准。
