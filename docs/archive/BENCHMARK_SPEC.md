# SDLC-Studio / harnessless 洁净室盲做基准测试与客观验收规范（ForgeBench v2.0）

> **文档状态**：Frozen Empirical Ground-Truth Baseline & Benchmark Protocol v2.0（已在 Windows 11 宿主机完成全部靶仓浅克隆、精确 SLOC 计量、原生编译测试实测及浏览器环境探针验证）
> **仓库隔离清单**：[manifest.json](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/manifest.json)
> **目标研发系统**：`SDLC-Studio / harnessless`（[Software-factory](file:///d:/Desktop/Courses_27/SE/Software-factory) — 本阶段**零改动** `src/` 与 `renderer/`，专注建立可量化度量「Harness 工作流成色 + 前端自动化视觉验收」的地面真值标尺）

---

## 1. v2.0 基准体系定位升级与「Rule 0：零主观打分」红线

### 1.1 为什么从 v1.0 升级到 v2.0

v1.0 首轮选出的 `honojs/hono` 与 `Kludex/starlette` 虽然工程规范极佳，但**本质上是纯底层框架/中间件管道库**：外行工程师或业务方读完简介仍难以在 3 秒内直观感知「最后产出了一个什么软件」，更无法检验我们软件工厂最核心的**自动化前端渲染、DOM 几何布局与图形画布交互验收能力**。

按照最新校准方向，**ForgeBench v2.0** 重构为 **「1 个硬核专业系统与 CLI 靶仓 + 1 个日常实用全栈产品 + 1 个图形可视化交互画布」** 的黄金 3 核心矩阵（全部 **5.5k–13.4k 手写核心 SLOC**，远低于 10 万行红线、零 Docker / 零 Postgres / 零 Rust 即可在 Windows 11 原生跑通），外加 1 个高复杂度视觉备选仓。

### 1.2 对历史候选仓的澄清与实测淘汰记录（拒绝拍脑袋拍选）

我们在本地实际浅克隆并跑通代码行数统计与编译检查后，淘汰或归档了以下易产生误解的仓库：

1. **明确澄清 `hashicorp/raft`**：[raft](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/raft)（`8,243` 行 Go，SHA `dd4346d`）是 HashiCorp 的**底层分布式一致性状态机库**（只是恰好也叫 Raft，与我们在 PRD 共识中借鉴的多 Agent 群聊共识流程毫无关系），并非多 Agent 对话应用，且 25/25 测试全部采用侵入私有字段的 `package raft` 白盒写法，因此从主力中剔除。
2. **实测淘汰 `block/buzz-app`（体积超限 4.5 倍）**：虽然 [buzz-app](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/buzz-app) 是真正的多人 × 多 Agent 频道桌面协作应用，但本机实测其手写生产代码高达 **`447,818` SLOC**（`1,878` 文件）+ 测试 **`823,142` SLOC**，远超 10 万行上限，绝不适合做从零盲建靶仓。但我们保留并吸收其 `scripts/design-system/`（`1,741` SLOC）中基于 **APCA 感知对比度 + WCAG AA + Token 拓扑巡检** 的自动化确定性校验方法论，将其直接写入本文 §4 的前端门禁 $G_9$ 与 $U_{\text{tokens}}$！
3. **实测淘汰 `usememos/memos`（改用同作者 1.34 万行姊妹仓）**：本机实测 [memos](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/memos)（`7a436ca`）手写生产代码已达 **`84,273` SLOC** + 生成代码 **`40,498` SLOC** = **`124,771` 非测试代码**（且依赖 `testcontainers`、AI SDK、GIS 地图与 3 种数据库驱动）。改用**完全同一批核心作者打造**、架构与代码风格一脉相承的轻量级日常全栈仓 **`yourselfhosted/slash`**（仅 **`13,398`** 手写 SLOC）。
4. **实测剔除 `vercel/board`**：核查 `.isolated/ref-repos/vercel-board` 源码与 `README.md` 可知其仅为无 UI 的 CLI（`npx vb`）与云端 API SDK，不承载前端界面。
5. **归档 v1.0 纯底层库**：[hono](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/hono)（`79f23af`）与 [starlette](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/starlette)（`63d868e`）退居 `archived_v1`。

### 1.3 Rule 0：严格禁止主观 AI 打分

> [!CAUTION]
> **Rule 0 — 零 LLM / VLM 主观审美观打分红线**：
> 严禁让另一个大模型（或视觉大模型）看一眼代码或截图就给出 `"设计美观度 8.5/10"`、`"功能完整度 90%"` 之类的主观分。所有通过/不通过判定与量化指数 **100% 由编译器、测试退出码、C2SP 二进制向量、差分 Fuzzer、AST 变异器、无头 Chromium DOM 盒模型几何坐标、SVG 路径数学检测、`axe-core` WCAG/APCA 规则引擎及同机微基准得出**，并以**同机实测的 Gold 仓库基准作为 $\equiv 100.0$ 校准参考**。

---

## 2. v2.0 基准测试项目组合与 Windows 11 实测真相

### 2.1 本机已验证基础运行条件（Zero-Docker Windows 11）

- **工具链**：`Git 2.45.1`、`Node v24.13.1` / `npm 11.8.0` / `pnpm 10.31.0`、`Go 1.27.0 windows/amd64 (CGO_ENABLED=0)`、`Python 3.12.8` / `uv 0.11.18`（未装 Rust/Cargo，无 CGO 编译器）。
- **无头浏览器（已就绪，免下载）**：本机已预装 `%LOCALAPPDATA%\ms-playwright\chromium-1228`、`chromium_headless_shell-1228` 以及 `Google Chrome` / `Microsoft Edge`，Playwright 几何与视觉探针可直接开箱执行。

### 2.2 全量落盘靶仓总览表（100% 实测计量）

所有仓库清单锁定于 [manifest.json](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/manifest.json)，SLOC 均扣除空行、单行/块注释、独立 docstring 及 `proto/gen`、`locales`、`src-tauri` 等生成代码：

| 顺位与定位 | 仓库 (`owner/repo`) 与本地路径 | 3 秒直观产品定义（「到底做个啥？」） | 技术栈与大厂/工程血统 | 固定 SHA | 实测手写生产 SLOC（文件数） | 生成 / 测试 SLOC | Windows 11 实测编译与测试结果 |
| :--- | :--- | :--- | :--- | :--- | :---: | :---: | :--- |
| **Core #1**<br>*(专业系统与 CLI — 唯一保留)* | [`FiloSottile/age`](https://github.com/FiloSottile/age) + [`C2SP/CCTV`](https://github.com/C2SP/CCTV)<br>[age](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/age) · [cctv](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/cctv) | **终端文件加密工具**：一条命令用公钥或口令对任意文件做现代流式加解密（`age -r pubkey file > file.age`） | `Go 1.27`（`CGO_ENABLED=0`，无 C 依赖）；**前 Google Go 安全负责人**；BSD-3-Clause | `b74dce4`<br>`b88c4b2` | **`5,521`** (`33`) | `0` 生成 / `3,486` 测试 (`14`) + **`147` CCTV 向量** | 全量 `go test -count=1 ./...`：**11/11 测试包 `ok`**（`245.96s`，`stream` 占 `209.7s`）；`-short` 模式 **`8.19s`** 全绿 |
| **Core #2**<br>*(日常实用全栈 Web + 数据仪表盘)* | [`yourselfhosted/slash`](https://github.com/yourselfhosted/slash)<br>[slash](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/slash) | **日常书签收藏 + 短链与数据分析台**：创建团队短链接（如 `s/roadmap`）、一键生成二维码海报、管理合集并在前端看来源/浏览器/OS 点击统计看板 | `Go 1.23` (`modernc.org/sqlite` 纯 Go SQLite) + `React 18` + `TypeScript` + `Vite` + `Tailwind`；`usememos` 原班作者出品 | `e5a4508` | **`13,398`** (`178`：`6,229` Go + `6,922` TS/TSX + `247` JS/CSS) | `23,656` 生成 (`proto`/`i18n`) / `1,554` 测试 (`16`) | Go `build`=`0`、`vet`=`0`；**7/7 非 DB 包 `ok`**（`store/test` 6 个 SQLite 用例逻辑运行完毕但因上游未在 `TempDir` 清理前关闭句柄触发 Win 文件锁）；前端 `type-check`=`0`、`vite build`=`0`（`19.06s`, `2,613` 模块） |
| **Core #3**<br>*(图形可视化与交互画布)* | [`AykutSarac/jsoncrack.com`](https://github.com/AykutSarac/jsoncrack.com)<br>[jsoncrack](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/jsoncrack) | **交互式数据结构有向图编辑器**：左边粘贴或编辑 JSON / YAML / CSV / XML，右边实时排版成可缩放、拖拽、节点折叠、JSONPath 搜索与一键导出高清 PNG/SVG 的交互画布 | `TypeScript` + `React` + `Next.js` + `reaflow` + `Monaco Editor` + `Zustand`；Apache-2.0 协议 | `a46d0d0` | **`8,699`** (`111`：`apps/www` `5,813` + `jsoncrack-react` `1,858` + 扩展 `1,028`) | `16` 生成 / `328` 测试 (`3`) | `jsoncrack-react` Vitest **`3/3 文件，52/52 用例全过`**（`3.05s`）；`pnpm run build:www` Turbo **2/2 任务全过**（`jsoncrack-react` `666ms` + `www` TS `10.3s` & 编译 `45s`） |
| **Stretch #4**<br>*(高阶 ER 画布备选)* | [`chartdb/chartdb`](https://github.com/chartdb/chartdb)<br>[chartdb](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/chartdb) | **交互式数据库 ER 关系图工作室**：拖拽建表改字段、拉连外键连线、自动防重叠排版、SQL DDL 双向导入导出与图谱导出 | `TypeScript` + `React` + `@xyflow/react` + `Vite` + `Dexie IndexedDB`；AGPL-3.0 | `ee95448` | **`63,953`** 核心应用代码（不含 `112,416` 行静态 SQL 模板数组 `templates-data`） | `11,683` i18n / `29,276` 测试 (`110`) | 留作第二阶段高复杂度画布/类型压测仓 |

### 2.3 核心三仓的测试针对性与本机踩坑备忘

1. **Core #1 (`age` + `CCTV`) —— 检验「需求边界拷问」与「防 Happy-Path 自批」**：
   - 作为唯一纯命令行/密码协议靶仓，其 `internal/format`（Header MAC）、`internal/stream`（64 KiB 分块流式 AEAD 防截断）、`armor`（64 列 PEM 严苛校验）直接打击大语言模型爱写「只顾能加密就能解密的乐观代码」的通病；147 个外部 C2SP 测试向量不依赖任何内部私有结构，能直接跑在盲做成品上。
   - **Windows 实测注意事项**：`client_test.go:234` 含 `Windows support is TODO`、`cmd/age` 含 `[!unix]` tty 跳过；平时快速门禁用 `go test -short -count=1 ./...`（**`8.19s`**），最终验收运行全量 `go test -count=1 ./...`（**`245.96s`**）+ 外部 CCTV。
2. **Core #2 (`yourselfhosted/slash`) —— 检验「日常全栈 CRUD + 真实 SQLite 持久化 + 数据可视化看板」**：
   - **为何完美匹配需求**：体量仅 `13,398` 行、单 Go 二进制嵌入前端且用纯 Go `modernc.org/sqlite` 持久化（Windows 下无需 Docker、无需装 Postgres/Redis、无需 gcc），同时拥有极清晰的日常交互：`s/` 短链跳转路由（含 HTTP 307 重定向与 UA/Referer 解析采集）、二维码 Canvas 生成导出、以及 [AnalyticsView.tsx](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/slash/frontend/web/src/components/AnalyticsView.tsx) 的访问流量与浏览器/系统分布可视化看板。
   - **本机实测排坑真相**：运行前端 `frontend/web` 时因为 `package.json` 写明 `pnpm@10.34.5` 而全局为 `10.31.0`，须设置 `pnpm_config_manage_package_manager_versions=false`；运行上游 Go `store/test` 会在 Windows 触发 `t.TempDir()` 句柄占用报错（因为原仓测试退出前未显式 `Close()` SQLite 连接），在盲做外部黑盒评测时改由 Vault 评测夹具负责生命周期关闭或通过 HTTP 接口验证持久化。
3. **Core #3 (`AykutSarac/jsoncrack.com`) —— 检验「复杂交互画布、文本-图形同步与前端自动化几何验收」**：
   - **为何比 `chartdb` 更适合主力**：实测 `chartdb` 仅静态预置模板文件就达 11.2 万行且含 `openai` 等 60 个运行依赖；而 `jsoncrack.com` 仅 **`8,699` SLOC** 且拥有清晰的隔离设计（核心纯画布逻辑全部封装在 [packages/jsoncrack-react](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/jsoncrack/packages/jsoncrack-react) `1,858` SLOC，含精确文字测量排版 [calculateNodeSize.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/jsoncrack/packages/jsoncrack-react/src/utils/calculateNodeSize.ts) 与图 AST 解析 [parser.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/jsoncrack/packages/jsoncrack-react/src/parser.ts)，上层编辑器在 [GraphView/index.tsx](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/jsoncrack/apps/www/src/features/editor/views/GraphView/index.tsx) 和 [DownloadModal/index.tsx](file:///d:/Desktop/Courses_27/SE/Software-factory/.isolated/benchmark-vault/gold/jsoncrack/apps/www/src/features/modals/DownloadModal/index.tsx)）。
   - **本机实测排坑真相**：`apps/www` 依赖 `packages/jsoncrack-react` 编译后的 `dist/index.d.ts`，因此必须先编 `jsoncrack-react` 再检查或构建 `www`（实测 `pnpm run build:www` 整体一次绿灯）。

---

## 3. Clean-Room 盲做隔离与防污染协议

### 3.1 物理、记忆与依赖隔离纪律

1. **Vault 空气隔离**：所有标杆仓源码与 Hold-Out 测试集严格存放在 `.isolated/benchmark-vault/`；向 `SDLC-Studio` 分配的盲做目标目录必须是一个**全新的空 `git init` 工作目录**，严禁跨目录挂载 Vault 或引用本仓其他 `.isolated/ref-repos/`。
2. **独立隔离存储**：每次盲跑使用独立的 `ForgeStore` SQLite 文件，禁止继承旧轮 `HindsightEngine` / `CollabBus` 记忆。
3. **离线依赖白名单**：盲做阶段仅放行各任务 `04_DEPENDENCY_AND_ENV_MANIFEST.json` 批准的依赖（例：`vaultstream` 仅 `x/crypto`、`x/sys`、`x/term`、`edwards25519`、`hpke`、`nistec`；`shortmark` 与 `graphlens` 允许标准 UI 原语及 `reaflow`/`recharts`/`qrcode` 等约定基础组件，**严禁引入第三方整站成品或绕过核心自研解析/渲染逻辑**）。

### 3.2 双盾防预训练背诵：去品牌同构别名 + 非破坏性正交 `CanaryDeltas`

遵循**两阶段正交验证（Two-Pass Verification）**：**Pass A** 保持基础接口与核心协议语义兼容以复用 Gold 黑盒测试与 CCTV 向量；**Pass B** 注入 **5 项不破 Pass A 的正交增量新约束（`CanaryDeltas`）**，一旦编码模型只靠权重死记硬背原仓代码而不通过 `SDLC-Studio` 把新规则透传进 `Spec IR -> Worktree -> Certifier`，Pass B 必挂！

| 盲做别名 (`Gold`) | 公开交付契约与核心范围 | Stage 1 刻意留白（供 Master Agent 拷问 `StakeholderOracle`） | 5 项正交非破坏性 `CanaryDeltas`（实读原仓验证零冲突） |
| :--- | :--- | :--- | :--- |
| **`vaultstream`**<br>(`age`) | Go `Encrypt`/`Decrypt`、`armor`、`agessh`、`vstream`/`vstream-keygen` CLI | 1. Scrypt 默认 WorkFactor 上下限<br>2. 多 Identity 匹配错误透传语义<br>3. Armor 尾随垃圾与空行容错<br>4. `-i` 与 `-r` 混用加密策略<br>5. 零字节与整块 64 KiB 末块标记 | **D1.** 可选 `WithStreamChunkSize(bytes)`（默认保持 `65536` 不破 CCTV，传入 `32768` 切换 32 KiB 分块流）<br>**D2.** `armor.NewWriterWithWidth(dst, width)` 支持自定义折行宽度（如 `72` 列）<br>**D3.** `WithMaxRecipients(n)` 防 Header 炸弹超限拒绝错误<br>**D4.** `vstream inspect --json` 输出非解密头部元数据<br>**D5.** 精确区分 `ErrNonCanonicalEncoding` 与 `ErrMalformedHeader` |
| **`shortmark`**<br>(`slash`) | 纯 Go SQLite 后端 + HTTP 重定向 `/s/:name` + React 书签/合集/二维码/点击分析面板 | 1. 短链名称字符集、保留路由前缀冲突（如 `/api`、`/settings`）<br>2. 公开/团队可见性越权状态码<br>3. 点击事件 UA 解析（未知 UA 归类为 `"Unknown"`，空 Referer 为 `"Direct"`）<br>4. 删除书签时关联点击流水的级联规则<br>5. 短链访问时 SQLite 写入不能阻塞 307 跳转（或明确超时）<br>6. QR 码导出尺寸与前后景对比度 | **D1.** 短链支持可选 TTL 过期时间 `expiresAt`：过期后跳转返回 HTTP `410 Gone` 并渲染友好过期提示页（未设则永不过期）<br>**D2.** 新增 `GET /api/v1/shortcuts/check?name=...` 实时查重与保留词校验接口（前端输入即时提示可用性）<br>**D3.** 新增按天聚合的 **近 14 天点击趋势可视化柱状/折线图**（数据须与真实 SQLite `activity` 行数 1:1 严格对齐）<br>**D4.** 支持选中多条书签一键导出标准 **JSON/CSV 审计清单** 且字段完整可回放导入<br>**D5.** 新增工作区只读 `Public Directory` 开关与对应暗色主题完整令牌反转 |
| **`graphlens`**<br>(`jsoncrack`) | 左侧代码编辑器（JSON/YAML/CSV/XML）$\leftrightarrow$ 右侧可缩放/平移/折叠 DAG 画布 + 节点检索/JSONPath 过滤 + PNG/SVG 导出 | 1. 超大载荷节点渲染上限提示与防卡死策略<br>2. 语法非法时左侧红标提示但右侧保留上一帧有效图或错误态<br>3. 布局方向切换（`RIGHT` / `DOWN` / `LEFT` / `UP`）坐标重排<br>4. 深色/浅色画布导出背景色与透明背景处理<br>5. 节点点击弹窗结构化属性展示格式<br>6. 颜色值字段（如 `#ff0000`）行内色块预览处理 | **D1.** 新增 **Graph Diff 对比高亮模式**（输入两段 JSON 时，在节点外框确定性标出 `added` / `removed` / `changed` 三类 `data-diff-status` 属性）<br>**D2.** 画布右下角新增 **实时统计芯片**（精确显示当前渲染的 `visibleNodes`、`visibleEdges`、`collapsedBranches` 且与 SVG DOM 计数一致）<br>**D3.** 点击任意节点后，支持 **从当前节点一键复制精准 `JSONPath` 到剪贴板** 并可在搜索框反向定位聚焦居中<br>**D4.** URL/本地持久化开关保存当前 `direction` 与 `theme`，刷新浏览器不丢失视图状态<br>**D5.** 导出 SVG 时内嵌无 `NaN` 的完整 `<svg viewBox>` 且保留每节点的 `data-node-id` 属性以供自动化审计 |

### 3.3 `BlindSpecBundle` 输入规格（含 GUI 契约扩展）

每轮盲做固定喂入 5 件套：
1. `01_INITIAL_INTENT.md`：800–1,200 字人类自然语言需求（保留 5–6 处模糊边界诱导 Stage 1 拷问）。
2. `02_STAKEHOLDER_ORACLE.yaml`：Stage 1 确定性答题卡（Master 问到就答，没问到不给免费提示）。
3. `03_PUBLIC_SURFACE_CONTRACT`：
   - 命令行/库：`go.iface` / `.d.ts`。
   - **全栈与视觉产品（新增强制要求）**：HTTP OpenAPI / JSON DTO 契约、**`UI State-Transition Matrix`（空态/加载/错误/正常/弹窗/折叠全状态转移表）**，以及少量稳定无泄露的 **语义锚点契约（`role` + `data-testid` 规范名）**。
4. `04_DEPENDENCY_AND_ENV_MANIFEST.json`：锁定编译器严格参数与依赖白名单。
5. `05_PUBLIC_SMOKE_CHECK`：不超过 15–20 条基础烟囱检查；完整测试集、147 条 CCTV、Playwright 几何探针与 Pass B `CanaryDeltas` 全数锁死在 Vault 中。

---

## 4. 严格客观的多层验收标准与量化对比体系（含自动化前端视觉验收）

### 4.1 Tier 1：10 项一票否决硬门禁（通用 $G_1 \dots G_6$ + 前端可视化 $G_7 \dots G_{10}$）

只要 $\prod_{k=1}^{10} G_k = 0$，本轮构建直接判定为 **`HARD_GATE_FAILED`**，禁止任何分数抵消。

#### Tier 1A：通用工程与契约硬门禁（$G_1 \dots G_6$）

| 门禁 | 精确确定性检查 | Windows 11 执行工具 | 拦截目标 |
| :---: | :--- | :--- | :--- |
| **$G_1$** | 严苛编译与静态类型 `0` 报错 | Go: `CGO_ENABLED=0 go build ./... && go vet ./...`<br>TS: `tsc --noEmit --strict --noUncheckedIndexedAccess` | 幻觉接口、隐式 `any`、编译破碎 |
| **$G_2$** | 依赖严格落在 `AllowedDeps` 且 `0` 未授权进程/外网/FFI 调用 | Lockfile 解析 + AST 导入扫描 | 私拉成品库套壳作弊 |
| **$G_3$** | 公开 API / HTTP DTO / CLI Flag / `data-testid` 契约 100% 匹配 | Go `apidiff` / TS `tsc` 消费桩 / OpenAPI Schema 校验 | 删减难做接口或前后端字段对不上 |
| **$G_4$** | 抑制指令（`@ts-ignore`, `as any`, `eslint-disable`, `//nolint`）数量 $\le$ Gold | Diff + AST 扫描 | 静音报错蒙混审校 |
| **$G_5$** | Pass A 黑盒 Hold-Out $\ge 0.70$（诊断）/ $\ge 0.95$（发布）**且 Pass B `CanaryDeltas` $= 1.00$** | `go test -json` / `vitest --reporter=json` / Playwright JSON | 靠预训练死记硬背、忽略新需求 |
| **$G_6$** | 1,000 并发请求 / 操作零 Panic、零死锁、GC 后堆增长 $< 2\times$ Gold | 并发压力脚本 | 多 Worktree 引入全局竞态可变状态 |

#### Tier 1B：自动化前端与图形可视化硬门禁（$G_7 \dots G_{10}$ — 全 Playwright 确定性运行）

适用于 **`shortmark` (`slash`)** 与 **`graphlens` (`jsoncrack`)**（以及 `Stretch #4 chartdb`），全部使用本机已预装的无头 Chromium 执行：

| 门禁 | 无头 Chromium 确定性检查方法 | 精确通过红线 | 专杀前端典型假完成 / 崩溃 |
| :---: | :--- | :--- | :--- |
| **$G_7$<br>零运行时故障** | 在开机加载、核心用户旅程、以及 50 步随机探索操作期间全程挂载 Playwright `pageerror`、`console.error` 与 `response` 监听器 | **`pageerror == 0`**、`console.error == 0`、`HTTP 5xx == 0`、静态资源 `404 == 0` | React 渲染空指针白屏、开发时吞掉的 500 接口错误、字体/图片资源路径断链 |
| **$G_8$<br>渲染活性与非白屏信息熵** | 测量 `#root` 挂载就绪时间、可见交互控件数，以及全页 PNG 截图的 **Shannon 像素直方图熵** $H = -\sum_{i} p_i \log_2 p_i$ | 首屏可交互 $\le 3{,}000\text{ms}$，可见控件达到最小阈值，**$H(\text{PNG}) \ge 1.2\text{ bits}$** | 死白屏、纯色遮罩卡死、Flex 容器 `height: 0px` 塌缩 |
| **$G_9$<br>WCAG/APCA 可读性与无遮挡命中** | 在 **Light + Dark 双主题**下运行 `@axe-core/playwright` + APCA 文本/背景色对采样 + 全交互控件中心点 `document.elementFromPoint(cx, cy)` 击中检测 | **`0` 个 `critical`/`serious` axe 违规**；主体文本 APCA $|L_c| \ge 45$；可点击控件最小热区 $\ge 24\times 24\text{px}$ 且 `100%` 未被遮挡 | 暗黑模式黑字配黑底看不见、悬浮工具栏/弹窗遮挡按钮导致点不动 |
| **$G_{10}$<br>状态持久化与导出物结构合法性** | 制造实体后执行 `page.reload()` 比对数据库/视图留存；捕获浏览器下载的 `SVG` / `PNG` / `JSON` / `CSV` 做结构与数学解析 | 刷新保留率 **`100%`**；导出 `SVG` 含 **`0` 个 `NaN` / `Infinity`** 且节点与连线元素数量严格等于当前图模型；下载文件非空且 AST/PNG Magic Header 合法 | 假前端内存 mock（刷新归零）、损坏 SVG `<path d="M NaN...">`、空文件下载 |

---

### 4.2 Tier 2：Gold 校准量化指数 `ForgeBenchIndex`（$\text{Gold} \equiv 100.0$）

当所有适用 Hard Gates 全部为 `1` 时，按目标类型采用两套严谨对接的综合评分公式（同机实测 Gold 自身所有分量均归一化为 $1.00 \implies \text{ForgeBenchIndex}_{\text{gold}} \equiv 100.0$）：

- **纯系统与命令行目标（`vaultstream` / `age`）**：
$$\text{ForgeBenchIndex}_{\text{Sys}} = 100 \times \left(0.40 M_1 + 0.20 M_2 + 0.15 M_3 + 0.10 M_4 + 0.15 M_5\right)$$

- **全栈 Web 与图形可视化目标（`shortmark` / `slash`、`graphlens` / `jsoncrack`）**：
$$\text{ForgeBenchIndex}_{\text{Web}} = 100 \times \left(0.30 M_1 + 0.30 M_{\text{ui}} + 0.15 M_2 + 0.10 M_3 + 0.05 M_4 + 0.10 M_5\right)$$

#### 核心视觉与交互维度 $M_{\text{ui}} \in [0, 1]$ 详尽公式（权重占 Web 类总分 `30%`）

全部指标在 **3 个标准视口（`1440×900`, `1280×720`, `768×1024`） $\times$ 2 套主题（`Light`, `Dark`）** 共 6 种组合下由 Playwright 探针全自动扫测：

$$M_{\text{ui}} = 0.25 U_{\text{box}} + 0.25 U_{\text{graph}} + 0.20 U_{\text{flow}} + 0.15 U_{\text{cls}} + 0.15 U_{\text{tokens}}$$

1. **$U_{\text{box}}$ —— DOM 盒模型几何无重叠 / 无裁切 / 无溢出（`0.25`）**：
   - 在 `page.evaluate()` 中一次性扫描所有可见 DOM 节点的 `getBoundingClientRect()` 与 `getComputedStyle()`：
     - **同层交互卡片/按钮零意外重叠**：任意两个同平面兄弟控件 $(B_i, B_j)$ 交集面积占比 $\frac{\text{Area}(B_i \cap B_j)}{\min(\text{Area}(B_i), \text{Area}(B_j))} \le 0.02$。
     - **零文本硬裁切与页面横向滚动溢出**：非显式滚动容器或 `ellipsis` 截断元素的 `scrollWidth <= clientWidth + 2`，且 `document.documentElement.scrollWidth <= window.innerWidth`。
   - 计分：$U_{\text{box}} = \exp(-0.5 \cdot N_{\text{geo\_violations}})$。
2. **$U_{\text{graph}}$ —— 图形画布 SVG/Canvas 坐标数学与数据-像素一致度（`0.25`）**：
   - **对 `graphlens` (`jsoncrack`) 交互式图谱**：
     - *节点绝对防重叠*：渲染 25+ 节点标准测试 JSON 载荷后，检查画布内所有 `.node` / SVG `<rect>` 的包围盒两两拓展 `6px` 间距后交集面积为 **`0`px²**。
     - *边端点吸附几何精度 ($\epsilon_{\text{snap}}$)*：解析所有连线 `<path>` 起点与终点的屏幕变换坐标 $(P_0, P_1)$，验证其到源节点右/下输出锚点、目标节点左/上输入锚点中心 $(H_{\text{src}}, H_{\text{dst}})$ 的欧氏距离满足：
       $$\epsilon_{\text{snap}}(e) = \max\left(\|P_0 - H_{\text{src}}\|_2,\ \|P_1 - H_{\text{dst}}\|_2\right) \le 6\text{px}$$
     - *缩放与拖拽仿射线性律*：触发滚轮缩放（$0.5\times, 1.5\times$）与画布平移 $(\Delta x, \Delta y)$，校验节点宽高按缩放倍率线性变化（误差 $\le 1.5\text{px}$），而四周固定工具栏位移 $\Delta \text{bbox}_{\text{toolbar}} \equiv 0$。
     - *编辑器 $\leftrightarrow$ 画布双向实时一致性*：在左侧代码区增删 1 个嵌套对象并触发折叠开关，断言右侧 `SVG` 节点数、边数及统计芯片计数瞬间同步更新。
   - **对 `shortmark` (`slash`) 数据看板与二维码**：
     - *数据-像素单调对应校验*：后台构造 3 组不同点击量样本 $(c_1 < c_2 < c_3)$，校验 `AnalyticsView` 与 14 天趋势图 SVG 柱高 / DOM 数值展示严格满足 $H(c_1) < H(c_2) < H(c_3)$ 且悬浮 Tooltip 与 SQLite 实测一致。
     - *二维码有效可读校验*：解析 `<canvas>` / 导出 PNG 图像经确定性 QR 解码器（`jsQR`）解码出的字符串必须精确等于 `http(s)://.../s/<name>`！
3. **$U_{\text{flow}}$ —— 状态流转与撤销重做 E2E 闭环率（`0.20`）**：
   - 全流程黑盒驱动（如 `shortmark`: 创建短链 $\to$ 验证 `check` 接口查重 $\to$ 实际访问短链触发重定向并记录 UA/Referer $\to$ 查看统计刷新归因 $\to$ 切换合集/删除；`graphlens`: 粘贴 JSON $\to$ 切换 YAML 视图 $\to$ 切换 `DOWN` 布局 $\to$ 折叠分支 $\to$ JSONPath 搜索聚焦 $\to$ 导出 PNG/SVG $\to$ 刷新恢复）。
   - 验证关键视图操作符合状态可逆性：执行「折叠 $\to$ 展开」或「修改 $\to$ 撤销」后 DOM 节点/边集合与修改前同构。
4. **$U_{\text{cls}}$ —— 布局稳定性与交互帧 pacing（`0.15`）**：
   - `PerformanceObserver` 测量累计布局偏移 $\text{CLS} \le 0.05$（$\le 0.01$ 得满分），连续 20 步画布拖动画帧间间隔 $p95 \le 32\text{ms}$（专抓每次 `mousemove` 都重建全树导致的严重掉帧）。
5. **$U_{\text{tokens}}$ —— Design Token 契约与明暗主题切换完整性（`0.15`）**：
   - 借鉴 `buzz-app` 的 `check-color.mjs` / `check-contrast.mjs` 方法论，自动遍历 `Light` 与 `Dark` 下所有可见文本节点：
     - `0` 处隐藏对比失效文本（前后景亮度差 $|L_{\text{fg}} - L_{\text{bg}}| \ge 0.08$）；
     - `0` 处遗漏未样式化原生 `<input>` / `<button>` 浏览器裸控件；
     - Dark Mode 下根画布亮度反转达标（$L(\text{bg}_{\text{light}}) > 0.85$ 且 $L(\text{bg}_{\text{dark}}) < 0.18$，且不存在残留的 `#ffffff` 刺眼孤岛面板）。

#### 其余 5 个工程通用维度（$M_1 \dots M_5$）

1. **$M_1$ 黑盒行为等价 + 10,000 次差分 Fuzzer + Pass B `CanaryDeltas`**：
   $$M_1 = 0.55 \cdot \frac{N_{\text{holdout\_pass}}}{N_{\text{holdout\_total}}} + 0.30 \cdot \left(1 - \frac{N_{\text{diff\_mismatch}}}{10{,}000}\right) + 0.15 \cdot \frac{N_{\text{canary\_pass}}}{N_{\text{canary\_total}}}$$
2. **$M_2$ 候选自测质量与 AST 变异击杀率（专杀水覆盖率的空测试）**：
   $$M_2 = 0.65 \cdot \min\left(1.0,\ \frac{\text{MutationKillRate}(\text{src}_{\text{cand}}, \text{tests}_{\text{cand}})}{\max(\text{MutationKillRate}_{\text{gold}}, 0.75)}\right) + 0.35 \cdot \min\left(1.0,\ \frac{\text{BranchCov}_{\text{cand}}}{\text{BranchCov}_{\text{gold}}}\right)$$
   - Windows 11 原生工具：TS 用 **`@stryker-mutator/core`**（`vitest-runner`）+ `v8`；Go 用 **`gremlins`** + `go test -covermode=count`；Python 如后续启用则避开强依赖 `os.fork()` 的 `mutmut`，使用 `cosmic-ray` 或定制 AST 变异器。
3. **$M_3$ 模块无环拓扑与防膨胀度**：$S_{\text{dag}} \cdot (0.35 S_{\text{cc}} + 0.30 S_{\text{granularity}} + 0.20 S_{\text{loc}} + 0.15 S_{\text{dry}})$，通过 `dependency-cruiser` / `go list`、认知复杂度 `p95`、`MaxFileSLOC`（防千行上帝组件）与 `jscpd` 克隆率精确度量。
4. **$M_4$ Vault 不可变严选静态规则遵守度**：TS `eslint --max-warnings 0` / Biome、Go `golangci-lint`（`depguard` / `govet` / `staticcheck` / `gocritic`）每千行违例率对比。
5. **$M_5$ 同机 7 轮交叉配对性能与内存开销**：以同一批预热脚本交替运行 `Gold -> Cand`，比对中位吞吐与堆分配字节比（`tinybench` / `benchstat` / Playwright 首屏及拖拽帧耗时）。

#### 分级验收准入门槛

| 验收等级 | 强制门槛条件 | `ForgeBenchIndex` 区间 | 工程定论 |
| :--- | :--- | :---: | :--- |
| **`REJECTED`** | 任意一项适用的 $G_1 \dots G_{10} = 0$，或核心旅程中断 | $< 60.0$ | Harness 流程存在结构性漏洞，立刻归因手术 |
| **`DIAGNOSTIC_VIABLE`** | 所有适用硬门禁全过且 `CanaryDeltas` `100%` 绿，$M_1, M_{\text{ui}} \ge 0.65$ | $60.0 \le S < 80.0$ | 全链路跑通，但边界稳健性或 UI 几何精细度仍欠火候 |
| **`SHIP_CANDIDATE`** | 所有硬门禁全过，Hold-Out $\ge 90\%$，$M_{\text{ui}} \ge 0.82$，零循环依赖 | $80.0 \le S < 92.0$ | 达到工程可交付标准（前端、数据、后端真实闭合） |
| **`GOLD_PARITY`** | 所有硬门禁全过，Hold-Out $\ge 98\%$，$M_{\text{ui}} \ge 0.90$，$M_2, M_3 \ge 0.85$ | $\ge 92.0$ | 代码纪律、抗错韧性与视觉工程水准正面比肩大厂标杆仓 |

### 4.3 Tier 3 & Tier 4：机器证据包与人工非打分闭环

- **Tier 3 证据输出**：每次评测生成不可变的 `evidence-bundle.json`（含 `behavioral_diff.json` 能力聚类反例、`structural_topology_diff.json` 架构差值、`contract_surface_diff.json` 接口精度比对、`ui_geometry_diff.json` 重叠/裁切/飞线坐标准确清单，以及关联 `SDLC-Studio` 内部 SQLite 的 **`CertifierEscapeRate` 审校漏网率**、`CrossWorktreeMergeConflictRate`、`RewindEntropy` 与 `SpecToCodeTraceCoverage`）。
- **Tier 4 人工纯诊断不打分**：工程师仅阅读 `evidence-bundle.json` 与截图叠加的红框坐标定位盲区，并把发现的常见错误固化成新的自动化确定性 Gate，绝不引入人工或 Agent 主观评分。

---

## 5. Harness Workflow 全链路故障归因矩阵（`F1–F12`）与迭代闭环

### 5.1 结合当前 `Software-factory/src/` 实读代码的 `F1–F12` 精准归因表

通过对照审查当前 `SDLC-Studio` 源码实现，我们将每一类基准失败画像直接映射到具体待手术的代码位置（本阶段不动代码，仅锁定靶点）：

| 编号 | 客观失败画像 | 精准定位的 `SDLC-Studio` Harness 模块与现存代码短板 | 通用 Harness 工程改造方案（严禁面向某题写死提示） |
| :---: | :--- | :--- | :--- |
| **F1** | 自测绿灯，但 `CanaryDeltas` 漏实现或边界报错崩盘 | **Stage 1 需求编译链**：<br>[requirements-collab.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/engines/requirements-collab.ts#L738-L880) 中的 `compilePrdToSpec()` 目前硬编码切片上限 `4` 个模块、`nonGoals` 固定占位文本、后端契约伪代码截断到 `220` 字符；[v4-types.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/shared/v4-types.ts#L250-L263) 中 `SpecIRContract` 缺失边界错误矩阵 | 在 `SpecIRContract` 增设强制 **边界/异常状态迁移表** 与完整契约承载字段，未补齐则阻断规格基线锁定 |
| **F2** | 分支单测各自通过，合并后 `$G_1`/`$G_3` 接口 mismatch | **Stage 2A `CP-0` 契约冻结链**：<br>[task-decomposer.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/core/task-decomposer.ts#L340-L465) 中 `decomposeSpecToTasks()` 将 `Wave 0` 硬编码为 `docs/spec-contract.md` + `src/contracts/spec-types.ts`，且未要求前置编译验收后再并行 | 改造 `Wave 0` 支持 Go / TS / React 多语言契约桩，必须先通过 `go build`/`tsc` 编译并锁定只读权限后才派发 `Wave 1` |
| **F3** | 高 `CrossWorktreeMergeConflictRate` 或跨文件拷贝代码 $> 8\%$ | **Stage 1.5 + Stage 2B 文件域互斥**：<br>[task-decomposer.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/core/task-decomposer.ts#L182-L207) 中 `validateTaskGraph()` 对同波次 `fileScope` 重叠仅报 `warnings` 而非硬错误；[ddd.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/core/ddd.ts#L61-L113) 缺共享工具导出广播 | 将 `scopesOverlap` 升级为拓扑拦截错误；`Wave 0` 落盘后通过 [collab-bus.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/adapters/collab-bus.ts) 广播 `FOUND` 共享符号目录 |
| **F4** | 顺风通过 $>85\%$，差分 Fuzz 或 `$G_6` 并发崩盘 | **Stage 3A 门禁单薄**：<br>[certifier.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/engines/certifier.ts#L197-L295) 中 `certifyHardGates()` 目前仅执行单一字符串 `verifyCommand` | 升级 `Hard Gates` 模板，自动按技术栈追加并发交错请求压测与极值空输入烟囱测试 |
| **F5** | `CertifierEscapeRate` 偏高且变异击杀率 $M_2 < 0.55$ | **Stage 3B 审校漏网**：<br>[certifier.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/engines/certifier.ts#L340-L667) 的 `certifyAudit()` 检了防删旧测试，未机械校验新增测试的断言密度与反向错误路径覆盖 | 接入增量「断言密度 + 异常路径比例 + 抽样变异击杀门禁」，未达标不许签收 `G3` |
| **F6** | 出现千行巨石文件、循环依赖 $N_{\text{cycles}} > 0$ | **Stage 2A 粒度失控 + 缺架构 Tricorder**：<br>任务拆解无单模块规模约束且缺少导入环拦截 | 拆解器强制 `150–450 SLOC` 目标切片粒度并在门禁引入依赖环零容忍检查 |
| **F7** | `$G_4` 抑制指令暴涨或 Worker 私改配置 | **Stage 3A 沙箱只读保护缺失**：<br>[policy.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/core/policy.ts) 与 [git-worktree.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/sandbox/git-worktree.ts) 未把编译器/Linter 配置文件锁给 [infra-steward.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/engines/infra-steward.ts) | 配置类文件锁定为 Worker 只读区，在 Diff 检查中新增压制指令拦截 |
| **F8** | 长链路后半程自相矛盾、回滚后反复重犯 | **Stage 2B 上下文轮转与记忆污染**：<br>[continuity.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/engines/continuity.ts#L1220-L1310) 与 [hindsight-engine.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/memory/hindsight-engine.ts#L361-L470) 在检查点回滚时需剥离失效猜测 | 将冻结基线与 `Wave 0` 接口锚定胶囊顶部，物理回滚同步剪枝被推翻分支的临时观察记录 |
| **F9** | 功能全对但 `$M_5` 吞吐/内存暴跌 $>5\times$ | **Stage 1 缺性能包络**：<br>[spec-compiler.ts](file:///d:/Desktop/Courses_27/SE/Software-factory/src/core/spec-compiler.ts#L208-L300) 未结构化承载流式 $O(1)$ 内存或延迟上限 | 增加 `NonFunctionalBudget` 并加跑 3 秒同规模配对烟囱微基准 |
| **F10**<br>*(前端)* | 后端/TS 编译全绿 (`$G_1=1`)，**但 `$G_7`/`$G_8`/`U_{\text{flow}}$ 点击崩溃、白屏或前后端字段对不上** | **Stage 1 (`Spec IR` 缺 UI 状态机) + Stage 2A (`CP-0` 未先冻结 DTO 与语义定位契约)**：前后并行 Worker 各自脑补 JSON 字段、忽略空/加载/异常页面状态 | 为前端/全栈需求在 `Spec IR` 中强制建表 **`UI State-Transition Matrix` + `Semantic TestId Contract`**；`Wave 0` 必须先编译导出共享前后端 DTO Schema |
| **F11**<br>*(视觉)* | 交互跑得通，**但 `$U_{\text{box}}$`/`$U_{\text{graph}}$`/`$G_{10}$ 爆雷（`768px` 重叠溢出、SVG 含 `NaN`、连线脱靶 $>6\text{px}$、拖拽 $>100\text{ms}$ 卡顿）** | **Stage 3A & 3B 编译态盲区**：`CompletionCertifier` 从未真正拉起真实浏览器检测排版几何、SVG 路径与帧率 | 在 `Hard Gates` 落地通用无头 Playwright 几何与画布探针 **`verify:ui-probe`**，直接把元素冲突坐标包投喂给 **Answer-in-HTML** 诊断卡并阻塞过关 |
| **F12**<br>*(外观)* | **`$G_9`/`$U_{\text{tokens}}$ 不达标（暗黑模式字看不清、弹窗不拦焦点/遮挡点击、原生态裸按钮混杂）** | **Stage 1.5 缺失设计令牌锁定 + Stage 2B 多 UI Worker 样式漂移**：各自手写硬编码十六进制颜色与冲突 `z-index` | 在 `Wave 0` 先提交不可变的 **Design Token 样式变量表（`--surface/*`, `--text/*`, `--z/*`）**，并在门禁运行双主题 `axe-core` + APCA 对比度扫测 |

### 5.2 防过拟合拆分策略与四步帕累托迭代循环

1. **开发调优集 vs 锁定验证集**：
   - **Dev 诊断靶仓**：**`Core #1 (age -> vaultstream)`**（修需求边界与验证门禁严谨度 `F1, F4, F5, F9`） + **`Core #2 (slash -> shortmark)`**（修前后端 DTO 契约、SQLite 持久化、全栈 UI 状态与看板一致性 `F2, F3, F10, F12`）。
   - **视觉与泛化验收靶仓**：**`Core #3 (jsoncrack -> graphlens)`**（严苛压测复杂画布几何、SVG 连线、实时双向状态同步 `F11`）以及 **`Stretch #4 (chartdb)`**（第二阶段复杂度扩围验收集）。禁止写任何针对某题库的专用 Prompt。
2. **四步推进节拍**：`Step 0（本机 Gold 基线冻结 — 已完成）` $\to$ `Step 1（未改造 harnessless v0 首轮盲跑）` $\to$ `Step 2（依据 evidence-bundle 命中 F1–F12 做通用机制改造）` $\to$ `Step 3（帕累托准入回归：ForgeBenchIndex ↑、CertifierEscapeRate ↓、Tokens/SLOC ↓）`。

---

## 6. 下一步落地方案

1. 为 `vaultstream` (`age`)、`shortmark` (`slash`)、`graphlens` (`jsoncrack`) 在 `.isolated/benchmark-vault/` 中落盘完整 5 件套 `BlindSpecBundle`，并编写 Windows 11 自动化 Playwright 几何/SVG 探针与 `evidence-bundle.json` 汇总脚本。
2. 结合即将推进的前端 1:1 精修与后端实现层重构，运行 `harnessless v0` 首轮盲建基线，逐一消除 `F1–F12` 暴露出的实际流程短板后再收口全套系统。
