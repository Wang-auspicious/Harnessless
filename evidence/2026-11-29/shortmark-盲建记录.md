# shortmark 洁净室盲建验收

2026-11-29。候选由 ForgeOps 的真实 `ForgeRuntime` REST 对话和限定文件派工生成。基准模型锁为 `pi@opencode-go/deepseek-v4.1-flash`。评价侧探针与候选仓分离。

## 轮次和证据

| 轮次 | 真实观察 | 评估结果 |
| --- | --- | --- |
| 旧隔离前检 `run-JyuVGi` | 产品回复已生成，Pi 报告 `opencode-go/deepseek-v4.1-flash`，状态 `ok`，41,437 ms。`git rev-parse --show-toplevel` 返回 ForgeOps 根仓，候选目录没有自己的 `.git`。 | 该轮仅用于隔离问题复现。回复和会话不参与新轮实现。 |
| 洁净首轮 `run-HRHw56` | 路径为 `%TEMP%/ForgeBench-20261129-clean/shortmark/run-HRHw56`，会话 `v4s-29f559e3-888`。Git 根为候选 `repo`，基线 `0321315394198deaeb4801d4982ae8d24484bd4d` 只含 `.gitkeep`，原生门禁预登记 `go test ./...`。 | `result-60ce40e3-8dca-41f1-bdb1-142c622015de.json` 记录 `no-attested-reply`。对应模型证据报告指定身份、`failed` 和 4,775 ms。没有生成候选。 |
| 同会话重试 | 从同一 SQLite 取回首轮公开原文，经产品 REST 续跑原会话。`result-2efcbd0a-3ce9-498d-bed8-9d7a5435074b.json` 对应 `post-bdbcf375-d`，仍报告 `no-attested-reply`。 | Pi 事件报告指定身份、`failed` 和 3,805 ms。Git HEAD 与洁净基线相同，工作区干净。连续两次失败后停止在线调用，可待模型连接恢复后在原会话继续。 |
| 同会话诊断重试 | 产品补充非敏感模型诊断后，按授权原样重发。`result-a45d582f-d4fd-4b10-9a43-76646b659122.json` 对应 `post-bef97f51-9`。SQLite 中的公开需求是 2,726 个 UTF-8 字节，与发送文件 SHA-256 `6e0a289df14cf188e08f546d867c8c06aa31387069213b7630e1e8a5693975f3` 一致。 | 模型身份仍正确，耗时 6,972 ms，结束状态 `stop`。Pi 报告的回复形态只有推理和含工具标记的文本，产品判定没有已完成的可核验回复。Git HEAD 保持原样。 |
| 修正指令后继续原会话 | 产品给无工具中文对话使用一致的系统提示，由 Pi 覆盖默认的编码提示。原需求经同一 REST 会话重发。`result-4175e656-b9eb-420f-bef3-eba664c18a17.json` 返回 `passed`，回复 `post-33f9a06f-1`。 | 实际模型 `opencode-go/deepseek-v4.1-flash`，56,800 ms。回应提出八组公开规格澄清。评估侧按提问答复，并在 Pass A1 限定派工中提供已核验的公开依赖。 |
| Pass A1 初次限定派工 | 同一会话 `result-0027ea18-2507-4c02-b62d-09ac0fe54f59.json`，授权 `go.mod`、`go.sum`、`main.go`、`main_test.go`，原生门禁登记为 `go test ./...`。 | 调用使用当时的 120 秒预算，120,085 ms 后超时。日志没有可核验的实际模型完成事件。隔离工作树只含原始 `.gitkeep`，没有候选改动进入 Go 门禁。 |
| Pass A1 延长预算重试 | 同一会话 `result-719da68a-ce21-4068-91d7-cf1c3d11e606.json`，Pi 证据为 `opencode-go/deepseek-v4.1-flash`、`ok`、268,932 ms。线程 `sw-3b95b108` 完成原生 `go test ./...`，提交 `55e6610d946b23d1ce4c430a4b2d696247c5dfcc` 含 4 个授权文件。 | 独立离线 `go build` 成功。公开烟测的 `visibility: PUBLIC` 返回 501。使用候选接受的小写 `public` 作诊断时，空库创建与回读成功，真实 GET 两次返回 307，响应样本为 31 ms 和 47 ms。SQLite 经 `quick_check`，停进程并重启后记录 ID 仍是 1、访问数为 2。 |

前检揭示两项产品流程问题。以前的空目录初始化会把上层仓库当作当前 Git 根，第一次只对话的空仓也无法在续跑时补配原生门禁。正式会话在 ForgeOps 仓外初始化并预登记原生门禁。

## 验收口径

- Pass A 的服务端核验检查空库创建、列表和详情回读、目标修改后原短链返回 307、实际访问入库、合集关联、SQLite 完整性以及在同一数据库路径上重启后的回读。
- Pass A 的浏览器核验从表单创建后通过 HTTP 回读同一 ID，检查错误后保留输入、刷新不增加访问、下载二维码并解码为当前短链、真实访问驱动分析空态和分类更新，以及窄屏操作。
- Pass B 是正式冻结 Pass A 后才会公开的新需求。本轮未传入该变更。
- 公开接口规定 `/api/v1/shortcuts`、`/api/v1/collections`、`/s/{name}` 和真实 SQLite。来源、浏览器和系统统计分别与实际访问次数核对。数据库、目标站和身份均由验收端使用独立测试数据。

## 本地准备与未验证项

两个评价侧探针均已通过 Python 语法检查。HTTP 探针以立即退出的校准进程验证了失败输出。浏览器探针调用本机 Edge 和 Node.js，在只有普通 HTML 的校准服务上因缺少 `shortcut-list` 拒绝通过。探针、校准输出和依赖清单保存在评价侧目录 `.isolated/2026-11-29-产品运行/shortmark-盲建/evaluation/`。

另用隔离进程夹具从真实 REST 入口校准中文原文的传输。夹具核对了 Pi 进程 `-p` 参数尾段的完整 `2,726` 个 UTF-8 字节及 SHA-256，并核对 `--no-tools`、`--no-context-files`。该测试只验证传输，真实诊断轮的模型输出仍按上表计为失败。

Go 1.27 使用本机缓存可离线加载 `modernc.org/sqlite@v1.38.2`。此缓存缺少原始的 `golang.org/x/sys` 版本，在独立依赖夹具中把 `x/sys` 固定为已缓存的 `v0.35.0` 后，`CGO_ENABLED=0` 和 `GOPROXY=off` 环境下的 `go test ./...` 通过，`database/sql` 实际执行了 `SELECT 1`。该夹具仅用于逐条验证允许依赖。

缓存的 Go 二维码库 `github.com/boombuler/barcode@v1.0.1-0.20190219062509-6c824513bacc` 在独立校准中实际编码了 256×256 PNG，OpenCV 解出同一个本机短链。前端依赖的 npm 缓存离线安装成功。pnpm 的缓存内容存在，但首次离线解析缺少 React 镜像元数据。以上结果仅涉及环境和探针校准。

已观察到 A1 候选的本机书签、307、SQLite 和进程重启通路。公开 `PUBLIC` 字段未通过，因此 Pass A 尚未通过。已从 A1 提交在同一会话请求 Pass A2，范围为修复公开接口、真实分析、真实二维码和书签管理。React 工作台、浏览器导出和分析页均待真实候选验收。
