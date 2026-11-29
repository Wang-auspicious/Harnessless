# UI Reframe & Sharpen 设计定稿（v6 彻底去冗余与工程化重构）

## 一、/reframe：重构问题定义与核心工程术语

### 1. 问题歧义识别

从用户截图中暴露出的 6 类槽点出发，表面上像界面美化问题，实际上可能对应三种不同性质的工程问题：

1. **信息架构臃肿与缺乏渐进式披露（Unified Workspace IA & Progressive Disclosure）**。定位信号：三栏同时重复堆叠导航、入口与二级算法细节（左侧栏 7 个一级导航、中部双层顶栏、右侧栏 7 个常驻标签页加 3 个子页签加数学矩阵）。
2. **多模态协作视图整合（Multi-Modal Workspace Consolidation）**。定位信号：白板、设计文档、任务与评审需要在同一个会话上下文内共生。
3. **社交信息流交互工程（Social Feed Ergonomics）**。定位信号：长流上翻互动时视口被强行拉回底部、大卡片割裂阅读连贯性。

本次明确选定第一类 **Unified Collaborative Workspace IA with Contextual Inspection** 作为首要破局点，并将第三类作为并发硬修复。原因在于：只有先把重复导航与非核心算法表格从第一层视野彻底减掉，信息流与上下文检查器才能恢复清晰焦点。

---

### 2. 核心专业术语表（按架构影响力排序）

1. **Progressive Disclosure（渐进式披露）**
   - 一句话含义：一级工作区只保留高频核心入口（约 80% 日常操作），低频视图与工具收敛到按需展开的二级层，层级不超过两层。
   - 对应痛点：右侧栏 7 个常驻 Tab 叠加、左侧栏顶部 7 个导航按钮堆叠。
   - 参考出处：Nielsen Norman Group [Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/)。
   - 工程指令：删除一级常驻低频标签与导航按钮，统一迁入上下文溢出菜单与按需抽屉。

2. **Contextual Inspector Drawer（上下文检查器抽屉）**
   - 一句话含义：右侧栏按“少数常驻主文档 + 点击触发的上下文叠加视图（线程、成员资料、预览）”运行，而不是把所有历史界面全做成永久顶栏标签。
   - 对应痛点：右侧栏顶栏过多且看不清当前应该聚焦哪里。
   - 参考出处：Slack [Canvases Overview](https://api.slack.com/surfaces/canvases)。
   - 工程指令：右侧栏永久标签收敛为 `Design Doc`、`Canvas`、`Changes` 三项；`Thread`、`Member Profile`、`Preview` 点击后以带返回键的上下文模式打开。

3. **Sticky-Bottom Scroll Anchoring（粘底滚动锚定）**
   - 一句话含义：仅当用户本来停留在时间线底部或本人刚发出消息时才随新消息自动滚底；用户一旦上翻历史，浏览器与脚本必须原地锁住当前阅读位置。
   - 对应痛点：上翻时间线给帖子点一个表情回应，页面立刻自动跳回最底端。
   - 参考出处：MDN Web Docs [CSS `overflow-anchor`](https://developer.mozilla.org/en-US/docs/Web/CSS/overflow-anchor)。
   - 工程指令：删除无条件的 `messages.length / busy` 滚底副作用，改为记录 `isNearBottomRef` 与 `justSentRef` 精确判断。

4. **Optimistic In-Place Mutation（乐观原地变更）**
   - 一句话含义：点赞表情、标记线程解决等高频轻量操作直接原地更新对应帖子状态，不触发全局 `busy` 遮罩或顶部微调动画，避免重排抖动。
   - 对应痛点：点一个表情触发全局忙碌状态，进而引发滚动条强制重置。
   - 参考出处：前端状态同步标准工程实践。
   - 工程指令：改造 `handleReactPost` 与 `handleToggleResolveThread`，剥离 `withBusy` 包裹。

5. **Single Source of Navigation（单一导航来源 / 去重复控件）**
   - 一句话含义：同一个切换动作（例如切频道、切文档）在整个屏幕里只允许出现一个最自然的入口，严禁在左栏与中栏顶部重复铺设同一套切换栏。
   - 对应痛点：中部顶栏出现两排控件，下方 `# 架构与原型`、`Design Doc`、`Spec · 白板` 与左栏频道及右栏标签冲突。
   - 参考出处：信息架构去冗余原则。
   - 工程指令：整块删除 `.sd-channel-bar` 与 `.sd-artifact-gate-bar`，中间头部收敛为单一 44px 标题栏。

6. **Persona-Harness Decoupling（角色人设与底层驱动解耦）**
   - 一句话含义：把“协作角色人设（名称、`@handle`、专长、系统提示词、真人/Agent 身份）”与“底层运行驱动（Claude Code CLI、Codex CLI、API 模型或真人）”拆为多对一关系，允许同一底层 CLI 派生多个独立职责角色。
   - 对应痛点：成员固定死在五六个五字岗位，且无法灵活让同一个底层驱动（如 Claude Code）化身多个专业成员或模拟真人队友加入讨论。
   - 参考出处：Anthropic [Claude Code Subagents](https://docs.anthropic.com/en/docs/claude-code/sub-agents)。
   - 工程指令：后端新增 `POST /api/v4/agents` 与 `DELETE /api/v4/agents/:id`，允许按需创建真人队友与同驱动多专长分身。

7. **Actor Profile Card / Drawer（X 风格成员名片与动态抽屉）**
   - 一句话含义：点击任何协作成员或发帖头像，直接弹出包含其职责简介、底层驱动与模型绑定、发言/评论统计以及最近动态列表的个人主页视图。
   - 对应痛点：成员列表点击只会往输入框塞一个 `@handle`，看不到这个角色到底是谁、用什么引擎、写了什么动态。
   - 参考出处：X 个人名片与 Slack 用户资料卡交互习惯。
   - 工程指令：新建 `MemberProfileTab.tsx`，并支持一键“在同一驱动上克隆新角色分身”。

8. **Inbound Triage Isolation（入站分拣隔离）**
   - 一句话含义：高噪声的待处理收件箱（Triage）与后台调度监控属于专门的分拣通道，不应与日常创作讨论平起平坐地挤在主导航最前方。
   - 对应痛点：左侧栏顶部塞满“协同调度台、产物与交付、议题与评审、能力与连接”，视觉疲劳且不像轻量开发工作台。
   - 参考出处：Linear [The Linear Method](https://linear.app/method)。
   - 工程指令：左侧栏一级只保留 `+ New` 与 `Projects`，其余统筹面板收敛入 `More` 溢出菜单。

9. **Domain-Language Abstraction（面向人的领域语言抽象）**
   - 一句话含义：Kano Better-Worse、AHP 权重 `CR = 0.0000`、`lambdaMax` 和通配符内部模块路径属于后端定量引擎的中间副产品，绝不该直接摊在产品协同界面上劝退阅读。
   - 对应痛点：右侧栏出现大段令人毫无阅读欲望的定量矩阵和代码级占位结构。
   - 参考出处：面向终端用户界面抽象工程规范。
   - 工程指令：清除 `BoardSpecTab` 中冗余的 3 个子 Tab 与 Kano/AHP 矩阵表，恢复纯净交互式画板视图；彻底移除对话流中巨大的 `LegacyDecisionCard` 问卷卡片。

---

### 3. 邻近领域借鉴与边界

1. **多人协同设计工具（Figma 图层与属性检视器模型）**
   - 可迁移之处：左侧纯资源与人员大纲、中间无边框主画布或流式主场、右侧仅在选中对象或显式切换时展示干净上下文面板。
   - 类比失效边界：软件工程不像矢量绘图那样只有单一对象属性，因此右侧仍需保留文档、画板、变更三类稳定上下文容器。

2. **社交信息流与频道制即时通讯（X 时间线 + Slack 频道与画布）**
   - 可迁移之处：X 的无边框细分割线长流阅读感、头像姓名 `@handle` 元信息与点击直达成员主页、底部紧凑交互栏；Slack 的左栏自由 `+` 开频道、消息线程归并以及与消息并存的持久化文档画布。
   - 类比失效边界：研发流程需要严格的规格、决策裁决与版本锁，因此关键里程碑审批必须由统一命令分发器在流内锚定，不能只靠闲聊和点赞推进。

### 4. 未明确提及但决定体感的三项工程细节

1. **Fake Mode 清理**：删除左栏顶部无实质功能的 `Focus / Team` 分段开关，工作流本身即是“1 个核心人类加 N 个灵活队友与 Agent”，不再分裂两种模式。
2. **会话列表去噪**：会话条目隐藏冗长的 `sdlc-v4-demo-3a3354` 技术 ID 前缀，让标题可读。
3. **动态创建自定义频道**：除了全局自由角色外，每个工作流允许随时点 `+` 建自定义频道，而不被死板的三频道绑定。

---

## 二、/sharpen：深度执行规格（去肥增肌版）

### 1. 顶级工程师额外检查的四项动作

1. **以真实 DOM 行为和 Chrome 几何/滚动指标代替肉眼感觉**：不止改 CSS 样式，而要用真实 headless Chromium 脚本验证“上翻后点赞不跳底”“一级常驻按钮数量严格下降”“克隆同驱动多角色实时落库生效”。
2. **最原始诊断材料**：直接以用户贴出的 4 张实际界面截图为对照基准，逐行定位 `MasterChatPane.tsx` 自动滚动失效触发源、`withBusy` 状态抖动链路以及三栏重复导航的真实 DOM 节点。
3. **具体工程方法与工具**：
   - **Subtraction-First IA Audit**：先物理删除 `#mode-switch`、`.sd-channel-bar`、`.sd-artifact-gate-bar`、`LegacyDecisionCard` 与 Kano/AHP 表格，再精修剩余结构。
   - **Stateful Scroll Latch**：通过 `isNearBottomRef`、`prevPostCountRef`、`justSentRef` 精确区分“浏览历史”和“追更对话”。
   - **Schema-Synced Persona CRUD**：打通 `SQLite v4_agent_roster -> HTTP /api/v4/agents -> MemberProfileTab` 全链路。
4. **外部客观验收标准**：由 `npm run lint`、`npm run typecheck`、`npm run build`、`npm run verify:gates` 与扩充后的 Playwright CDP 探针 `npm run verify:ui-probe` 输出零报错、滚动高度不跳变和跨视口零溢出 JSON 证据。

### 2. 重写后的精准执行指令

围绕“单一流式主场地、零重复导航、X 与 Slack 融合质感、稳定不跳屏滚动、灵活多角色（含同驱动多专长分身及个人动态资料页）”完成大刀阔斧重构，并保留可由实验与自动化探针直接验证的接口与状态契约。
