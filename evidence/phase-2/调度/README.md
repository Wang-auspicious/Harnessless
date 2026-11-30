# Phase 2 调度与预算

17 项专项测试均通过，退出码 0，未跳过测试。原始日志为 `stage-tests.tap`。本目录的工具实测使用临时仓库和独立数据库，未改用户工程，也未运行 Vault 对照。

| 证据 | 实测 |
| --- | --- |
| `matrix-cases.json`、`matrix-result.json` | 六类拓扑与边界共 32 例。复算结果及原因一致。 |
| `persistent-result.json` | 同一 Pi RPC PID 与同一原生会话完成两轮，次轮正确复述仅在首轮提供的标识。已测水位低于 35%。 |
| `budget-result.json`、`admission-receipts.json` | 8 个真实本机哨兵进程，峰值为全局 6、每线程 3。产品以 1 个测试名额验证 urgent 等待线程先于 low 创建工作树和 PTY。默认线程上限配置为 4。 |
| `wave-receipts.json` | Go/TS 错误契约分别退出 1、2。通过的冻结绑定 Git 提交、树及契约 blob。两条分支的独立候选在临时集成树验证；坏公开契约用例退出 9，源 HEAD 不变。 |
| `thread-and-memory.json` | 实际 DS4.1 的 2 读与 1 写分别路由为 readonly_fanout 和 single_persistent。三位 Worker 实计 618、674、347 tokens。候选仓测试退出 0，负例退出 1。回退后两个来源收据中仅下游一个失效，用户的无标记日记仍可检索。 |
| `baseline-observations.json` | 记录整改前实际范围判定、Go/React+TS 编译、故意制造的真实 Git 冲突及 Phase 1 当时的证据。可用通配符反例重放新 router、swarm 与 planner。 |

产品记录每次路由的结构化输入、原因与效果，SQLite `v4_command_audit.execution_id` 与 Twin 节点 `routing.decisionId` 对应。用户已绑定的仓库授权与检查点才可进入记忆失效操作，原始证据、原文和此前有效的基线保留。

本机实际模型锁定 Pi DS4.1。独立厂商缺位时，审校及会诊保持等待；报告未将同模型的不同角色计为异厂商批准。75% 上下文与压缩失败的熔断由确定性边界测试覆盖，此次实时会话没有触发高水位。首轮 G3 负例在主机繁忙时超时退出 124；独立复跑与正式专项均取得预期的业务失败 9。测试对照覆盖本阶段热路径，后续三套真实靶仓的全量结果另行计量。
