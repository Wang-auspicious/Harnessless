# Screen UX review rubric

用于评审 Harnessless 任意页面、真实 Electron 截图或原型改动。核心规范见 [`docs/STYLEGUIDE.md`](../STYLEGUIDE.md#ux-rules)。一次合格的审查应把影响最大的体验摩擦排在最前面，并给出可直接落地的精确修改项。

## Review output format

1. **Top fixes**：最能立刻提升当前页面质量的 3 项改动。
2. **Friction notes**：点名具体 UI 元素，指出杂乱、对齐偏差、误导文案、焦点丢失或流程断点。
3. **Suggested changes**：给出布局、层级、控件、文案、空态/错误态与折叠策略的精确修改。
4. **Keyboard and speed check**：高频主流程是否能在 1–2 步内完成，默认焦点与 `Enter`/`Esc` 行为是否正确。
5. **Follow-up links or states**：检查是否缺少直达记录入口（如「查看线程记录」）、配置入口或持久错误恢复按钮。

## What to judge

- **Progressive disclosure（渐进披露）**：高频主操作放在顺手位置，低频维护与历史失败记录收进折叠区或次级菜单；侧栏单个 Bot 下展示的活跃工作线程设置上限并支持隐藏休眠线程，防止左侧栏堆满上百条噪音。
- **Action hierarchy（操作层级）**：主操作一眼可见；次级与低频动作不和主操作抢视觉权重。
- **Click count（点击步数）**：信息已经齐全时直接执行，砍掉多余中转确认（如「让 Bot 处理」直接派发而非预填输入框）。
- **Default focus（默认焦点）**：弹窗与命令面板打开后自动聚焦到最可能输入或确认的元素；`Esc` 稳定退出。
- **Alignment（对齐与信息密度）**：文字左对齐便于扫读，数字、计数、耗时与具体到分钟的时间戳右对齐；整页存在清晰的视觉网格。
- **Copy quality（文案诚实度）**：消灭错别字、官话和水词；未经真实运行验证的结果绝不写「已验证 / 已完成」；Task 标题必须提炼清晰主题，禁止直接把用户长提示词生硬截断 100 字当标题。
- **Living document over fragmented forms（活文档优先）**：同一任务组的多条子任务合并在同一份按时间顺序推进的连续文档中展示，减少切来切去的列表跳转和碎片表单。
- **Empty and error states（空态与错误态）**：局部渲染出错只降级当前面板并给出重试按钮，绝不触发整页白屏；404 或尚未生成 Diff 时给自然说明，不直接抛原始 HTTP 报错。
- **Cards and containers（克制容器）**：避免卡片套卡片、圆角矩形满天飞的 AI slop 堆砌；优先用留白、字重和 1px 细线建立层级。
- **Animation（克制动效）**：动效只为表达展开/收起的连续性，不炫技；尊重 `prefers-reduced-motion`。
- **Real data stress check（真实数据压测）**：必须用真实含多项目、长标题、历史重试的隔离克隆 SQLite 状态库截图审查，不能只在空库或两条假数据下自嗨通过。
