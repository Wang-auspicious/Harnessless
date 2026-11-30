# A0 单编码代理基线

每个项目有且仅有一个实际 Pi 进程。四个编码工具通过本机 WSL2 运行。厂商认证由宿主官方 Pi 自行处理，客体环境使用环境变量白名单，不转发凭证。真实项目按 shortmark、graphlens、vaultstream 串行。各项目结果在其目录下的 summary.json 内，A 与 B 分别记录候选 Git 提交和命令退出码。没有通过相应门禁时不计算 ForgeBenchIndex。

## 读取回执

| 文件 | 含义 |
| --- | --- |
| fairness-profile.json | 模型、思考级别、并发与同组预算，以及排序序列化后的 SHA-256 |
| environment/ | 公开镜像和工具链来源与校验和；受限读写、编译、私有标记负对照；宿主 Pi 活跃工具和路由 |
| 项目目录/oracle-receipt.json | 模型真实提出的问题，以及仅针对匹配项释放的原定答复 |
| 项目目录/events.jsonl | 模型回执和工具时间线。usage 保留原字段，费用为 Pi 的 usage.cost；没有计费账单对账 |
| 项目目录/stage-A.json、stage-B.json | FROZEN 表示已形成快照；未进入阶段为 NOT_RUN。每条已运行命令都有实际退出码、用时和日志 SHA-256 |
| 项目目录/*.bundle | 候选 Git 对象与具名引用。可用 git bundle verify 和 git bundle list-heads 复核 |
| 项目目录/checks-*/ | 对冻结时同一工作树独立执行的编译、类型或测试日志。非通过门禁不被等同于零产出 |

总 Token 按 Pi assistant usage.totalTokens 逐消息累加，包括 cacheRead。上限在一次回执落地时判断，最后一次响应可能越过阈值。原始温度数值未从协议读取；同组均使用同一 provider 默认，不能据此声称服务端温度恒定。WSL 内为 Linux amd64，编译检查不等于已通过 Windows 11 运行态检查或全部隐藏门禁。

## 运行器与隔离

runner/ 中的脚本为本次运行器副本。复制到本地评测仓的 .isolated/a0-independent-wsl/ 使用，临时 VHD、包缓存及候选私有树均置于 .isolated 内，避免在产品源码或参考仓运行。stage-public.py 只复制每项目约定的四个公开文件，Oracle 与 Gold 始终留在评价侧。首次创建按 stage-public.py、fetch.py、import-guest.py、prepare-worker.py 的顺序，使用独立的 Ubuntu Base，不使用 Docker Desktop 或其内部发行版。install-evaluator-tools.py 在可信准备阶段安装经 Ubuntu 签名索引与 SHA-256 校验的 git/Python 和回环配置工具；正式复测须在模型启动之前全部准备好。

宿主启动 Pi 的参数由 agent-rpc.py 给出。显式适配器 pi-guest.mjs 只注册 read、write、edit、bash，禁用默认工具、MCP、额外扩展、技能、宿主项目上下文与会话保存。客体工具均进入单独的挂载、网络和 PID 命名空间，再 chroot，以 UID 17001、清空的能力集与 NoNewPrivs=1 执行。没有宿主盘挂载或 Windows 互操作，网络仅回环，供应用烟测。Go 1.27.0、Node 24.13.1、pnpm 10.31.0 均从具体版本准备；前端库位于客体 /node_modules，Go 依赖按项目放入全新的用户缓存。后续 Go 编译限制为两个逻辑 CPU、单包并行。正式复测应对所有组使用同样的资源限制。

choose-target.py 每次归档前一组的工作区、用户目录和依赖，再为下一个项目准备空白工作区及专属公开文件。approved-dependencies.py 可在可信侧预取，使用 FORGEBENCH_PREPARE_ONLY=1 不触碰活动客体；activate-dependencies.py 在换仓后注入对应的独立缓存。freeze-candidate.py 直接从客体导出普通源文件内容，隔离的裸 Git 仓只写 blob、tree、commit，不在宿主执行候选代码。collect-case.py 汇总各阶段。

重复运行需要新的私有目录，以免覆盖既有回执。若本次 WSL 暂停过，用 resume-guest.py 恢复同一实例与命名空间。停止时从 instance.json 核对发行版名和注册路径，仅对该名称使用 wsl --terminate。永久注销会删除 VHD 内数据，须先核验所有候选 bundle、命令日志与回执的备份，再明确选择注销这一临时发行版；不要对 Docker 或用户其他发行版操作。

三仓成本、公开校验、原始回执与局限见[实测结果](RESULTS.md)和[机读汇总](compare-summary.json)。A1/A2 可使用已经脱机验证的[产品检查点与客体工具契约](PRODUCT-GUEST-CONTRACT.md)。
