# Color roles in detail

[`docs/STYLEGUIDE.md`](../STYLEGUIDE.md#color) 的详细色彩角色手册。具体变量数值维护在 `src/renderer/src/styles/theme.css` 与 `src/renderer/src/styles/mp/accordee_yoji_theme.css`（`:root` 与 `.dark`），本文件只规范角色与禁忌。

## Role table

色彩 token 永远以 **surface + foreground** 满足可读对比度的成对形式使用：

| Role                                     | Use it for                                   | Don't use it for                            |
| ---------------------------------------- | -------------------------------------------- | ------------------------------------------- |
| `background` / `foreground`              | 应用主画布、默认正文文字                     | 卡片、浮层、侧栏（各有专用表面）            |
| `card` / `card-foreground`               | 抬离画布的独立面板、信息块                   | 整页底布                                    |
| `popover` / `popover-foreground`         | 下拉菜单、浮层选择器、悬停卡片               | 行内普通区块                                |
| `primary` / `primary-foreground`         | 单条流程中唯一的主确认操作（提交、确认）     | 装饰性色块、悬停态、次级按钮                |
| `secondary` / `secondary-foreground`     | 主按钮旁边的低强调同级操作                   | 流程里的主确认操作                          |
| `muted` / `muted-foreground`             | 弱化说明、时间、副标题、占位符、禁用壳层     | 长段正文、主按钮                            |
| `accent` / `accent-foreground`           | 幽灵按钮与列表行的悬停/激活底色              | 实心强调按钮（应使用 `secondary`）          |
| `destructive` / `destructive-foreground` | 删除、清空、不可逆操作按钮与真实错误态       | 「取消 / 关闭」按钮（取消不是破坏性操作）   |
| `border`                                 | 所有 1px 细分割线、输入框轮廓、卡片边线      | 强聚焦强调（那是 `ring`）                   |
| `input`                                  | 仅限表单输入控件底色                         | 表单控件之外的任何容器                      |
| `ring`                                   | 键盘 `focus-visible` 轮廓与选中光环          | 静态常驻装饰边线                            |
| `sidebar` (+ variants)                   | 左侧导航栏（Bots 与 Projects 树）及其行项    | 主对话区、右侧面板                          |
| `editor-surface`                         | 规格文档编辑器、代码/差异查看器底面          | 外围导航壳层                                |

`sidebar*` 族变量仅限左侧栏内部，防止侧栏的悬停、选中与分隔线混入右侧主画布。`editor-surface` 在暗色模式下略深于普通画布，专门承载文档与源码视图。

## Git decoration colors

文件变更树、Diff 行状态与候选分支状态统一使用 `--git-decoration-*` 语义变量（`added`、`modified`、`deleted`、`renamed`、`untracked`、`copied`、`ignored`），与主流代码编辑器习惯一致。

这些变量**只能用于 Git 文件与差异状态**，严禁挪用去画 Bot 运行态、任务优先级或普通标签。对话流内嵌 Diff 块的背景与文字使用独立的 diff 表面与文字变量，确保亮暗主题下对比度达标。

## List rows: hover, selected, current

侧栏 Bots/Projects 行项、命令面板选项、Task 列表行与 Inbox 列表行统一遵守以下四态：

- **Idle**：透明底色。
- **Hover**：使用 `accent`（侧栏内使用 `sidebar-accent`）。
- **Keyboard-selected**：在浅色浮层/弹窗里禁止仅靠极浅的平铺 `accent` 表示键盘光标（容易融进白底消失），应使用 `color-mix` 叠加轻微内描边提高辨识度。
- **Persistent current / active row**（当前打开的 Bot 对话或线程行）：使用激活底色并附加 `data-current="true"`，方便样式与自动化测试区分持久选中与临时悬停。
- **Don't**：禁止在组件里硬写 `#ededed`、`#333333` 或另造一套「selected」硬编码颜色。

## Color mixing

需要浅色底纹（例如 12% 强调色悬停底）时，用 CSS `color-mix` 基于现有语义变量计算，不引入新 hex：

```css
background: color-mix(in srgb, var(--primary) 12%, var(--background));
```
