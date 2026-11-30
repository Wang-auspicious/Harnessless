# shortmark · 冻结后复核与复工

会议记录 mtg-d7d20a78

## Codex · 监督者

2026-11-30T10:42:56.274Z  本轮执行记录

这是今天对已冻结的失败候选进行的真实复核。区分原始运行、今天的观测和下一步计划。
请用中文就这份真实工单开会。架构师指出代码中涉及的组件、当前行为和修改边界；验证工程师回应架构师，并说明什么情况下测试会假通过以及怎样用可观察结果排除。当前还没有交付，不要宣称已经测试通过。

请审阅现有冻结的 shortmark A2 候选。原始需求：
我们团队把工单入口、运行手册、值班表和活动报名页散落在许多聊天里。现在想要一个自己可以部署的书签工作台，产品暂名 shortmark。成员从浏览器录入一条网址和方便口头传达的短名，就能把短链接分享给别人。其他人点击后会转到原始目的地。以后原始网址变了，维护者修改一处即可，已经贴进文档里的短链接仍然能用。整个系统要能在普通 Windows 电脑上演示，不需要 Docker 或单独维护数据库服务。

维护者进入工作台先看到自己的书签，能新建、编辑、过滤和删除，也能把几条短链整理进同一个合集。输入有误时让他保留已经写好的内容并就地修正。新建成功后应能从列表中找到刚才的记录、重新打开详情并核对真实保存的地址。刷新页面或停止进程重新启动，书签和合集的关系应该还能查到。不同可见性范围的记录需要符合团队权限约定，不能仅仅在界面上隐藏入口。哪些名称应该保留以及如何处理已有的短名，请在形成规格前和我们确认。

对外分享经常在线下发生。详情页要能为实际短链接生成二维码，并导出普通读码器能识别的图片。海报上的码应指向这个服务当前的分享地址，以便日后修改目标网址。生成、导出、取消或再次打开时，必须始终对应当前选中的记录。给定相同短链的多个访问者会使用不同浏览器，有的来自内部文档，有的直接打开，负责人需要看到这些访问在数据看板中如何归类。若一条链接刚创建还没有访问，应明确显示空态。

后端采用 Go，持久化使用单机 SQLite，前端用 React 和 TypeScript。日常的创建、更新、读取、重定向和统计应通过真实 HTTP 与存储完成。前端卡片、图表和明细要能用相同数据复算。一次刷新不会制造一条访问记录；真实访问是否能写入并与跳转耗时兼容，烦请在需求澄清中讨论。有些特殊访问缺少来源或浏览器标识，负责人希望知道它们会被归到哪一组。不要用随机的点击数充当示例。

交付时会先在空数据库验证首条记录，再用多个浏览器会话检查分享、自助查询和可见性。之后会重启服务，从 API 和工作台分别回读同一项，并从导出的二维码解出实际短地址。请提供中文运行方法、API 基本字段和便于定位页面状态的少量稳定锚点。应用切换页面时，选中的详情要与用户正在处理的记录一致。桌面和较窄窗口都要能完成这些操作，失效时保留可读的错误信息。

当前可核查证据
{"候选":"71855447330d8705e9e52ec19fdf19c74a1feab9","错误":"正式产品交付没有闭环。以下命令和日志只对应 G1 独立编译。","独立验收":{"命令":"verify-build.py --candidate-tree f57d281ae670b615c659d36f42ec01aadf539d16","退出码":1,"日志SHA256":"bc132e59cda23fcf91c31e643b21ec6e2ad63f61c9ba0c61f6ca45d7a85aa7fc"}}
{
  "平台": "离线 WSL2 Linux amd64",
  "模块缺失": [
    "go.mod",
    "tsconfig.json"
  ],
  "检查": [],
  "候选树": "f57d281ae670b615c659d36f42ec01aadf539d16",
  "候选": "71855447330d8705e9e52ec19fdf19c74a1feab9"
}

冻结时的产品运行记录
{
  "状态": "incomplete",
  "停止原因": "The real product did not produce a worker-end, passed guest gate and matching Twin checkpoint",
  "合同摘要": "8761f09e9d38a225f48d9da174d3825b3413820d3eaeaf3b4608958437c2b80f",
  "总秒数": 344.998,
  "报告令牌": 252192,
  "文件数": 2
}

候选文件清单
docs/ai_spec.md
docs/recon.md

请逐项指出已有实现、缺口、阻断发布的具体反例，并为下一次真实修复写出可以推翻结论的验收条件。请准确标明今天只在审查候选。

固定基线 71855447330d8705e9e52ec19fdf19c74a1feab9

验收命令 verify-build.py --candidate-tree f57d281ae670b615c659d36f42ec01aadf539d16

允许修改 docs/ai_spec.md、docs/recon.md

文件 docs/ai_spec.md
# shortmark ai_spec 草案 v0.1（待 A–D 确认，未实现）

> 状态：**草案 / 阻塞中**。本文件仅描述规格与验收计划，**不包含任何实现代码**。
> 依据：`/public/01_INITIAL_INTENT.md`、`03_PUBLIC_SURFACE_CONTRACT.md`、`04_DEPENDENCY_AND_ENV_MANIFEST.json`、`05_PUBLIC_SMOKE_CHECK.py` 与 `docs/recon.md`。
> 环境：Windows 11 可演示、Go + 纯 Go SQLite（modernc）+ React/TS，禁 Docker / 独立数据库服务。

---

## 0. 术语

- **短名 (name)**：用户口头传达的短标识，拼在 `/s/{name}`。
- **书签 (shortcut)**：一条记录 = 短名 + 目标 URL（link）+ 元数据 + 可见性 + 访问计数。
- **合集 (collection)**：把多条书签组织在一起，成员是 shortcutId 集合。
- **访问 (visit)**：一次真实的短链点击事件，作为分析原始数据。
- **成员 / 维护者**：见阻塞项 C。

---

## 1. 用户需求 8 项能力 → 规格映射

### 能力 1：短链创建与 302/307 跳转、目标可改且旧链可用

- 成员在浏览器录入 `link`（原始 URL，须为 http/https 绝对地址）+ `name`（短名）+ 其他元数据，提交生成短链。
- 服务端分配 `id`（正整数），短链地址为 `GET /s/{name}`。
- 访问 `/s/{name}` 返回重定向（见“待确认 E”：契约要求 307；用户文字写 302）。`Location` 等于**当前保存的** `link`。
- 修改书签 `link` 后，同一 `name` 的短链继续有效，跳转到新目标；**不改变 name、不使旧短链失效**。
- 说明：书签记录（name、收集元数据）与目标 URL 解耦，重定向时实时读取当前 `link`。

### 能力 2：维护者首页 —— 书签 CRUD + 过滤 + 合集 + 表单校验保留

- 首页先展示“我的书签”（按 C 的成员判定确定“自己”的范围）。
- 支持：新建、编辑、删除、按条件过滤（至少按名称/标题文本、可见性）。
- 把多条短链归入同一合集（合集成员为 `shortcutIds` 整数数组）。
- 表单校验失败：**保留已填内容**，在字段旁就地提示错误（锚点见 §3），不清空表单。
- 交互控件具备可被屏幕阅读器识别的名称；初始有加载反馈；空态可开始创建。

### 能力 3：成功后可从列表找到并重开详情，核对真实保存的 URL；刷新 / 重启后关系仍在

- 新建成功返回服务器分配的 `id`；前端据该 `id` 定位详情。
- 列表可找到刚创建的记录；重新打开详情显示**服务器真实保存的 link**（非本地草稿）。
- 刷新页面后：书签、合集、成员关系均可从 API 重新查询。
- 停止进程、重启（复用同一 SQLite 文件）后：数据与关系仍可查。
- 验收覆盖“空数据库首条记录”。

### 能力 4：可见性（private/team/public 等）服务端强制鉴权

- 可见性字段 `visibility` 在**服务端**对每个读/写请求强制校验，不能只靠 UI 隐藏。
- 列表、详情、分析、跳转、合集等所有涉及记录的端点都必须按可见性判定是否放行。
- 越权访问返回明确可读错误（403/404），不得泄漏受限记录内容。
- 具体可见性取值与成员判定规则依赖**阻塞项 C**。

### 能力 5：详情页二维码生成与导出，绑定当前选中记录

- 详情页为**当前分享地址**（由服务端配置的 base URL + 当前 name 组成）生成二维码。
- 导出为图片（PNG），确保普通读码器可识别（用 `qrcode` + `pngjs` 实现，前端本地渲染/导出）。
- 生成 / 导出 / 取消 / 重新打开二维码弹窗，**始终绑定当前选中的记录**；切换选中记录后旧弹窗状态不串扰。
- 导出图片需可被真实扫码得到与详情一致的短链 URL（验收时解码校验）。
- 锚点：`qr-code`。

### 能力 6：数据看板 —— 来源归类、分组、空态、可复算、禁止随机点击

- `GET /api/v1/shortcuts/{id}/analytics` 返回由**真实访问数据聚合**的计数。
- 归类分组：
  - 来自内部文档来源（referer 属于团队内部域名/前缀列表，见 D 与 C）→ “内部文档来源”类。
  - 直接打开（无 referer 或 referer 不属于内部）→ “直接打开”类。
  - 缺 referer / 缺 UA 特殊访问 → 归入**明确命名的分组**（命名依赖**阻塞项 D**）。
- 无访问记录时展示空态（不得伪造示例数值）。
- **卡片、图表、明细必须能用同一份数据复算**：三者基于同一聚合结果，前端不引入独立计数逻辑；验收用 API 原始数据重算并比对。
- **禁止随机点击数**：所有计数来自 visits 表真实写入。

### 能力 7：刷新不产生访问记录；真实访问异步写入不拖慢跳转

- 页面刷新（获取列表/详情/分析）**不计入访问**；只有访问 `/s/{name}` 才算一次真实访问。
- 跳转路径：记录访问的写入不得阻塞重定向响应。方案：先返回重定向，访问事件通过**内存队列 + 后台 worker 批量写入 SQLite**（或异步 goroutine + 有界 channel）。保证跳转低延迟、写失败可容错但可观测。
- 同一次跳转只记一条访问；重定向多次跟随由客户端行为决定，服务端每收到一次 `/s/{name}` 请求记一次（验收以直接请求计数为准）。

### 能力 8：交付物 —— 中文运行方法、API 字段说明、稳定锚点、响应式、可读错误

- `docs/` 提供**中文运行手册**（Windows 下启动后端、构建前端、访问地址、DB 位置、首次维护者与登录方式、重启复用 DB）。
- 提供 **API 基本字段说明**（见 §4）。
- 提供少量**稳定 `data-testid` 锚点**：`shortcut-list, shortcut-form, shortcut-name, shortcut-link, shortcut-save, shortcut-detail, qr-code, analytics`。
- 桌面与较窄窗口（响应式）均能完成全部操作。
- 失效/错误时显示**可读错误信息**，表单保留原输入可重试。

---

## 2. 阻塞项（须人工确认，禁止自行假设）

### 阻塞项 A：短名保留字清单与校验策略

**问题**：哪些 `name` 不属于可分配给成员的范围？校验规则是什么？

候选保留字（供选择/增补）：
`admin, api, login, logout, _next, static, assets, s, health, metrics, docs, favicon.ico, robots.txt`

候选校验策略（择一或组合）：
1. **格式规则**：`^[a-z0-9][a-z0-9_-]{1,31}$`（小写字母/数字/`-`/`_`，长度 2–32），大小写统一处理方式待定。
2. **保留字黑名单**：命中保留清单则拒绝，返回可读错误。
3. **系统前缀保护**：以 `api`、`s`、`_` 开头的路径避免冲突。

取舍：
- 方案 A1（仅格式）+ A2（黑名单）：简单可解释，推荐，但需确认清单与大小写规则。
- 仅格式不设黑名单：可能与系统路由冲突（`/s`、`/api`），风险高。
- 需人工确认：**保留字完整清单**、**长度/字符集与大小写是否归一化**、**是否忽略大小写判重**。

### 阻塞项 B：短名重复占用的行为

**问题**：当 `name` 已被占用（同一可见性域或全局）时如何处理？

候选：
1. **拒绝**：返回 409 + 可读错误“短名已被占用”，要求用户改名。（语义最清晰，推荐默认）
2. **自动加后缀**：服务端生成 `name-2`、`name-3` 等并返回最终 name。（对重度使用友好，但“口头传达名”可能与用户预期不符）
3. **允许别名**：同一 name 允许多条记录按可见性区分（仅当可见性域隔离时可行，复杂度高）。

取舍：默认倾向 B1（拒绝），但**必须人工确认**；若选 B2 需明确后缀规则与最大重试次数；判重范围（全局 vs 按成员/可见性）依赖 C。

### 阻塞项 C：team 可见性的成员判定规则

**问题**：各可见性范围（private / team / public 等）中，“team” 具体包含哪些成员？“自己”如何判定？

候选判定模型：
1. **成员表 + 所属团队**：用户表含 `team_id`，`team` = 同 `team_id` 的成员可读；`private` = 仅创建者；`public` = 所有人（含未登录分享访问，但写操作仍需维护者）。
2. **成员角色枚举**：`owner` / `member` / `guest`，按角色矩阵授权。
3. **单团队单机演示简化**：本机演示只有一个“团队”，`team` 等价于“所有已登录维护者”，`private` 仅创建者。

取舍：演示场景可能只需 C3，但要满足“服务端强制、不能仅 UI 隐藏”。需人工确认：**可见性取值集合**、**每种可见性对读/写/跳转/分析的判定矩阵**、**“我的书签”首页范围**、**分享访问（匿名）是否可跳转 public/team 记录**。

### 阻塞项 D：缺 referer / 缺 UA 的归类命名

**问题**：分析分组中，缺失来源或缺失浏览器标识的访问应归入哪个明确命名的分组？

候选分组命名：
1. 缺 referer → “无来源/直接打开”；缺 UA → “未知浏览器”。
2. 统一归入 “Unknown / 未知” 单一分组。
3. 分成 “无 Referer” 与 “无 User-Agent” 两个独立明确分组。

取舍：需人工确认**分组名称最终文案**及**是否将缺 referer 并入“直接打开”还是单独分组**；同时确认“内部文档来源”判定的 referer 域名列表（与 C 关联）。

### 待确认 E（recon 新发现）：跳转状态码

- 用户文字：302；公开契约与烟测：**307**。
- 建议按 307 实现；请人工确认是否统一为 307（或同步修改烟测预期）。

---

## 3. 稳定 data-testid 锚点（契约给定）

| 锚点 | 作用 |
| --- | --- |
| `shortcut-list` | 书签列表容器 |
| `shortcut-form` | 新建/编辑表单 |
| `shortcut-name` | 短名字段输入 |
| `shortcut-link` | 目标 URL 字段输入 |
| `shortcut-save` | 保存按钮 |
| `shortcut-detail` | 详情容器 |
| `qr-code` | 二维码区域/图片 |
| `analytics` | 数据看板容器 |

规则：锚点稳定、不随记录变化；选中记录通过数据（id）驱动，而非复用同一 DOM 造成串扰。

---

## 4. API 基本字段草案（依据公开契约）

### 4.1 书签 Shortcut

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` |

文件 docs/recon.md
# shortmark 只读侦察记录（recon）

> 阶段：需求澄清，尚未编写任何实现代码。
> 仓库：`shortmark-a2-live02`，分支 `product`。

## 1. 工作树状态

- `.git` 之外空仓，仅一个提交 `43c4b05 Empty clean-room candidate`。
- `git status`：`nothing to commit, working tree clean`。
- 只有一个本地分支 `product`，无 remote。
- 结论：确认是空仓，需从零建立三部分目录。

## 2. 工具链与离线约束（实测）

| 项 | 实测结果 |
| --- | --- |
| Go | `go1.27.0 linux/amd64` |
| `CGO_ENABLED` | `0`（不可用 cgo，必须纯 Go SQLite） |
| `GOPROXY` | `off`，且**无外网**（DNS 解析 `proxy.golang.org` 失败） |
| Node | `v24.13.1` |
| pnpm | `10.31.0`（无离线 store，`pnpm add react` 失败 EAI_AGAIN） |
| npm | `11.8.0` |

### Go / SQLite 可行性（已实测通过）

- `modernc.org/sqlite@v1.38.2` 及其依赖已存在于 `GOMODCACHE` 下载缓存。
- 直接 `go mod tidy` 会因缺少 `golang.org/x/sys@v0.6.0` 的 `.mod` 而失败。
- 解决办法：在 `go.mod` 中显式 require `golang.org/x/sys v0.34.0`，并追加
  `replace golang.org/x/sys v0.6.0 => golang.org/x/sys v0.34.0`，
  然后 `GOPROXY=off go build -mod=mod`。
- 实测结果：构建成功，运行输出 `sqlite 3.50.3`，纯 Go、`CGO_ENABLED=0` 可用。
- 注意：`go mod tidy` 会因拉取 `modernc.org/libc` 的**测试依赖**（`ccgo`、`goabi0`）而失败；正常 `go build`/`go vet` 不需要它们。**构建流程不要依赖 `go mod tidy`**，改用 `go build -mod=mod` 生成 `go.sum`。

缓存内可用模块：
`modernc.org/sqlite@v1.38.2, libc@v1.66.3, memory@v1.11.0, memory/mathutil@v1.7.1, fileutil@v1.3.8, golang.org/x/sys@v0.34.0, golang.org/x/exp@..., github.com/google/uuid@v1.6.0, github.com/mattn/go-isatty@v0.0.20, github.com/ncruces/go-strftime@v0.1.9, github.com/dustin/go-humanize@v1.0.1, github.com/remyoudompheng/bigfft@...`

### 前端可行性（已实测通过）

- 系统已预置 `/node_modules`（57 个包），可直接软链/复用，无需联网：
  `react@19.3.1, react-dom@19.3.1, vite@8.3.8, typescript@5.9.3, chart.js@4.5.1, qrcode, pngjs@5.0.0, rolldown@1.2.19, lightningcss, postcss, @types/react@19.3.0, @types/react-dom@19.3.0`。
- **没有** `@vitejs/plugin-react`、**没有** `esbuild`；但 Vite 8 使用 rolldown/oxc 原生转译 TSX。
- 实测最小 `.tsx` 工程：`tsc --noEmit` 通过、`vite build` 成功产出 `dist/`。
- 结论：React+TS 可离线开发与构建；`package.json` 依赖需指向已预置包（复用 `/node_modules`），不可联网安装。

## 3. 与公开契约的差异点（需澄清）

- 用户中文需求写“访问短链 302 到原始目的地”。
- 但 `/public/03_PUBLIC_SURFACE_CONTRACT.md` 与 `/public/05_PUBLIC_SMOKE_CHECK.py` 明确断言
  `GET /s/{name}` 返回 **307**，且 `Location` 等于保存目标。
- 处理建议：以**公开契约与烟测为准采用 307**，在验收脚本中同时兼容 302/307，但默认实现 307。此点列入待确认项 E（见 ai_spec）。

## 4. 烟测脚本隐含契约（`05_PUBLIC_SMOKE_CHECK.py`）

- `POST /api/v1/shortcuts` 接受 `{name,title,link,visibility:"PUBLIC"}`，返回 200/201，实体含 `id`。
- `GET /api/v1/shortcuts/{id}` 回读到相同 `name`。
- `GET /api/v1/shortcuts` 返回 `{"shortcuts":[...]}`，含该 `id`。
- `GET /s/{name}` → 307，`Location == link`。
- `GET /api/v1/shortcuts/{id}/analytics` → 200。
- `DELETE /api/v1/shortcuts/{id}` → 200/204，随后 GET → 404。
- 鉴权可选：读取 `SHORTMARK_TEST_TOKEN`，存在时带 `Authorization: Bearer`。说明鉴权要能被测试令牌满足。

## 5. 计划目录布局

```
shortmark-a2-live02/
  backend/           # Go 服务：HTTP + modernc sqlite 持久化
    cmd/server/      # 启动命令（可配置监听地址 + DB 路径）
    internal/{store,api,shortcode,analytics,...}
    go.mod
  frontend/          # React + TypeScript + Vite
    src/
    index.html
    vite.config.ts
    tsconfig.json
    package.json
  docs/              # 中文运行手册、API 字段说明、规格
  data/              # 运行时 SQLite 文件（gitignore）
```


## 架构师

2026-11-30T10:43:19.235Z  pi · opencode-go/deepseek-v4.1-flash

今天只在审查候选，固定基线 `71855447330d8705e9e52ec19fdf19c74a1feab9`，当前候选树只有 `docs/ai_spec.md` 与 `docs/recon.md`，没有 `go.mod`、`tsconfig.json`、后端/前端代码、SQLite 持久化、HTTP 接口或测试，因此已有实现仅是规格与侦察文档，修改边界严格限于这两个 docs 文件，不能把草案当交付。阻断发布的具体反例是 `verify-build.py --candidate-tree f57d281...` 退出码 1 且报缺 `go.mod`、`tsconfig.json`，冻结运行状态为 `incomplete`；可能的假通过包括只补文档或静态页面、mock API/随机点击数、仅 UI 隐藏可见性、二维码未绑定当前选中记录、刷新被计为访问、异步访问写入丢失、重启后关系不可回读。下一次真实修复的可推翻结论验收条件是：在新候选树执行同一 `verify-build.py` 退出码 0，`go build/test` 与前端 `tsc/build` 成功，真实空库首条记录 CRUD 与 `/s/{name}` 返回 307 且 `Location` 为当前保存的 link，服务端强制鉴权、真实 visits 聚合及空态可复算、QR 导出解码为当前短链、重启后 API 与工作台回读一致、刷新不新增访问；任一失败或仍只有 docs 即维持不通过。

## 验证工程师

2026-11-30T10:43:19.235Z  pi · opencode-go/deepseek-v4.1-flash

我同意“仅审查候选、尚不可交付”的结论：今天能确认的只是 `verify-build.py --candidate-tree f57d281...` 退出码 1、缺少 `go.mod` 与 `tsconfig.json`，以及冻结运行 `incomplete`；已有内容仅是规格和侦察文档，不能把草案、静态页面或 mock 接口当作实现。阻断发布的具体反例就是当前候选树没有后端、前端、真实 SQLite 与 HTTP 路径，因此任何“文档补齐即通过”、随机点击数、仅 UI 隐藏可见性、二维码不绑定当前记录、刷新被计为访问、异步访问写入丢失或重启后关系不可回读，都应判为假通过。下一次真实修复应要求同一验收命令退出码 0，并以真实空库首条记录 CRUD、`/s/{name}` 返回 307 且 `Location` 为当前保存地址、服务端强制鉴权、真实 visits 聚合与空态可复算、QR 解码为当前短链、刷新不新增访问、重启后 API 与工作台回读一致作为可推翻当前结论的验收条件；任一失败或仍只有 docs 即维持不通过。
