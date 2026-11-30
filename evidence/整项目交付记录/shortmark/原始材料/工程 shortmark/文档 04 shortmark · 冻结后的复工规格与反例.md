# shortmark A2 候选交接工程文档

> **本文档信息**：仅依据当前候选树中的 `docs/ai_spec.md`、`docs/recon.md` 与本次评审会议记录编写。编写过程中**未运行任何命令、未查看材料之外的仓库内容、未修改任何文件**。
> **审查结论先行**：今天（本次评审）**只审查候选**。候选树中不存在后端、前端、SQLite、HTTP 接口、测试或构建文件，因此下文所有“调用链”“接口”“函数边界”均为**计划**，不是已经观察到的事实。

---

## 1. 固定基线与审查状态（事实）

| 项 | 值 | 性质 |
| --- | --- | --- |
| 固定基线 | `71855447330d8705e9e52ec19fdf19c74a1feab9` | 事实（会议记录/材料给定） |
| 候选树 | `f57d281ae670b615c659d36f42ec01aadf539d16` | 事实 |
| 候选树文件清单 | 仅 `docs/ai_spec.md`、`docs/recon.md` | 事实 |
| 独立验收命令 | `verify-build.py --candidate-tree f57d281ae670b615c659d36f42ec01aadf539d16` | 事实 |
| 该命令结果 | 退出码 **1**，日志 SHA256 `bc132e59cda23fcf91c31e643b21ec6e2ad63f61c9ba0c61f6ca45d7a85aa7fc` | 事实（来自材料，未复跑） |
| 缺失模块（命令报告） | `go.mod`、`tsconfig.json`；`"检查": []`（未执行任何检查） | 事实 |
| 冻结时产品运行状态 | `incomplete`，停止原因：“The real product did not produce a worker-end, passed guest gate and matching Twin checkpoint” | 事实 |
| 冻结运行规模 | 总秒数 344.998，报告令牌 252192，文件数 2 | 事实 |

**可以直接说出口的结论**：已有实现是**规格草案 + 只读侦察记录**两类文档，没有任何可运行产品。任何把草案、静态页面或 mock 接口当作交付的判断，都与上述证据不符。

---

## 2. 计划与事实的区分

接手时必须逐条保持这个区分，不得把右列写成左列。

| 层面 | 已经观察到的事实 | 仍是计划 / 未验证 |
| --- | --- | --- |
| 仓库 | 空仓，单提交 `43c4b05 Empty clean-room candidate`，分支 `product`，无 remote，工作树干净（`docs/recon.md` §1 记录） | 三部分目录（backend/frontend/docs）尚未建立 |
| 工具链 | `go1.27.0 linux/amd64`、`CGO_ENABLED=0`、`GOPROXY=off`、无外网、Node `v24.13.1`、pnpm `10.31.0`、npm `11.8.0` | — |
| SQLite 可行性 | recon 用 `modernc.org/sqlite@v1.38.2` + `golang.org/x/sys v0.34.0` replace 方案实测构建成功，运行输出 `sqlite 3.50.3` | 本项目内的 schema、迁移、连接配置均未写 |
| 前端可行性 | recon 用预置 `/node_modules` 实测最小 `.tsx` 工程 `tsc --noEmit` 通过、`vite build` 产出 `dist/` | shortmark 的页面、路由、状态管理均未写 |
| 接口 | 只有 `05_PUBLIC_SMOKE_CHECK.py` **隐含**的契约形状（recon §4 转录） | 实际 handler 未实现、未联调 |
| 数据 | 无 | visits/shortcuts/collections 表结构未定 |
| 验收 | 独立验收命令退出码 1（失败） | `go build/test`、`tsc/build`、空库 CRUD、重启回读等均未在新树上跑过 |

---

## 3. 本次改动的文件边界

### 3.1 本次评审阶段允许修改（严格）

| 文件 | 允许的修改 | 约束 |
| --- | --- | --- |
| `docs/ai_spec.md` | 补全 §4 API 字段表（材料中该表被截断在 `id` 一行）、把阻塞项结论回填为“已确认/未确认”、把实现计划写清 | 不得把未确认项写成已确认；不得删除阻塞项 |
| `docs/recon.md` | 追加新的侦察条目（新环境、新实测） | 不得改写已有实测事实；不得伪造成“实现已完成” |

### 3.2 必须保留、不得改写的内容

1. `docs/recon.md` §1 的“空仓”结论与提交哈希 `43c4b05`——这是历史事实，即使后来新增了代码也要保留并另起小节说明新增内容。
2. `docs/recon.md` §2 的实测工具链版本、`GOPROXY=off`、缓存模块清单、`go mod tidy` 会失败的结论与 `go build -mod=mod` 替代方案。
3. `docs/recon.md` §4 转录的烟测隐含契约（端点、状态码、响应形状）。
4. `docs/recon.md` §3 与 `docs/ai_spec.md` 待确认 E 的 **302 vs 307 冲突**记录，不得单方面删除其中一方。
5. `docs/ai_spec.md` 的阻塞项 A–E 原文与“待人工确认”标记。
6. §1 表格中的基线哈希、候选哈希、日志 SHA256、冻结运行记录——任何一处都不得覆盖。

### 3.3 下一次真实修复才允许新增的文件（计划，本候选不涉及）

依据 `docs/recon.md` §5 的计划布局：

```
backend/cmd/server/                 # 启动命令，可配置监听地址 + DB 路径
backend/internal/{store,api,shortcode,analytics,...}
backend/go.mod
frontend/src/  frontend/index.html  frontend/vite.config.ts
frontend/tsconfig.json  frontend/package.json
docs/                               # 中文运行手册、API 字段说明
data/                               # 运行时 SQLite（gitignore）
```

> 注意：这些目录**当前不存在**。recon 的前端可行性验证是在**另一个最小工程**上做的，不能视为 shortmark 前端已存在。

---

## 4. 计划调用链

以下三条链均为**设计意图**。函数名是实现时的占位建议（材料只给出 `internal/{store,api,shortcode,analytics}` 这一层划分，未给出任何函数名），实现后须回填到 `docs/ai_spec.md`。

### 4.1 链 A：书签 CRUD（HTTP → store → SQLite）

```
浏览器 (React)
  └─ fetch POST /api/v1/shortcuts
       └─ internal/api        : 解析 JSON、参数校验、可见性鉴权
            └─ internal/shortcode : 校验 name 格式/保留字/占用
                 └─ internal/store    : INSERT 到 shortcuts(+collections 关系)
                      └─ modernc sqlite 文件（单机，路径可配置）
       ← 200/201 + 实体（含 id）
  └─ fetch GET /api/v1/shortcuts            （列表，“我的书签”）
  └─ fetch GET /api/v1/shortcuts/{id}       （详情，返回服务器真实保存值）
  └─ fetch DELETE /api/v1/shortcuts/{id}    （删除）
```

**认证**：recon §4 记录烟测会读取 `SHORTMARK_TEST_TOKEN`，存在时带 `Authorization: Bearer <token>`。因此鉴权实现必须能被测试令牌满足。

**必须遵守的约束**（来自 ai_spec 能力 2/3/4）：
- 创建成功返回服务器分配的 `id`，前端按该 `id` 打开详情；详情显示**服务器真实保存的 link**，不是本地草稿。
- 校验失败保留用户已填内容，就地提示错误，不清空表单。
- 可见性必须在**服务端**对每个读/写请求校验；列表、详情、分析、跳转、合集全部适用；越权返回 403/404 且不泄漏内容。
- 刷新/重启后，书签、合集、成员关系都能重新查到。

### 4.2 链 B：短链重定向 + 访问记录（本次最需要小心的链）

```
浏览器 GET /s/{name}
  └─ internal/api 或 shortcode 路由
       ├─ internal/store 查询 name → 当前保存的 link
       ├─ 立即写 307 + Location: <当前 link>        ← 不得被写入阻塞
       └─ 将 visit 事件放入内存队列（有界 channel）
              └─ 后台 worker 批量写入 visits 表（异步、失败可容错但可观测）
```

**关键点**（ai_spec 能力 1/7，recon §3/§4）：
- 状态码冲突未裁定：用户文字写 302，公开契约与烟测断言 **307**。recon 建议按 307 实现、验收脚本兼容 302/307。**在阻塞项 E 得到人工确认前，文档中不得单方面宣布为 302 或 307 已定。**
- `Location` 必须等于**当前保存的** `link`：修改目标后同一 `name` 仍有效并跳新目标，旧短链不失效。
- 只有 `GET /s/{name}` 计入访问。`GET /api/v1/shortcuts`、详情、analytics 等**刷新不产生访问记录**。
- 同一请求只记一条；用户浏览器跟随重定向属于客户端行为，服务端以收到的 `/s/{name}` 请求数计。

### 4.3 链 C：二维码与数据看板（前端聚合展示）

```
详情页选中记录 (id)
  ├─ 分享地址 = 服务端配置 base URL + "/s/" + name
  ├─ 前端本地用 qrcode + pngjs 生成 PNG 并导出     ← 锚点 qr-code
  └─ GET /api/v1/shortcuts/{id}/analytics
       └─ internal/analytics: 从 visits 表真实聚合
       ← 卡片 / 图表 / 明细三者共用同一份聚合结果

切换选中记录 → 二维码弹窗、导出内容、analytics 必须重新绑定到新 id
```

**必须遵守的约束**：
- 二维码内容指向该服务**当前的分享地址**（`/s/{name}` 形式），而非目标 URL，以便日后改目标。
- 生成/导出/取消/重新打开始终对应当前选中记录，切换后不串扰。
- 导出图片须能被普通读码器解码为当前短链 URL。
- 分析计数全部来自真实 visits；无访问时显示空态；禁止随机点击数；卡片、图表、明细可用同一份 API 数据复算一致。
- 缺 referer / 缺 UA 的访问必须归入**明确命名**的分组——命名尚未确认（阻塞项 D）。

---

## 5. 接口契约

### 5.1 已由材料给出的部分（recon §4 转录的烟测隐含契约）

| 方法与路径 | 期望 | 备注 |
| --- | --- | --- |
| `POST /api/v1/shortcuts` | 200/201，响应体含 `id` | 请求体至少含 `name,title,link,visibility` |
| `GET /api/v1/shortcuts/{id}` | 回读到相同 `name` | — |
| `GET /api/v1/shortcuts` | `{"shortcuts":[...]}` 且含该 `id` | 列表包在对象里，不是裸数组 |
| `GET /s/{name}` | 307，`Location == link` | 与用户文字 302 冲突，见待确认 E |
| `GET /api/v1/shortcuts/{id}/analytics` | 200 | 字段形状未给出 |
| `DELETE /api/v1/shortcuts/{id}` | 200/204，随后 GET 该 id → 404 | — |
| 鉴权 | 读取 `SHORTMARK_TEST_TOKEN`，存在时带 `Authorization: Bearer` | 令牌缺失时的行为未定义 |

### 5.2 请求/响应示例（字段形状取自 recon §4，域名为示意值）

创建：

```http
POST /api/v1/shortcuts
Authorization: Bearer <SHORTMARK_TEST_TOKEN>
Content-Type: application/json

{"name":"runbook","title":"值班手册","link":"https://docs.example.internal/runbook","visibility":"PUBLIC"}
```

```http
HTTP/1.1 201 Created
Content-Type: application/json

{"id":1,"name":"runbook","title":"值班手册","link":"https://docs.example.internal/runbook","visibility":"PUBLIC"}
```

跳转（改目标后同样成立）：

```http
GET /s/runbook

HTTP/1.1 307 Temporary Redirect
Location: https://docs.example.internal/runbook
```

删除后：

```http
DELETE /api/v1/shortcuts/1   -> 204
GET    /api/v1/shortcuts/1   -> 404
```

### 5.3 契约中尚不可用的部分

- `docs/ai_spec.md` §4.1 的 Shortcut 字段表在材料中**被截断，只有 `id` 一行**；其余字段（`name/title/link/visibility/createdAt/...`）的类型与命名需在下次修复时补全并成为契约。
- 可见性取值集合未统一：烟的测用大写 `"PUBLIC"`，草案用 `private/team/public` 小写。二者关系与大小写归一化规则属于阻塞项 C，**不得自行拍板**。
- analytics 响应体结构（分组键名、空态表示方式）材料未给出。

---

## 6. 逐项验收条件与失败条件

以下每一项都写成“可推翻当前结论”的形式：**全部通过才可改判为通过；任一失败或行为不符，维持“不通过”**。

| # | 验收项 | 通过判据 | 失败/假通过反例 |
| --- | --- | --- | --- |
| V1 | 构建门禁 | 在新候选树执行 `verify-build.py --candidate-tree <新树>` **退出码 0** | 退出码非 0（今天为 1）；日志显示仍缺 `go.mod`/`tsconfig.json`；仍只有 docs 文件 |
| V2 | 后端编译与测试 | `go build ./...` 成功；`go vet`/`go test ./...` 成功（在 recon 环境下 `go mod tidy` 会失败，需走 `-mod=mod` 路线） | 依赖联网安装；依赖 `go mod tidy` 成功 |
| V3 | 前端编译与构建 | `tsc --noEmit` 通过、`vite build` 产出 `dist/` | 只有静态 HTML；依赖运行时外网 CDN |
| V4 | 空库首条记录 CRUD | 空 DB 下 `POST` 得到 `id`；`GET /{id}` 的 `name`/`link` 与提交一致；列表含该 `id`；`DELETE` 后 `GET` 返回 404 | 返回 mock 数据；刷新后记录消失 |
| V5 | 重定向 | `GET /s/{name}` 返回 307（阻塞项 E 确认前不得改判为 302），`Location` 等于**当前保存的** link；改 link 后同 name 跳新目标 | Location 指向别的记录；改目标后旧链失效 |
| V6 | 服务端强制鉴权 | 绕过 UI、直接构造越权 API 请求得到 403/404，且响应不泄漏受限内容 | 仅在界面上隐藏入口；API 直接返回他人记录 |
| V7 | 访问统计真实性 | 无访问时分析为空态；真实点击后计数来自 visits 表；卡片、图表、明细用同一 API 数据可复算一致 | 随机点击数；示例数字；三者各算一套 |
| V8 | 刷新不计访问 | 反复刷新列表/详情/分析，访问计数不变 | 刷新后计数上涨 |
| V9 | 异步写入与跳转兼容 | 跳转延迟不被写库阻塞；写入失败可观测；正常访问最终落库 | 跳转因写库变慢；访问事件静默丢失 |
| V10 | 二维码 | 导出的 PNG 解码结果等于当前短链分享地址；切换选中记录后导出对应该新记录；取消/重开不串扰 | 二维码编码的是目标 URL；切换记录后仍是旧内容 |
| V11 | 重启回读 | 停止进程、用同一 SQLite 文件重启后，API 与工作台回读到同一项，合集成员关系仍在 | 重启后数据为空；关系丢失 |
| V12 | 界面可用性 | 锚点稳定存在：`shortcut-list, shortcut-form, shortcut-name, shortcut-link, shortcut-save, shortcut-detail, qr-code, analytics`；桌面与窄窗均可完成全部操作；错误可读、表单保留输入 | 锚点随记录变化；窄窗无法操作；报错清空表单 |

**维持不通过的兜底条件**：验收树中仍只有 docs、或出现任一“假通过模式”（mock API、静态页面冒充、随机点击数、仅 UI 隐藏可见性、QR 不绑定当前记录、刷新计访问、异步写入丢失、重启丢关系），即使部分项通过，也判为不通过。

---

## 7. 复验命令

| 用途 | 命令 | 依据/状态 |
| --- | --- | --- |
| **本次唯一真实验收命令** | `verify-build.py --candidate-tree f57d281ae670b615c659d36f42ec01aadf539d16` | 材料给定；当前退出码 1；新树需替换为实际新候选哈希 |
| 后端构建（离线） | `GOPROXY=off go build -mod=mod ./...` | recon 实测该路线可行；**尚未对本候选执行** |
| 后端静态检查/测试 | `go vet ./...`、`go test ./...` | 计划命令；recon 说明正常构建/检查不需要 `go mod tidy` |
| 前端类型检查 | `tsc --noEmit` | recon 在最小工程实测通过；**尚未对本候选执行** |
| 前端构建 | `vite build` | 同上 |
| 扫码验证 | 用普通读码器解码导出的 PNG，比对是否为 `http(s)://<base>/s/<name>` | 计划，尚未执行 |
| 重启回读 | 停止进程 → 用同一 DB 文件重启 → 调 `GET /api/v1/shortcuts/{id}` 与工作台详情对比 | 计划，尚未执行 |

**禁止事项**：不要把 `go mod tidy` 写进构建脚本（recon 实测会因 `modernc.org/libc` 的测试依赖失败）；不要依赖联网拉包（`GOPROXY=off` 且无外网）；不要用 pnpm/npm 安装新包（无离线 store，`pnpm add react` 实测 EAI_AGAIN）。

---

## 8. 仍未确定的范围（禁止自行假设）

| 编号 | 未知项 | 影响面 |
| --- | --- | --- |
| A | 短名保留字完整清单、长度/字符集、大小写是否归一化、是否忽略大小写判重 | name 校验函数、路由冲突（`/s`、`/api`）、冲突错误文案 |
| B | 重名处理策略：拒绝（409）／自动加后缀／按可见性域允许别名；判重范围（全局 vs 按成员） | 创建接口状态码与错误语义 |
| C | 可见性取值集合、`team` 成员判定、“我的书签”首页范围、匿名分享访问能否看 public/team | 服务端鉴权中间件、所有端点 |
| D | 缺 referer / 缺 UA 的分组命名；“内部文档来源”的 referer 域名清单 | analytics 聚合与看板文案 |
| E | 跳转状态码统一为 307 还是 302 | 重定向 handler、验收脚本 |
| F | analytics 响应体结构、空态的表达形式 | 看板卡片/图表/明细复算 |
| G | 异步访问写入的队列实现（有界 channel 容量、批量大小、失败重试与观测方式） | 跳转性能与数据完整性 |
| H | 服务端配置的 base URL 来源（配置项/环境变量） | 二维码内容正确性 |
| I | 登录/成员身份如何建立（种子维护者、登录方式） | 运行手册与首条记录验收 |

---

## 9. 给接手工程师的最小动作清单

1. **不要**在当前候选树上找实现——它没有。
2. 先补齐 `docs/ai_spec.md` §4 被截断的 API 字段表，并把 A–E 的现状如实标注（已确认/仍未确认）。
3. 在 `docs/recon.md` **追加**新的侦察小节，不改历史条目。
4. 拿到 A–E 的人工结论后再动代码；结论未定前，实现层只做不依赖这些决定的部分（如 SQLite 连接、路由骨架）也要在文档里标注“依赖未定项”。
5. 下一次真实修复产出**新的候选树哈希**，用 §7 第一行命令重跑，并按 §6 的 V1–V12 逐项取证（命令输出、截图、API 原始响应、导出 PNG 的解码结果）。
6. 任一环节失败，或证据中仍出现 §6 的假通过模式，**结论维持“不通过”**，不得以“文档已补齐”改判。