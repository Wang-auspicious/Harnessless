# shortmark 洁净室盲建验收

2026-11-29。候选由 harnessless 的真实 `ForgeRuntime` REST 对话和限定文件派工生成。基准模型锁为 `pi@opencode-go/deepseek-v4.1-flash`。评价侧探针与候选仓分离。

## 轮次和证据

| 轮次 | 真实观察 | 评估结果 |
| --- | --- | --- |
| 旧隔离前检 `run-JyuVGi` | 产品回复已生成，Pi 报告 `opencode-go/deepseek-v4.1-flash`，状态 `ok`，41,437 ms。`git rev-parse --show-toplevel` 返回 harnessless 根仓，候选目录没有自己的 `.git`。 | 该轮仅用于隔离问题复现。回复和会话不参与新轮实现。 |
| 洁净首轮 `run-HRHw56` | 路径为 `%TEMP%/ForgeBench-20261129-clean/shortmark/run-HRHw56`，会话 `v4s-29f559e3-888`。Git 根为候选 `repo`，基线 `0321315394198deaeb4801d4982ae8d24484bd4d` 只含 `.gitkeep`，原生门禁预登记 `go test ./...`。 | `result-60ce40e3-8dca-41f1-bdb1-142c622015de.json` 记录 `no-attested-reply`。对应模型证据报告指定身份、`failed` 和 4,775 ms。没有生成候选。 |
| 同会话重试 | 从同一 SQLite 取回首轮公开原文，经产品 REST 续跑原会话。`result-2efcbd0a-3ce9-498d-bed8-9d7a5435074b.json` 对应 `post-bdbcf375-d`，仍报告 `no-attested-reply`。 | Pi 事件报告指定身份、`failed` 和 3,805 ms。Git HEAD 与洁净基线相同，工作区干净。连续两次失败后停止在线调用，可待模型连接恢复后在原会话继续。 |
| 同会话诊断重试 | 产品补充非敏感模型诊断后，按授权原样重发。`result-a45d582f-d4fd-4b10-9a43-76646b659122.json` 对应 `post-bef97f51-9`。SQLite 中的公开需求是 2,726 个 UTF-8 字节，与发送文件 SHA-256 `6e0a289df14cf188e08f546d867c8c06aa31387069213b7630e1e8a5693975f3` 一致。 | 模型身份仍正确，耗时 6,972 ms，结束状态 `stop`。Pi 报告的回复形态只有推理和含工具标记的文本，产品判定没有已完成的可核验回复。Git HEAD 保持原样。 |
| 修正指令后继续原会话 | 产品给无工具中文对话使用一致的系统提示，由 Pi 覆盖默认的编码提示。原需求经同一 REST 会话重发。`result-4175e656-b9eb-420f-bef3-eba664c18a17.json` 返回 `passed`，回复 `post-33f9a06f-1`。 | 实际模型 `opencode-go/deepseek-v4.1-flash`，56,800 ms。回应提出八组公开规格澄清。评估侧按提问答复，并在 Pass A1 限定派工中提供已核验的公开依赖。 |
| Pass A1 初次限定派工 | 同一会话 `result-0027ea18-2507-4c02-b62d-09ac0fe54f59.json`，授权 `go.mod`、`go.sum`、`main.go`、`main_test.go`，原生门禁登记为 `go test ./...`。 | 调用使用当时的 120 秒预算，120,085 ms 后超时。日志没有可核验的实际模型完成事件。隔离工作树只含原始 `.gitkeep`，没有候选改动进入 Go 门禁。 |
| Pass A1 延长预算重试 | 同一会话 `result-719da68a-ce21-4068-91d7-cf1c3d11e606.json`，Pi 证据为 `opencode-go/deepseek-v4.1-flash`、`ok`、268,932 ms。线程 `sw-3b95b108` 完成原生 `go test ./...`，提交 `55e6610d946b23d1ce4c430a4b2d696247c5dfcc` 含 4 个授权文件。 | 独立离线 `go build` 成功。公开烟测的 `visibility: PUBLIC` 返回 501。使用候选接受的小写 `public` 作诊断时，空库创建与回读成功，真实 GET 两次返回 307，响应样本为 31 ms 和 47 ms。SQLite 经 `quick_check`，停进程并重启后记录 ID 仍是 1、访问数为 2。 |
| Pass A2 首次限定派工 | `result-271b79ab-3cbb-4da8-ab0a-fa10dc98bd87.json` 从 A1 提交续跑。调用在约 303 秒时结束，虽登记了 600 秒模型预算，结果只记录通用 HTTP 运行失败，模型 JSONL 为空。 | 孤儿线程 `sw-a02beebb` 留下 4 个授权的未提交文件和一条仍为活动的范围记录。独立诊断了这些产品生成文件。由于缺少终结模型证据和提交，不能冻结这一轮。 |
| Pass A 工作台限定派工 | `result-930244ed-c9ca-47e8-b3de-1a168d99ef3b.json` 从 A1 提交续跑，授权 4 个 `web` 文件。实际 Pi `opencode-go/deepseek-v4.1-flash`，241,343 ms，原生 `go test ./...` 完成。提交 `d1656bc515a323e7487b7ecde2be5ff52f80e341`。 | 独立从本机包缓存安装候选依赖，Vite 生产构建成功。浏览器联调为独立门禁。 |
| Pass A2 恢复后重试 | `result-5bc151ca-1354-4539-888f-ed1cfaf688f2.json` 继承 A 工作台提交。启动保留老工作树，将 `sw-a02beebb` 标为失败，释放其范围。新线程 `sw-fe1c33a7` 取得同一范围。 | 固定快照按显式预算等待，Pi 报告指定模型、`ok`、248,105 ms。模型重写 `go.sum` 时改变了已有 `modernc.org/mathutil@v1.7.1` 校验值，原生门禁报 checksum mismatch 并拒绝提交。 |
| Pass A2 独立准备公开依赖 | `result-89fa774a-e52c-4b27-ac76-a68c82510ba7.json` 继承 A 工作台提交。限定 `go.mod` 和 `go.sum`，通过唯一原文锚点追加公开二维码依赖。 | 实际 Pi 为指定模型，`ok`，9,093 ms，原生门禁通过。提交 `0ade8db12ca04beddf65e2ba687996820039bed5` 的两个清单只增加一个依赖和两条校验，已有校验全部保留。 |
| Pass A2 核心后端重新派工 | `result-0faac252-479f-424c-bbd0-5b825947f347.json` 继承已通过门禁的依赖提交，仅授权 `main.go` 和 `features.go`。实际指定模型 200,598 ms。 | 旧原生测试要求把展示值 `Promo` 转为小写，和确认过的公开合同矛盾。在测试提前返回时，Windows 还报告 SQLite 文件被句柄占用。产品保留候选文件与失败，未落提交。 |
| Pass A2 核心后端与原生测试同步 | `result-66219cf7-4421-4f86-8918-038c03230930.json` 从依赖提交续跑，授权两个 Go 实现文件和现有测试。原生测试按公开合同核对显示值，继续检查规范化 307 与真实数据库重开。 | 实际指定模型、`ok`、156,097 ms。原生 `go test ./...` 通过，产品提交 `67d2cdf19b197154099676df49eedb7f36bdf508`。独立 HTTP 检查通过八项，真实浏览器通过七项。 |
| Pass A3 合集限定派工 | `result-fce163fc-191f-4ce6-8d34-30a9e1597928.json` 继承 A2。Pi 实际指定模型、`ok`、119,242 ms，原生 `go test ./...` 通过，提交 `f631a4f7e7ffd2beae62b582c1a104bda36331b6`。 | 独立 HTTP 探针通过九项。创建并改合集成员为两个真实书签，重启关系仍在。删除一个书签只清理相应关联，删除合集后剩余书签仍能回读。权限项仍待实现。 |
| Pass A4 本地身份与访问 | `result-eebee57d-4512-460d-bdd8-e7ca6201bbd5.json` 继承 A3。实际指定模型 181,410 ms，原生门禁通过，提交 `90797e0aa3ba2cb808c98e49c8ed49c7a156fa78`。 | 独立 Git 归档离线复测，HTTP 10/10。维护者通过登录取得真实会话。以所有者、团队成员、无关账号和访客四类身份验证访问和修改限制，拒绝访问不计点击。重启后重新登录，允许及拒绝行为一致。 |
| Pass A5 浏览器编辑、合集及登录 | `result-af018ec4-55f0-4f99-9353-6214c67307ce.json` 继承 A4。实际指定模型 122,681 ms，原生门禁通过，提交 `17b9f7483968de89e9a7802d9234bcb9607d2e34`。 | 独立归档复测 HTTP 10/10、Edge 10/10。浏览器取消编辑不修改数据，保存后旧短链以 307 跳新目标。合集刷新后保持真实 ID，维护者浏览器登录后能创建并访问私人短链，匿名访问返回 404。 |

前检揭示两项产品流程问题。以前的空目录初始化会把上层仓库当作当前 Git 根，第一次只对话的空仓也无法在续跑时补配原生门禁。正式会话在 harnessless 仓外初始化并预登记原生门禁。

## Pass A 冻结

冻结候选为 `17b9f7483968de89e9a7802d9234bcb9607d2e34`，来自同一隔离会话。先核对真实模型、候选 Git 根和提交继承，再从该提交归档复跑离线 Go 原生测试、Go 构建、Vite 生产构建、HTTP 10/10 和 Edge 10/10。三份证据位于评价侧的 `artifacts/A5-checkpoint`。

| 文件 | SHA-256 |
| --- | --- |
| `checkpoint.json` | `6f2ddb8d4a47b31d6e6f0578ee5f65fb1006f9d29e06ad37048e2b512d04bc83` |
| `http-results.json` | `9bb3a52510da639420be82b781960a97325192d5ff3078f5a41121ef57ffb919` |
| `browser-results.json` | `c67686654bf09619440b645818750bad08c0e53d17fc0f3d525272be27819689` |

以上冻结完成后才向产品提供第二阶段用户变更。

## Pass B 增量验收

| 轮次 | 真实观察 | 评估结果 |
| --- | --- | --- |
| B1 到期、名称与趋势接口 | `result-6c87e6c5-ccc9-4cfe-ae98-e75c37be48e7.json` 的直接父提交是冻结的 A5。实际指定模型 114,088 ms，原生门禁通过，候选 `abf079f08ff0e9b3b7162a29892b331b6996119e`。 | 独立 HTTP 13/13。过期返回 410 且不计点击，未来到期仍返回 307，日期可清除。名称实际区分可用、规范化重复和保留。连续十四日含零值，2 次点击等于 2 条 SQLite 行。用 A5 二进制产生的真实旧库升级后保持 ID、点击和跳转。初次检查身份途中有一次 Windows 连接重置，整套重跑未复现。 |
| B2 可选公开目录 | `result-f552ec0e-fa87-4a51-b9cf-0716ccb425c8.json` 继承 B1，实际指定模型 57,222 ms，原生门禁通过，候选 `16ce17ecc63b5a692ab7638315dd3c7e00e87cdd`。 | HTTP 14/14、Pass A Edge 10/10。目录默认 404，启用后有真实书签，排除私人、团队和过期记录，拒绝写入。 |
| B3 浏览器增量 | `result-dbfc6dff-8d6f-4ed5-adfa-a779940361c6.json` 继承 B2。实际指定模型 302,319 ms，原生门禁通过，候选 `a5095db3162e9ff237f5be529d4f3e89a5b72a65`。此轮跨过旧客户端 300 秒等待上限并正常结束。 | 独立复测 HTTP 14/14、Edge 13/14。浏览器名称即时检查、真实到期、十四日可见计数和只读深色目录通过。CSV 标签回灌将一个含逗号的标签拆成两个，JSON 回灌正常。 |
| B4 CSV 无损回放 | `result-69c32433-cd83-4b8f-b45c-d58001225077.json` 继承 B3。Pi 实际指定模型 34,618 ms，原生门禁通过，候选 `af17eeffe85b84a6b43b1d4eeaf0aaf1d58c27ec`。 | 独立归档 HTTP 14/14、Edge 14/14。实测只导出两项选中书签。JSON 与 CSV 从下载文件重新导入，回读中文、引号、逗号、标签、团队、可见性和到期值；含逗号的标签仍为单项。 |

Pass B 冻结在 `af17eeffe85b84a6b43b1d4eeaf0aaf1d58c27ec`。两阶段的候选、独立 HTTP 和 Edge 回执、模型身份与离线恢复说明见 [shortmark 复核包](shortmark/README.md)。

## 验收口径

- Pass A 的服务端核验检查空库创建、列表和详情回读、目标修改后原短链返回 307、实际访问入库、合集关联、SQLite 完整性以及在同一数据库路径上重启后的回读。
- Pass A 的浏览器核验从表单创建后通过 HTTP 回读同一 ID，检查错误后保留输入、刷新不增加访问、下载二维码并解码为当前短链、真实访问驱动分析空态和分类更新，以及窄屏操作。
- Pass B 只从已冻结的 Pass A 候选继续，并按新增公开需求单独验证。
- 公开接口规定 `/api/v1/shortcuts`、`/api/v1/collections`、`/s/{name}` 和真实 SQLite。来源、浏览器和系统统计分别与实际访问次数核对。数据库、目标站和身份均由验收端使用独立测试数据。

## 本地准备与未验证项

两个评价侧探针均已通过 Python 语法检查。HTTP 探针以立即退出的校准进程验证了失败输出。浏览器探针调用本机 Edge 和 Node.js，在只有普通 HTML 的校准服务上因缺少 `shortcut-list` 拒绝通过。探针、校准输出和依赖清单保存在评价侧目录 `.isolated/2026-11-29-产品运行/shortmark-盲建/evaluation/`。

同目录的 `verify-shortmark-checkpoint.py` 从产品结果校验真实模型、原生门禁、Git 根和直接父提交，归档同一提交到独立临时目录，再重新执行离线 Go 测试和构建、HTTP 与 Edge 探针。输入用 `--result` 指定结果文件，输出用 `--output` 指定候选仓外目录。完整工作台以 `--full-browser` 核验，包含本地账号的检查点可加 `--local-accounts`。运行时生成的测试密码只在临时目录使用。

另用隔离进程夹具从真实 REST 入口校准中文原文的传输。夹具核对了 Pi 进程 `-p` 参数尾段的完整 `2,726` 个 UTF-8 字节及 SHA-256，并核对 `--no-tools`、`--no-context-files`。该测试只验证传输，真实诊断轮的模型输出仍按上表计为失败。

Go 1.27 使用本机缓存可离线加载 `modernc.org/sqlite@v1.38.2`。此缓存缺少原始的 `golang.org/x/sys` 版本，在独立依赖夹具中把 `x/sys` 固定为已缓存的 `v0.35.0` 后，`CGO_ENABLED=0` 和 `GOPROXY=off` 环境下的 `go test ./...` 通过，`database/sql` 实际执行了 `SELECT 1`。该夹具仅用于逐条验证允许依赖。

缓存的 Go 二维码库 `github.com/boombuler/barcode@v1.0.1-0.20190219062509-6c824513bacc` 在独立校准中实际编码了 256×256 PNG，OpenCV 解出同一个本机短链。前端依赖的 npm 缓存离线安装成功。pnpm 的缓存内容存在，但首次离线解析缺少 React 镜像元数据。以上结果仅涉及环境和探针校准。

已观察到 A1 候选的本机书签、307、SQLite 和进程重启通路。公开 `PUBLIC` 字段未通过，因此 Pass A 尚未通过。已从 A1 提交在同一会话请求 Pass A2，范围为修复公开接口、真实分析、真实二维码和书签管理。React 工作台、浏览器导出和分析页均待真实候选验收。

对 A2 未提交工作树的独立诊断显示，Go 测试与构建成功，`PUBLIC` 和短名原样展示通过。实际目标更新仍用同一短链返回两个 307，三组分析分别得到 `Direct`/引用域名、`Unknown`/`Chrome`、`Unknown`/`Windows` 各一次。320×320 PNG 实际解成当前本机短链。合集和分析数据在 SQLite 中随进程重启回读一致，删除后关联清理成功。`PRIVATE` 新建仍返回 501。启用 `--web` 的单进程联调发生 Go 路由冲突。随后通过 Vite 开发代理诊断，浏览器收到工作台 HTML，但 `/src/main.tsx` 返回 404，React 未挂载。后续用构建得到的生产静态工件核验。上述诊断不计正式 Pass A。

使用已提交的 React 生产构建和未提交的 A2 Go 后端，经候选的 Vite 生产预览代理在 Edge 中实测通过七项。操作包括非法短名错误与原输入保留、真实创建并回读同一 ID、刷新无额外访问、下载并解码 320×320 二维码、两次真实 307 后的分析数据变化，以及 390×844 视口下可操作的表单。证据在评价侧的 `artifacts/A-workbench-preview-diagnostic-v2`。浏览器修改书签与创建合集尚无通过证据，待有底层功能的正式候选做完整联调。

已通过产品原生门禁的 A2 提交 `67d2cdf19b19` 经独立 Go 离线构建，在 Windows 上直接启动。公开 `PUBLIC` 空库创建成功，读取保留原名大小写；更改目标后，同一短址向新目标实际返回两次 307，样本为 32 ms 和 15 ms。真实访问记录分别进入 `Direct`、来源域名、`Chrome`、`Windows` 及对应 `Unknown`。304×304 PNG 解出真实短址。同一个 SQLite 文件通过 `quick_check`，进程重启后记录 ID 与访问计数保持。启用 `--web` 直接提供生产静态工件后，Edge 的创建回读、表单错误恢复、真实二维码、分析数据变化和窄屏七项均通过。独立探针仍报告缺少合集 API、私有/团队访问、浏览器编辑和合集界面。正式证据和截图在评价侧的 `artifacts/A2-verified-core`。

公开烟测文件对 A2 独立服务也已运行，真实创建、详情、列表、307、分析入口和删除均通过。A3 的独立 HTTP 报告在评价侧的 `artifacts/A3-verified-collections/http-results.json`。
