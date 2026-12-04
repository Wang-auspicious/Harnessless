# Harnessless UI Style Guide

Harnessless 界面与视觉规范。具体 token 数值统一定义在 `src/renderer/src/styles/theme.css` 与 `src/renderer/src/styles/mp/accordee_yoji_theme.css`；本文件只定义**角色与规则**，不重复抄写具体色值。

整体气质保持**单色克制、安静让位**：中性灰度承担工作台骨架，彩色严格保留给真实状态（焦点环、破坏性操作、运行/失败圆点、Git 差异装饰）。工作台承载的是对话流、规格文档、Flow 与源码差异，自身壳层必须退居幕后。拿不准时按以下优先级选择：

- 优先用 **muted / accent / border**，而不是新加彩色。
- 优先用 **CSS 变量**，而不是硬编码十六进制色值。
- 优先复用已有基础原语，而不是手写孤立样式。

## Deep dives

只在任务涉及对应主题时展开阅读：

- [`styleguide/color.md`](./styleguide/color.md)：表面与前景配对表、Git 装饰色、列表行状态。选色或改列表态前必读。
- [`styleguide/components.md`](./styleguide/components.md)：按钮、原语选型表、Tooltip、图标、快捷键胶囊、表单、滚动条规范。
- [`styleguide/native-chat.md`](./styleguide/native-chat.md)：原生对话流字号梯度与文字颜色规范。改动对话流/Composer 前必读。
- [`styleguide/ux-rules.md`](./styleguide/ux-rules.md)：下方交互规则背后的原因说明。
- [`styleguide/ux-review-rubric.md`](./styleguide/ux-review-rubric.md)：页面与截图视觉评审清单。

## Tokens

- 颜色、字体、圆角、阴影与滚动条变量统一维护在样式 token 入口文件；禁止在组件 TSX 里硬编码已有变量能覆盖的十六进制色值。
- 新增 token 必须同时在亮色（`:root`）与暗色（`.dark`）中成对声明，再被组件引用。
- 需要轻染色或悬浮底色时，用 `color-mix(in srgb, var(--token) N%, var(--background))` 派生，保证亮暗双主题自动对齐，不另造新 hex。

## Color

Token 成对出现（**surface** 与满足对比度的 **foreground**），必须成对使用（完整对照见 [`color.md`](./styleguide/color.md)）：

- `background` = 应用画布；`card` = 抬起面板；`popover` = 浮层菜单；`input` = 仅限表单输入底色。
- `primary` = 单条流程里唯一的主确认操作，禁止用作装饰、hover 或次级按钮；`secondary` = 主按钮旁的次要同级按钮。
- `muted` = 弱化说明、时间戳、占位符、禁用态壳层，不得用于正文。
- `accent` = 列表行与幽灵按钮的悬停/激活底色，不得冒充实心按钮。
- `destructive` = 删除、丢弃、不可逆动作与真实失败态；绝不能用在「取消」。
- `border` = 所有 1px 细分割线；`ring` = 键盘 `focus-visible` 轮廓与选中光环，不得作为常驻装饰边框。
- `sidebar*` 仅用于左侧导航栏；`--git-decoration-*` 仅用于 Git 差异与文件状态，严禁借去表示普通任务状态。
- **List rows**：默认透明；悬停用侧栏/列表 accent 底色；当前激活行叠加 `data-current="true"`；禁止手写 `#ededed` / `#333333`。

## Typography

- 正文字体与等宽字体统一通过全局字体变量加载；路径、命令、commit SHA、文件名与终端输出一律使用等宽字体 `var(--font-mono)`。
- 常用层级：14px 正文与默认按钮、13px 侧栏条目与高密度行、12px 辅助说明与路径、11px 大写分类标签与元数据、10px 紧凑徽章。
- 对话流字号与配色遵循独立梯度，详见 [`native-chat.md`](./styleguide/native-chat.md)。

## Radius and elevation

- 圆角严格从基础 `--radius` 派生：按钮与输入框 `rounded-md`，卡片 `rounded-xl`，状态徽章 `rounded-full`。禁止随手造第四种圆角。
- 仅保留三层阴影/海拔，禁止堆叠第四层：
  1. `border` 细边线（默认覆盖绝大多数容器）；
  2. `shadow-xs` + 单变量边线（描边按钮与内嵌小卡片）；
  3. `shadow-floating`（脱离画布的浮层菜单、气泡与右下角提示卡）。
- 禁止在卡片里层层套卡片（例如大框套任务框再套报错框），非重复条目优先使用无框留白与细分割线排版。

## Components

- 优先复用现有基础原语，禁止在业务组件里重造无障碍/焦点行为（详见 [`components.md`](./styleguide/components.md)）。
- **Buttons**：`default` 留给唯一主操作；`secondary` 放旁边；`outline` 用于工具栏独立动作；`ghost` 用于图标按钮与行内触发器；`link` 用于段内跳转；`destructive` 严禁给「取消」。按钮尺寸必须匹配所在行高。
- **Status dots**：6px 状态圆点必须严格限定作用域（禁止宽泛后代选择器把 6px 圆点拉伸成 20px 红胶囊）。
- **Tooltips**：只用来给纯图标按钮或截断路径命名；已有可见文字标签的控件不要套 Tooltip，关键报错也不要藏在 Tooltip 里。
- **Icons**：统一使用一套线性图标尺寸（默认 16px，元数据与紧凑行 12–14px，空态大图除外），颜色继承父文字。
- **Shortcut chips**：按键提示必须匹配当前操作系统真实绑定（macOS `⌘`/`⇧`，Windows/Linux `Ctrl+`/`Shift+`），绝不给取消/关闭/纯链接加快捷键胶囊。

## UX rules

以下规则适用于所有 UI 改动（背景说明见 [`ux-rules.md`](./styleguide/ux-rules.md)，整页审查清单见 [`ux-review-rubric.md`](./styleguide/ux-review-rubric.md)）：

- **UI copy must not overclaim**：严禁在缺乏真实状态或回执时暗示「已完成 / 已验证 / 已修复」。进行中用中性过程词，只有拿到真实结果才用结果动词。文案简洁直白，去掉「请您 / 只需 / 轻松」类水词。
- **No synthetic chatter or empty triage cards**：禁止向主对话流注入无意义的「已派发小队…」占位提示气泡，也禁止把已自动恢复或可由 Bot 自处理的低级重试堆成人工待决卡片。点击「让 Bot 处理」必须直接派发执行，而不是只往输入框预填一段话让用户再敲回车。
- **Match in-flight feedback to duration**：0–100 ms 无反馈；100 ms–1 s 仅禁用防重复点击；1–3 s 禁用 + 轻加载态；3 s 以上或跨步骤任务显示阶段标签与进度。提前预留宽度，防止文字切换时按钮抖动。
- **Match siblings**：同一操作流里的相邻组件必须保持一致的图标、提交语义与交互节奏。
- **Fold arrows lead section headings**：可折叠标题统一把三角箭头放在标题左侧（展开向下、收起向右），让所有折叠箭头纵向对齐。
- **Keep the back-out path quiet**：取消、忽略、关闭、放弃一律低调处理（ghost 样式、无彩色、无快捷键胶囊），同时保持 `Esc` 可用。
- **Error boundaries over white screens**：所有动态拆包视图与侧边面板（Flow / 文件 / Tasks / Inbox / Thread）必须包裹在带 `resetKey` 的可恢复错误边界中，局部失败只降级本面板并提供一键重试，绝不整页白屏。

## Cross-platform

所有界面改动必须在 Windows（主力）、macOS、Linux 以及亮/暗双主题下表现一致：

- 禁止硬编码 `e.metaKey`，按平台切换 `metaKey` / `ctrlKey`，菜单快捷键用 `CmdOrCtrl`。
- Windows 下长路径与中文标题做好单行省略与 `min-width: 0` 约束，避免撑爆侧栏或顶栏。

## When this guide is silent

遇到本指南未明确覆盖的细节：

1. 先查看同一模块下相邻组件的实现并保持一致；
2. 再查 `theme.css` / `accordee_yoji_theme.css` 中是否已有现成语义 token；
3. 若仍无法决定，先向用户确认，不要凭感觉造新风格。
