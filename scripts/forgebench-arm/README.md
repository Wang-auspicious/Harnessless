# A1 / A2 产品客体适配

入口 `run-arm.mjs` 使用本仓库的总管、线程、持久 Pi 工人和 Twin 引擎。运行时把实际产品源文件的 SHA-256 写入合同记录。`BASE_TREE` 仅标记最初设计适配器时的 Git 树。运行需要 Node 24、Git、Python 和已初始化的隔离测试环境。

**入口参数**

- `--arm A1|A2` 和 `--target vaultstream|shortmark|graphlens` 选择处理组及公开输入。
- `--slot` 绑定全新的独占 guest。命名满足 `[a-z][a-z0-9-]{0,47}`。
- `--guest-home` 指向含 `reserve-product.py`、`release-product.py`、`guest-handoff.py`、`product-guest-tools.mjs` 的受信控制目录。只从它的同级 `a0-preflight/public/<target>` 读取四件公开材料。Stakeholder Oracle、Vault、用户工作仓和鉴权材料均不作为输入。
- `--budget` 指定双方共用的 JSON。必填 `wallSeconds`、`reportedTokens`、`outputTokens` 和 `shellSeconds`；可选 `maxToolCalls`。附带的 `a0-reference-budget.json` 仅供对照，没有默认花费。真实数值由试验负责人统一提供。
- 默认模式只计算公开文件 hash、提交给产品的同一意图 hash、锁定模型、预算与门禁摘要。实际模式另需 `--run --expect-contract <sha256> --out <全新目录>`。服务类 smoke 的 `--service-url` 仅允许 guest loopback。

例如在独立目录进行只读核对：

```powershell
node --experimental-strip-types run-arm.mjs --arm A1 --target vaultstream --slot vaultstream-a1-001 --guest-home '../a0-independent-wsl' --budget a0-reference-budget.json
```

比较时两个处理组必须复用同一个 contract digest。预算从提交真实意图前开始计时，SQLite 和导入准备另记。Pi 温度使用厂商默认值，数值不可观测；两组均指定相同 provider、模型与 low thinking。

**真实路径**

- A1 把规范化的公开原文写为实际产品 human post，固定 single_worker，关闭 Chief heartbeat，进产品持久 Pi RPC。真实 public gate 和 Twin 封板由线程完成。
- A2 仅从受鉴权 `/api/v4/bot/inbox` 与 `/api/v4/sessions/:id/collab/posts` 提交同一份 public intent，后续必须来自 Chief 执行日志。控制脚本不会在 Chief 停止后补派工单。两组都复核 SQLite 中的原文。
- 原生 Pi 凭证留在可信宿主 Pi，启用 `--no-builtin-tools --no-extensions` 加唯一显式 guest extension。实际激活的 read/write/edit/bash 须通过注册表检查。每次工具调用重验 slot 归属，参数只记录 hash。候选代码、编译与门禁只在客体运行。宿主只创建空控制仓、导入 Git 对象和 refs，不检出或执行生成的文件。
- 输入为空 Git 树，初始 commit 使用固定身份和日期。客体与宿主 commit/tree、收到的 pack SHA、父 CAS 和公共 smoke 退出码均入账。门禁前后 tree 必须一致。只有确实观察到工具调用、提交变更、通过门禁、真实来源及匹配的 Twin node 时，结果才是 public-gate-passed。
- 本轮 guest 只允许一个独占槽。A2 允许总管做真实调度；一旦调度需要额外独立工作树或并发 guest，返回 GUEST_SLOTS_UNAVAILABLE，不会标成完整多路 A2，也不会借用宿主执行。当前回退没有 guest restore 接口，会明确拒绝。graphlens 在当前槽中导出构建后的静态资源，以隔离浏览器运行公开输入、图形和导出检查。shortmark 的公开 HTTP 检查使用客体内实际运行的本地服务。如有源码生成但没有公开门禁，结果为 incomplete；公开门禁本身不能证明 Hold-Out、CCTV、Pass B 或全部 G1–G10。
- `contract.json`、`model-usage.jsonl`、`guest-tools.jsonl`、`transfers.jsonl`、`gates.jsonl`、`product-events.json` 和 `result.json` 构成单次证据。失败时会尝试按当前父 CAS 单独导出未验证候选再释放租约。CAS/租约不符时保留异常，绝不覆盖其他 run。

控制脚本在 controller/。交换脚本按提交及树对象核对主客机的同一份候选。A0 当时使用的控制端源码保存在对应的证据目录。
