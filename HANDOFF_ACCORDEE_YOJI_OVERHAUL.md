# Harnessless (harnessless) UI 全面重构与文档交付交接规范

> **交接目标**：将当前分支 `fix/bot-workspace-recovery` 上由 Codex (`01a227b7-e8c0-7da0-b07c-3aebe8ca1b3f`) 实现的粗糙前端界面（特别是「交付现场」、对话流、Bot 分工、白板框架图与各工作台页面），全面重构为 **Accordee 级工作台外壳与表面语言 × firecrawl/yoji 级右侧对话流与交付流可视化**，严格保留「人类只需与单一主 Agent（工程总管）沟通」的核心产品哲学，通过全部编译/回归/视觉截图验收，重写新版 `README.md`，并推送全部提交至 GitHub。

---

## 1. 背景上下文与必读参考源（绝对路径）

接手 Agent 开展编码前，必须先核对以下原始资料，确保像素审美、交互细节与产品约束零偏差：

| 来源 | 路径 / 地址 | 关键价值 |
| --- | --- | --- |
| **Codex 原开发记录（反面教材与业务背景）** | `C:\Users\zjz65\.codex\sessions\2026\11\29\rollout-2026-11-29T06-31-34-01a227b7-e8c0-7da0-b07c-3aebe8ca1b3f.jsonl` | 了解后端真实三仓交付、复工会议、白板、独立复验数据结构；理解用户痛点（不要空壳、不要点阵、分支不用 `codex/` 前缀、单主 Agent 入口）。 |
| **AGY Accordee 1:1 像素还原对话** | `C:\Users\zjz65\.gemini\antigravity\brain\904f312b-acbb-4a7b-a5ab-fe7da834fe2b\.system_generated\logs\transcript.jsonl` | 确认 Accordee 全站视觉基线与产品模块定义。 |
| **本地 Accordee 1:1 镜像（已 gitignore）** | `d:\Desktop\Courses_27\SE\Software-factory\accordee-demo-clone\` | 重点看：`ACCORDEE_GUIDE.md`、基线截图 `verify-shots/baseline/*.png`（`01-agents-rune.png`, `03-agents-prev-chat-demo.png`, `06-home-dashboard.png`, `06-dark-mode.png`, `07-inbox.png`, `08-messages.png`, `10-meetings.png`, `11-tasks.png`, `13-whiteboards.png`, `17-whiteboard-detail.png`）以及原始 CSS token `mirror/static/_next/static/immutable/chunks/0pw4l_bdgkhgf.css`。 |
| **firecrawl/yoji 仓库（对话流/交付流标杆）** | 上游：`https://github.com/firecrawl/yoji.git`<br>已浅克隆：`C:\Users\zjz65\.gemini\antigravity\brain\827e5fa2-cd7d-4ac5-94cf-ac9a5ae5b802\scratch\yoji` | **重点必看**：<br>1. `docs/hero.webp`（右侧对话流视觉圣经：头部状态栏、右对齐用户气泡、无边框正文、横向媒体缩略图网格、`[Avatar A] → [Avatar B]` 内联接力行、`Decision` 决策卡片、底部 `Working...` 状态行）<br>2. `docs/cards.md`（`yoji:ship` / `yoji:ask` 卡片状态机与折叠收据规范）<br>3. `src/renderer/src/Agents.css`（`.ag-doc`, `.ag-you`, `.ag-bubble`, `.cap-face`, `.cap-card`, `.cap-card.settled`, `.cap-card-pics`）<br>4. `src/renderer/src/AgentPanel.css`（`.ya-panel`, `.ya-ph`, `.ya-wk`, `.ya-sum`, `.ya-wk-body`, `.ya-st`, `.ya-card`, `.ya-ctx`） |
| **Codex 现版丑陋截图（改动前基线）** | `evidence/协作交付复跑/现场/Slash-会议-1440-light.png`<br>`evidence/协作交付复跑/现场/age-白板-1440-light.png`<br>`evidence/整项目交付记录/graphlens/交付现场.png` | 直观暴露现版五大视觉顽疾：<br>1. 对话与会议发言未渲染 Markdown（原始 `**加粗**` 与反引号裸露）<br>2. 满屏原生 `<details>` + 丑陋 `<select>` + 墨绿按钮 `#205441` + 大坨原始 JSON `<pre>` 墙<br>3. 多 Agent 协作与派工完全没有流向感（缺少 Yoji 式 `A → B` 接力与卡片层级）<br>4. Excalidraw 白板箭头直接穿刺文字框、深灰粗边框 + 刺眼淡黄底色<br>5. 左侧对话流只是纯左竖线文字清单，毫无聊天/交付节奏感 |
| **本轮真实迭代与实测证据（写 README 必读）** | `docs/2026-11-29-迭代与实测记录.md`<br>`evidence/协作交付复跑/`<br>`evidence/整项目交付记录/`<br>`evidence/三仓协作交付/` | 全部真实提交 SHA、独立克隆验收结果与未通过项的原始口径，严禁捏造任何数字。 |

---

## 2. 当前仓库状态与已完成的工作

- **工作目录**：`d:\Desktop\Courses_27\SE\Software-factory`
- **当前分支**：`fix/bot-workspace-recovery`（领先 `main` 52 个提交，远程为 `origin/fix/bot-workspace-recovery` -> `https://github.com/Wang-auspicious/Harnessless.git`）
- **最近基线提交**：`2060811 补全真实项目的复工记录、桌面复验和交付现场归档`
- **分支命名硬约束**：用户明确禁止使用 `codex/` 分支前缀；直接在当前 `fix/bot-workspace-recovery` 分支上提交并推送（推送前确认是否也需要同步或保持当前分支，按用户指令“全部推送 GitHub”，确保当前分支所有新提交全部推送到 `origin`）。

### 已在工作区完成的 Step 1–2（未提交，可直接延续）

1. **新增 `renderer/src/styles/mp/accordee_yoji_theme.css`**
   - 已建立完整的 Accordee 亮/暗表面 token（Light：`#ffffff` / `#fafafa` / `#f4f4f5` / `#f0f0f1` / `#09090b` / `#52525b` / `#71717a` / `rgba(0,0,0,0.09)`；Dark：`#0a0a0a` / `#0f0f10` / `#171717` / `#1f1f22` / `#fafafa` / `#a3a3a3` / `#8a8a8a` / `rgba(255,255,255,0.10)`）。
   - 已建立 Yoji 流式卡片与对话变量（`--yj-panel`, `--yj-section`, `--yj-sec`, `--yj-card`, `--yj-hl`, `--yj-b1`, `--yj-b2`, `--yj-sh-card`, `--yj-green/red/amber/blue` 及其 soft 变体）。
   - 已覆盖侧边栏（彩色圆角星芒品牌徽标、Accordee 搜索栏质感、圆角激活项与计数胶囊）、Home 首页单总管居中 Hero + Accordee 标志性微光彩虹渐变边框输入盒（`.mpw-composer`）、Workspace Suite 共享卡片/标签/Dashboard/Inbox/Whiteboard 卡片、`.cds-decision-card` / `.cds-bot-work` 的 Yoji 卡片基础皮肤，以及共享语法着色 Unified Diff 样式（`.yj-diff-block`, `.yj-diff-line.is-add/is-del/is-hunk/is-meta`）。
2. **修改 `renderer/src/styles/mp/index.ts`**
   - 在样式级联最末尾引入 `import './accordee_yoji_theme.css';`。
3. **修改 `renderer/src/components/v4/CdsIcon.tsx`**
   - 为 `StarburstMark` 新增 `prismatic?: boolean` 属性，渲染 Accordee 风格的 8 瓣彩虹线性渐变星芒 SVG（小尺寸加载 spinner 仍保持默认单色）。
4. **修改 `renderer/src/components/v4/MasterChatPane.tsx` (L3476–3508)**
   - Home 首页空态改为 44px `prismatic` 星芒 + `单入口工程总管 · 后台多 Agent 自动协同` 胶囊 + 衬线标题 + 简洁副标题（双语 `t(language, zh, en)`），**严禁出现 Accordee 式的 5-Agent 顶部切换栏**。

---

## 3. 不可破坏的产品哲学与自动化测试红线

改动任何 TSX/CSS 前必须牢记以下硬约束，避免返工：

1. **单主 Agent 交互边界（核心产品定位）**
   - 人类只跟唯一主 Agent（`工程总管` / `Master Agent`）沟通；**绝不在首页或聊天顶部放类似 Accordee 的 `Rune | Aether | Syntax | Theo | Clara` 切换条**。
   - 后台多 Agent（`架构师`、`验证工程师`、`实现工人`、`Codex·监督者`）的协作、开会、审校、交付全部以**透明可视化流（Yoji 对话流、内联接力行、工作回执、Ship 卡片、右侧交付现场）**呈现，让人一眼看懂“它们是怎么做出来的”，但无需人工来回切线程调度。
2. **彻底禁止点阵背景**
   - 用户明确要求“底部那个点阵彻底删了”，因此哪怕 Accordee 原版白板有点阵底纹，**白板与所有页面均不得引入 `radial-gradient` 点阵背景**，保持干净纯色画布。
3. **双语零混杂红线**
   - `scripts/verify-ui-probe.mjs` 会切到英文模式做 **Zero-CJK audit**。所有在主聊天、侧边栏、通用工作台新增的文案，**必须**用 `t(language, '中文', 'English')` 包裹（`DeliveryHistoryPane` 展示的是中文归档证据且仅在点击「交付现场」时打开，但也建议保持标题与控件干净规范）。
4. **自动化验收探针的选择器红线（切勿破坏！）**
   - `verify/delivery-history.visual.mjs` 严格依赖以下 DOM 契约：
     - `[data-testid="sidebar-delivery-history"]`：侧栏入口按钮
     - `[data-testid="delivery-history-pane"]`：右侧交付现场容器
     - `#delivery-conversation`：中央交付对话流 portal 容器
     - `select[aria-label="选择交付记录"]`：归档切换 `<select>`（可美化外观，**必须保留原生 `<select aria-label="选择交付记录">`** 及原 `value={id}` / `onChange` 行为！）
     - **致命细节（L96–101）**：探针查找工程按钮与栏目按钮的方式是 `el.textContent.trim() === label`（精确等于 `p.name` 如 `"Slash"`、`"age"`、`"JSONCrack"`，以及栏目名 `"记录"`、`"会议"`、`"项目文档"`、`"白板"`、`"代码与验收"`）！
       - **实现方案**：按钮内部不要放入数字文本节点（否则 `textContent.trim()` 会变成 `"会议 2"` 导致探针超时失败！）。如需显示状态点，用空 `<span className="yj-dot" aria-hidden="true" />`；如需显示计数徽标，通过 `data-count={n}` + CSS `::after { content: attr(data-count); }` 渲染——CSS 伪元素不计入 `el.textContent`！
     - `details[open] img.delivery-candidate-image`（L249）与 `summary`（L235）：在「代码与验收」的 `attempts` 列表中，**每个 attempt 卡片必须使用 `<details>` + `<summary>` 包含 `attempt.title`，展开后包含 `<img className="delivery-candidate-image" ... />`**（通过 CSS 彻底去除原生三角形箭头，美化为 Yoji 风格 `.cap-card` 折叠卡片！）。
     - `[data-testid="delivery-history-pane"] .excalidraw canvas`（L166）：白板栏目必须继续挂载 `FrameworkCanvas`（Excalidraw）。
     - `#theme-toggle`：主题切换按钮必须可点击并切换 `document.documentElement.dataset.theme`。
   - `scripts/verify-ui-probe.mjs` 严格依赖：
     - `#mode-switch`、`.sd-channel-bar`、`[data-testid="sd-artifact-gate-bar"]`、`[data-testid="v4-grilling-card"]`、`.sd-msg-hover-bar` 必须保持不存在。
     - `#workspace-inspector [role="tab"]` 永久标签数必须 `1 <= count <= 3`（即保持 `文档`、`白板`、`变更` 3 个永久 tab）。
     - `[data-testid="sidebar-brand-header"]`、`[data-testid="v4-open-doc-btn"]`（不可纵向裁切）、`[data-testid="v4-home-empty"]`、`#studio-home-title`、`[data-testid="v4-chat-stream"]`、`[data-testid="v4-composer-input"]`、`[data-testid="v4-send-btn"]`、`[data-testid="v4-demo-run-btn"]`、`[data-testid="sd-swarm-open-btn"]` 等全部保留。
   - `verify/twin-graph-geometry.verify.mjs`（会在 `npm run build` 的 `postbuild` 自动执行）与 `verify/tasks-zero-form.verify.mjs`：不得破坏双生图几何布局和任务页零表单测试契约。

---

## 4. 逐文件、逐模块详细施工蓝图

### 模块 A：彻底重做「交付现场」与左侧交付对话流（最高优先级，核心视觉飞跃）

涉及文件：
- `renderer/src/views/ForgeStudioApp.tsx` (L2798–2808)
- `renderer/src/components/v4/DeliveryHistoryPane.tsx`（整文件重构，保留所有类型与数据接口）
- `renderer/src/components/v4/delivery-history.css`（整文件重写）

#### A.1 中央交付对话流（`#delivery-conversation` + `ForgeStudioApp.tsx` 头部）
参照 **`yoji/docs/hero.webp` 右侧对话流 + `Agents.css` `.ag-doc` / `.ag-you` / `.ag-bubble` / `.cap-card`** 设计：

1. **顶部 Yoji 风格 Header Bar（`ForgeStudioApp.tsx` L2799–2807）**
   - 高度 `48px`，底边框 `1px solid var(--yj-b1)`，背景 `var(--ac-app-bg)`。
   - 左侧：圆形/25%圆角主 Agent 头像标识 + 粗体标题 `交付对话` + 轻量说明胶囊（如 `真实运行归档`）。
   - 右侧：干净的 Accordee/Yoji 药丸按钮 `返回当前聊天`（带左箭头图标，圆角 `8px`，轻边框，hover 提亮）。
2. **对话流容器布局（`.yj-stream-doc`）**
   - 最大阅读宽度 `740px` 居中，上下留白 `24px 28px 48px`，消息间距 `18px`，彻底告别拥挤贴边。
   - **顶部上下文头部条（`.yj-conv-head`）**：
     - 展示当前焦点（如 `Slash · 派工与回复` 或 `工程总管 · 全局调度`），附带 Yoji 风格 `.yj-via` 胶囊（模型名如 `deepseek-v4.1-flash`、工程数或状态 `独立验收通过` / `进行中` / `待复核`）。
   - **说话人角色视觉系统（`SpeakerAvatar` 组件，仿 Yoji `.cap-face`）**：
     - 24px / 28px `border-radius: 25%` 精致角色徽章，按 `speaker` 语义自动分配稳定配色与单字/缩写：
       - **人类 / `受托提交` / `Human`** -> 判定为 **Commander（我方/发起者）**：右对齐 **Yoji 用户气泡**（`.yj-you-row` -> `.yj-you-bubble`，最大宽 `82%`，圆角 `14px`，背景 `var(--yj-sec)`，顶部右对齐显示 `speaker · HH:mm`），内容用 `MpMarkdown` 渲染！
       - **工程 Bot / 工程总管 / `chief-supervisor`** -> 蓝紫渐变徽章 `总`，左对齐无边框编辑体，顶部行显示 `姓名` + `.yj-via` 模型/角色胶囊 + 右侧淡化时间。
       - **架构师** -> 靛蓝徽章 `架`
       - **验证工程师** -> 翠绿徽章 `验`
       - **Codex·监督者 / 审校** -> 琥珀徽章 `督`
       - **工人 / Worker** -> 青灰徽章 `工`
   - **彻底修复 Markdown 裸奔问题**：
     - **所有**非纯代码/JSON 的发言正文，全部使用现成的 `<MpMarkdown text={...} />` 渲染！
     - 超过 `1150` 字符的长发言（如长系统委托或大段 JSON 上下文）：
       - 默认展示干净的前 `260` 字摘要（用 `MpMarkdown` 渲染而非裸 `<p>`，若内容以 `{` 开头且可解析为 JSON，直接展示结构化字段胶囊摘要如 `工程: Slash · 基线: e5a4508 · 候选: 5f3397a · 已验证: true`！）。
       - 下方附带 **Yoji 折叠披露按钮**（`<details className="yj-fold">`），点击丝滑展开完整原文/格式化 JSON，不再出现灰色原生边框丑盒子。
   - **Yoji 标志性「Agent → Agent 内联接力行」（`.yj-handoff-strip`）**：
     - 精准复刻 `yoji/docs/hero.webp` 中 `[Sanic] → [Miyazaki] Stems are in.` 的视觉魔法！
     - 当选中具体工程（`selected`）时，在总管派工消息与最终交付结果之间，自动将 `selected.events` + `selected.meetings` 提炼为清晰的**后台多 Agent 协作流（Yoji `.ya-wk` 时间线）**：
       - 顶行可折叠摘要按钮（仿 `.ya-sum`）：`▸ 后台协作流 · X 场会议 · Y 条执行回执`（默认展开精简的接力摘要行，点开可看每步详情）。
       - 每条接力行展示：`[来源角色小徽章 名称] → [目标角色小徽章 名称]` + 一句高密度摘要（例如 `工程 Bot → 架构师 · 开工边界评审`、`验证工程师 → 工程总管 · 独立克隆验收退出码 0`）+ 耗时/时间。
   - **底部内联 Yoji Ship / 交付收据卡片（`.yj-ship-card`）**：
     - 当选中工程存在 `evidence.候选` 或 `attempts` 时，在对话流底部放一张 **Yoji `.cap-card` 风格交付卡片**：
       - 顶栏图标 + 分类字样（绿色对勾 `Verified Ship` 或 琥珀/红色 `Pending / Failed`）
       - 标题：`{selected.name}` 交付候选摘要
       - 单行等宽元数据：`base {sha7} → candidate {sha7}` + 验证命令胶囊 + `exit 0`
       - 若有浏览器截图（`attempts` 中有 `data:image/png;base64,`），直接展示 Yoji `.cap-card-pics` 风格横向圆角缩略图（点击放大 Lightbox）！

#### A.2 右侧工程交付现场面板（`DeliveryHistoryPane.tsx`）
参照 **Accordee 顶部栏/分段切换 + Yoji 卡片/披露组件**：

1. **顶部归档栏（`.yj-archive-bar`）**
   - 自定义样式的 `<select aria-label="选择交付记录">`（高度 `32px`，圆角 `8px`，精致下拉箭头 SVG，背景 `var(--ac-card-bg)`，边框 `1px solid var(--yj-b1)`，占满剩余宽）。
   - 右侧紧凑时间戳胶囊 + 轻量图标按钮 `刷新`（保留文本 `刷新`）。
2. **顶部综合判定横幅卡（`.yj-verdict-banner`）**
   - 替代原来丑陋的 `border-left: 3px solid #46926c` 单行文字！
   - 卡片圆角 `12px`，浅绿/浅琥珀极淡底色 + 1px 语义边框，左侧圆形状态徽章（✓ / !），中间主结论（`本次工单与总管汇报已完成。` / `本轮整体交付未通过...`），下方一排 4 个紧凑数字统计胶囊（`工程数`、`已验证`、`会议数`、`白板数`）。
3. **双层 Accordee 导航条**
   - **第一层：工程范围分段器（`<nav aria-label="选择工程" className="yj-scope-nav">`）**
     - 柔和浅灰分段底槽（`background: var(--yj-section); padding: 3px; border-radius: 10px;`），选中项为白底/深卡底悬浮药丸（`box-shadow: 0 1px 2px rgba(0,0,0,0.08)`），**彻底告别墨绿色 `#205441`！**
     - 每个工程按钮带空 `<span className="yj-status-dot" data-state={passed ? 'ok' : 'warn'} aria-hidden="true" />` + 纯工程名文本（确保 `button.textContent.trim() === p.name` 100% 匹配视觉测试脚本！）。
   - **第二层：材料栏目下划线 Tab 栏（`<nav aria-label="交付材料" className="yj-section-tabs">`）**
     - 干净的 Accordee 风格底部 2px 高亮下划线标签栏（`记录` | `会议` | `项目文档` | `白板` | `代码与验收`）。
     - 通过 `data-count={count > 0 ? String(count) : undefined}` + CSS `::after` 显示右上/右侧极简灰色数字徽标（不污染 `textContent`！）。
4. **五大栏目逐项美化**
   - **「记录」**：
     - 展示工程目标卡片（`.yj-goal-card`）+ Yoji 时间线发言流（使用 `<MpMarkdown />` + `SpeakerAvatar` + 接力箭头），总管工具调用做成 Yoji `.ya-wk` 紧凑工具步骤条（带工具名胶囊、成功/失败状态点、可展开的参数与结果）。
   - **「会议」**：
     - 每场会议是一张干净的 Yoji/Accordee 会议卡片（`<details className="yj-meeting-card">`，保留 `<summary>`），头部显示会议图标、会议标题、参会者头像堆叠（avatar stack）、发言数胶囊；展开后按对话流样式渲染全部发言（全部经过 `MpMarkdown`，JSON 载荷自动折叠为结构化上下文卡，彻底消除丑陋原始 JSON 墙！）。
   - **「项目文档」**：
     - 每篇文档做成 Accordee 文档卡片（`<details className="yj-doc-card">`），顶栏带文档图标、标题、类型胶囊（`AI 规格` / `工程笔记`）、作者与时间；正文区域加大行高与段落呼吸感，完整 `MpMarkdown` 排版（表格、代码块、标题层级清晰）。
   - **「白板」**：
     - 顶部优雅的白板头部（标题 + 时间/ID 胶囊），画布容器圆角 `12px`、1px 细腻边框、悬浮玻璃态 `放大画布` / `退出全屏` 按钮（保留原 `<span>放大画布</span><span>退出全屏</span>` 双 span 切换逻辑）。
     - 画布下方：去掉一层层丑陋的原生 `<details>` 折叠框，改为 **Accordee 柔和彩色便签/卡片 2 列网格**（`.yj-board-cards-grid`），每张卡带有柔和左色条（按节点/连线区分），完整清晰地呈现摘要与连线关系（`A → B`），长内容可点击单张展开阅读。
   - **「代码与验收」**：
     - **总验收 Ship Card**：独立克隆验收状态大卡（绿色/红色状态印章 + `基线 SHA → 候选 SHA` 等宽复制风格胶囊 + 验证命令代码块 + `退出码 0` 语义徽章 + 折叠式 `SHA256` 校验值）。
     - **多轮续修 Attempts（`<details className="yj-attempt-card">`）**：
       - `<summary>` 保留 `{a.title} · {a.gateLabel ?? '浏览器'}实测{a.browser.passed ? '通过' : '未通过'}` 文本结构，渲染为 Yoji Ship 卡片头（左侧绿/红状态点 + 标题 + 右侧状态胶囊）。
       - 展开后：
         - 紧凑元信息网格（`起点 SHA`、`候选 SHA`、`独立编译通过/失败`、`工人状态`）
         - 任务说明正文（`MpMarkdown`）
         - **浏览器实测结果指标卡**（将 `a.browser` 解析成干净的键值对指标胶囊，如 `结果: 通过`、`节点数: 11`、`边数: 10`、`视口: 1440×900`、`页面错误: 0`，下方附带可折叠原始 JSON，**不再一坨原始 JSON 怼脸！**）
         - **实测截图缩略图 + 点击全屏 Lightbox 预览**（保留 `<img className="delivery-candidate-image" ... />` 满足探针 `details[open] img.delivery-candidate-image` 校验！）
         - 可折叠的「续修工人对话」（复用 Yoji `Messages` 组件）和「代码差异」（复用下方语法着色 Diff 组件！）
     - **语法着色 Unified Diff 组件（`UnifiedDiffView`）**：
       - 将 `p.diff` / `a.diff` 按行解析：`diff --git`/`+++`/`---` 渲染为 `.is-meta` 文件头条，`@@` 渲染为 `.is-hunk` 蓝底条，`+` 渲染为 `.is-add` 淡绿行，`-` 渲染为 `.is-del` 淡红行。
     - **原始命令输出**：深色精致终端日志框（圆角 `10px`，等宽字体，舒适内边距 `12px 14px`）。

---

### 模块 B：修复 Excalidraw 白板 & 双生图框架图（消除箭头穿刺与丑陋色块）

涉及文件：`renderer/src/components/v4/FrameworkCanvas.tsx`

当前 `age-白板-1440-light.png` 暴露的问题：
- 卡片 `width`/`height` 太窄、文字 16px 撑满边缘，导致箭头直接穿过文字区域。
- 所有便签使用刺眼 `#fff4b8` + 粗黑边 `#374151`，无层次感。

具体修复方案：
1. **Accordee 柔和色板（区分亮/暗主题与节点语义）**：
   - Light 模式：
     - 主卡片/核心组件：底色 `#eff6ff`（淡冰蓝），描边 `#60a5fa`，文字 `#0f172a`
     - 验证/门禁/测试节点：底色 `#ecfdf5`（淡薄荷绿），描边 `#34d399`，文字 `#064e3b`
     - 便签/说明卡：底色 `#fefce8`（暖柔黄），描边 `#facc15`，文字 `#422006`
     - 嵌入实体/规格卡：底色 `#f5f3ff`（淡紫罗兰），描边 `#a78bfa`，文字 `#2e1065`
     - 回退历史/Ghost 节点：底色 `#f4f4f5`，描边 `#a1a1aa`，文字 `#52525b`
   - Dark 模式：
     - 使用深色低饱和度色块（如 `#172554` / `#064e3b` / `#422006` / `#2e1065` / `#27272a`）配 `#e4e4e7` 亮字和柔和亮色描边，告别白底黑字刺眼卡片！
2. **优雅卡片尺寸与无重叠防撞布局（`fromBoard`）**：
   - 将字体调为清晰精致的 `fontSize: 13`（行高舒适，`strokeWidth: 1.5`，`roughness: 0.5` 更干净克制，保留一点点手绘质感而不毛糙）。
   - 根据标题+摘要长度动态保证最小宽 `210px`、最小高 `88px`；如果白板节点之间水平/垂直间距 `< 36px`（或发生矩形重叠），按行列自动微调展开留出至少 `48px` 通道给箭头。
3. **箭头锚点退让与智能路由（`convert`）**：
   - 为每条箭头起终点增加 `6px` 边距留白，且当源节点和目标节点跨行斜连（既非同行又非同列，正是 `age-白板-1440-light.png` 中斜穿相邻框的根源！）时，计算 **3 点折线/温和弧线**（经过两行之间的水平通道中点 `[0, dy/2]` -> `[dx, dy/2]` -> `[dx, dy]`），彻底杜绝箭头直线斜穿其他卡片文字！
   - 箭头颜色用柔和中性灰蓝（Light `#64748b`，Dark `#94a3b8`），`strokeWidth: 1.5`。
4. **注意回归保护**：`fromTwin` 受 `verify/twin-graph-geometry.verify.mjs` 约束（`postbuild` 会自动校验几何关系），修改 `fromTwin` 时务必跑 `npm run build` 验证 `twin-graph-geometry.verify.mjs` 退出码 0！

---

### 模块 C：升级聊天主界面内嵌组件（BotWorkGroup / SwarmThreadCard / BotCandidateReview / ThreadDrawerTab）

涉及文件：
- `renderer/src/components/v4/BotWorkGroup.tsx`
- `renderer/src/components/v4/SwarmThreadCard.tsx`
- `renderer/src/components/v4/BotCandidateReview.tsx`
- `renderer/src/components/v4/ThreadDrawerTab.tsx`

具体细节：
1. **`BotWorkGroup.tsx`**：
   - 将 `<summary>` 升级为 Yoji `.ya-wk` 工作摘要条：展示彩色小圆点状态 + `Bot 后台协作` + 完成进度胶囊（如 `2/2 已完成`，带绿色对勾）+ 内联参与角色缩略流（如 `工程 Bot → 架构师 · 验证工程师`）。
   - 每个 `worker` 卡片增加状态色语义（`done` 翠绿、`running` 蓝紫闪烁、`awaiting_human` 琥珀、`failed` 玫红）。
   - **保留**：`data-testid="continue-failed-bot-edit"` 和重试按钮等所有测试钩子与双语 `t(language, ...)`。
2. **`SwarmThreadCard.tsx`**：
   - 等待人类拍板卡片（`.cds-decision-card`）按 `yoji/docs/hero.webp` 的 `Decision` 卡片精修：顶部紫/琥珀小图标 + 分类标签 `Decision / 等待拍板`，粗体标题，简洁说明，等宽 `fileScope` 路径胶囊，主按钮采用高对比 Yoji 主操作样式 + 次按钮安静灰底。
   - **保留**：`data-testid="sd-swarm-thread-entry"`、`sd-swarm-open-btn`、`sd-swarm-approve-btn`、`sd-swarm-reject-btn`、`sd-swarm-pty-btn`。
3. **`BotCandidateReview.tsx`**：
   - 把 `sd-card` 升级为 Yoji Ship Review 卡：用语义网格展示 `候选提交`、`父提交`、`候选分支` 和 `原验收命令`，并把 `<pre data-testid="bot-candidate-diff">` 升级为带语法着色行高亮的 Unified Diff 视图（**务必保留 `data-testid="bot-candidate-diff"` 且 `textContent` 保持与 `page.patch` 逐字一致**——可以用 `<pre data-testid="bot-candidate-diff" className="yj-diff-block">` 内部按行渲染 `<span className="yj-diff-line is-add">{line}\n</span>`，这样既有彩色高亮，又能通过 `textContent === patch` 的逐字校验！）。
   - **保留**：`bot-candidate-review-toggle`、`bot-candidate-review`、`bot-candidate-sha`、`bot-candidate-parent`、`bot-candidate-diff`。
4. **`ThreadDrawerTab.tsx`**：
   - 让右侧线程抽屉的对话流与 Yoji 风格一致：更干净的消息留白、人类消息浅底微气泡、Agent 消息无边框柔和排版、紧凑工具追踪披露条。

---

### 模块 D：升级 Quick Chat 侧边抽屉 & Bot 管理中心（Accordee × Yoji）

涉及文件：
- `renderer/src/components/v4/QuickChatDrawer.tsx` & `quick-chat-drawer.css`
- `renderer/src/components/v4/BotWorkspaceCenterView.tsx` & `bot-workspace-center.css`

具体细节：
1. **`QuickChatDrawer`（对标 Accordee 右上角 Quick Chat + Yoji `AgentPanel.css` `.ya-panel`）**：
   - 触发按钮（`[data-testid="quick-chat-trigger"]`）：Accordee 风格药丸按钮，左侧带彩色小星芒/气泡图标 + `快捷问答 / Quick Chat`，柔和阴影。
   - 抽屉面板（`.cds-quick-chat-drawer`）：采用 Yoji `.ya-panel` 卡片配方（`border-radius: 14px`，顶部 1px 内高光 `inset 0 1px 0 var(--yj-hl)`，精致阴影），头部高度 `44px` 显示主 Agent 名称与当前页面上下文胶囊；用户问题为 Yoji 右对齐气泡（`.ya-you`）；回复区清晰 `MpMarkdown`；底部输入盒带上下文 chip（`.ya-ctx`）和圆角发送按钮。
2. **`BotWorkspaceCenterView`（`bot-workspace-center.css`）**：
   - 用 Accordee 的 `#fafafa` / `#0f0f10` 左侧导航栏 + 纯白/深黑主体工作区 + 精致圆角卡片替换粗糙原生边框。
   - 左侧 Bot 列表项增加平滑选中胶囊、厂商图标圆角底框与角色副标题（明确区分「唯一对外主 Agent：工程总管」与「后台专职协作团队」）。
   - 中间文档编辑器采用 Accordee 分段 tab 切换（`SOUL.md` / `AGENTS.md` / `TOOLS.md` 等）+ 精致等宽编辑框。
   - 右侧线程/工单流采用 Yoji 卡片列表，状态徽章清晰、进度条圆润。

---

### 模块 E：Accordee 全站细节打磨（侧边栏 + 工程工作台 7 大模块）

涉及文件：
- `renderer/src/components/v4/StudioSidebar.tsx`
- `renderer/src/components/v4/engineering-dashboard.css`
- `renderer/src/components/v4/engineering-inbox.css`
- `renderer/src/components/v4/engineering-meetings.css`
- `renderer/src/components/v4/engineering-tasks.css`
- `renderer/src/components/v4/engineering-whiteboards.css`

打磨清单（对照 `accordee-demo-clone/verify-shots/baseline/`）：
1. **侧边栏（`StudioSidebar.tsx`）**：
   - 检查顶部分组呼吸感与视觉优先级：品牌栏 -> `全局直达 ⌘K` 搜索框（Accordee 放最上方很清爽）-> 主入口（`新建研发流程`、`工程 Bot`、`交付现场`）-> 并行研发流程 -> `核心工作台` -> `协同空间` -> `工程资产与规则` -> 底部 `应用与 MCP 市场` / `主题与密度` / `系统设置` -> 账号底栏。
   - 确保激活态圆角 `8px`、图标与文字对齐、角标采用 Accordee 极简灰底圆角数字。
2. **Dashboard（`engineering-dashboard.css`）**：
   - KPI 卡片对齐 Accordee `06-home-dashboard.png`：12px 标签 + 28px 醒目等宽数字 + 柔和副说明 + 精致圆角白卡；折线/柱状图使用 Accordee `--ac-series-1..4` 柔和高级配色。
3. **Inbox（`engineering-inbox.css`）**：
   - 对齐 `07-inbox.png`：整组列表包裹在单一 `border-radius: 14px` 干净卡片内，行高 `48px`，右侧实体胶囊 + 时间 + 6px 亮蓝未读圆点。
4. **Meetings（`engineering-meetings.css`）& Tasks（`engineering-tasks.css`）& Whiteboards（`engineering-whiteboards.css`）**：
   - Meetings 日历块柔和半透明语义色 + 左侧 3px 实色竖条（仿 `10-meetings.png`）。
   - Tasks 卡片圆角 `12px`，柔和优先级红/橙/蓝胶囊（仿 `11-tasks.png`）。
   - Whiteboards 列表卡片缩略图预览区域柔和留白与阴影（仿 `13-whiteboards.png`，**严禁加回点阵**）。

---

### 模块 F：重写这一版的 `README.md`

当前 `README.md` 仍停留在旧版 `harnessless (v2.1.0)` 的纯英文概念清单，完全没反映现在的 **Harnessless（单主 Agent 工程总管 + 真实三仓协作交付 + Accordee × Yoji 视觉工作台 + 诚实基准实测）**！

新版 `README.md` 编写要求（中英清晰可读，结构克制无 AI 废话，数字 100% 来自仓库真实证据）：
1. **顶部定位**：
   - 标题：`# Harnessless`（附副标：`Single-Master-Agent Software Engineering Control Plane / 单入口工程总管软件工厂`）
   - 一句话讲清核心范式：**人只和唯一的主 Agent（工程总管）沟通**；需求澄清、多 Agent 会议、协同规格文档、Excalidraw 架构白板、隔离工作树代码改造、独立克隆验收全部由后台团队自动编排，并通过右侧交付现场与对话流全程透明可查。
2. **界面与可视化体系**：
   - 工作台框架对齐 **Accordee** 亮/暗设计语言（驾驶舱、收件箱、多 Agent 会议、任务板、笔记/ADR、白板、工作流、记忆库、快捷问答）。
   - 对话流与交付流借鉴 **firecrawl/yoji**（右对齐人机气泡、无边框 Markdown 阐述、Agent → Agent 内联接力时间线、Ship/Decision 交付卡片、语法着色 Unified Diff 与实测截图 Lightbox）。
   - 放 2–3 张本次验收新生成的真实截图（例如 `evidence/协作交付复跑/现场/Slash-会议-1440-light.png`、`evidence/协作交付复跑/现场/age-白板-1440-light.png`、`evidence/整项目交付记录/graphlens/交付现场.png`），让 GitHub 首页一眼惊艳！
3. **核心能力架构表**：
   - 单总管编排与文件范围隔离工作树（`git worktree` + 防串改保护）
   - 真实多 Agent 会议、协同规格文档（Tiptap + Yjs 实时协编光标）与 Excalidraw 白板/双生图
   - 交付现场与全链路证据回溯（原始委托、会议发言、文档、白板、Git Diff、独立克隆验证日志与浏览器截图）
   - 多协议本地 CLI / 模型接入（Pi / Codex / Claude Code / OpenCode / DeepSeek 等，只调用官方 CLI，不反代）
4. **诚实实测结果总览（严禁夸大，全部附链接）**：
   - **三座成熟真实仓库交付（独立克隆复验）**：
     - `Slash`（Go + SQLite 夹具释放，独立 `go test -count=1 ./...` 退出码 0，附 `FailNow` 提前退出实证）
     - `age`（外部包 `armor_test` 流式分块回归，独立 `go test -short -count=1 ./...` 退出码 0）
     - `JSONCrack`（十六进制透明度/越界颜色修复与测试，离线构建独立 93/93 & 80/80 通过）
   - **三座洁净室整项目盲建与复工记录（如实区分通过与未通过边界）**：
     - `graphlens`：后续候选 A1 浏览器实测 11 节点 10 边通过，原始 A2 失败及严格 TS/无障碍未通过项如实保留。
     - `shortmark`：Windows 干净克隆依赖补齐后实测创建/编辑/重启持久化通过；严格 TS/无障碍门禁未全过如实保留。
     - `vaultstream`：正常 X25519 加解密与 1,000 并发流（18,000 次往返）零差异，CCTV 固定向量 64/104 & 68/104 及标准互操作缺口如实保留。
   - **详细记录入口**：链接 `docs/2026-11-29-迭代与实测记录.md`、`docs/BENCHMARK_SPEC.md`、`docs/SPEC.zh-CN.md`、`evidence/`。
5. **快速启动与验证命令**：
   - `npm install` / `npm run dev` / `npm run build` / `npm start`
   - `npm run verify`（lint + 双 tsconfig typecheck + build + `twin-graph-geometry` + `tasks-zero-form` + `verify:gates`）
   - `npm run verify:ui-probe`（1440×900 & 1280×720 × 亮/暗 8 组视口 + 英文零 CJK 审计）
   - `node --experimental-strip-types verify/delivery-history.visual.mjs evidence/协作交付复跑 --catalog`（生成最新交付现场全套亮/暗截图）

---

## 5. 完整验收清单与执行命令（必须全部绿灯后再推送）

按顺序执行以下验证，**任何一项失败都必须修到通过**：

```powershell
# 1. 代码规范与双端类型检查
npm run lint
npm run typecheck

# 2. 生产构建（会自动运行 postbuild 的 twin-graph-geometry.verify.mjs）
npm run build

# 3. 任务板零表单回归
npm run verify:task-board

# 4. 交付现场视觉回归 + 重新生成最新亮/暗模式 & 整项目交付截图
node --experimental-strip-types verify/delivery-history.visual.mjs evidence/协作交付复跑 --catalog

# 5. 全站 8 组视口/主题 UI 探针（含英文零 CJK 审计、Home、Doc、Thread、Settings、Sidebar）
npm run verify:ui-probe

# 6. 全量后端与核心门禁测试（可选最后一步完整跑完）
npm run verify:gates
```

### 视觉人工复核必看项（用 `read_file` 逐张打开新截图检查！）
跑完第 4 步后，**必须**用 `read_file` 肉眼审查以下新生成的截图，确认视觉达到 Accordee × Yoji 水准：
- `evidence/协作交付复跑/现场/Slash-会议-1440-light.png`（检查左侧对话流是否右对齐用户气泡 + Markdown 渲染 + Agent→Agent 接力 + 右侧会议卡片无裸 `**` 与原始 JSON 墙）
- `evidence/协作交付复跑/现场/Slash-会议-1440-dark.png`（检查暗色模式高对比度、无刺眼白块、卡片微高光是否像 `yoji/docs/hero.webp`）
- `evidence/协作交付复跑/现场/age-白板-1440-light.png`（检查 Excalidraw 白板卡片是否 Accordee 柔和配色、箭头是否彻底不穿文字框、下方卡片网格是否整洁）
- `evidence/整项目交付记录/graphlens/交付现场.png`（检查代码与验收 Ship Card、浏览器指标胶囊、Diff 着色、实测截图展示是否高级清爽）

---

## 6. Git 提交与推送清单

1. 核对 `git status`，确保没有误把临时文件或 `.isolated/` 纳入追踪。
2. 按清晰逻辑拆成 2–3 个语义化中文提交（或 1 个汇总提交），例如：
   - `对齐 Accordee 工作台视觉并按 Yoji 风格重构对话流与交付现场`
   - `更新新版交付现场截图并重写 README 说明`
3. 推送到远端（当前跟踪分支 `origin/fix/bot-workspace-recovery`）：
   ```powershell
   git push origin fix/bot-workspace-recovery
   ```
4. 如用户还希望合并或同步到 `main`，先在回复中说明当前分支状态和提交哈希，按需推进。
