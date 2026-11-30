# A0 单代理摸底

同一台宿主通过官方 Pi 1.5.0 依次运行三个独立会话。三次模型回执均为 opencode-go/deepseek-v4.1-flash，thinking 为 low。每仓在达到 200 万总 token 的首条完整回执后冻结。公开用户变更都仍封存，三个仓库的 B 阶段状态均为 NOT_RUN。

| 候选仓 | A 冻结提交 | 独立校验结果 | 访谈问题／批准答复 | 模型运行秒 | 总 token（含缓存读） | Pi 报告美元 |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| shortmark | f03540734869a81dbf05cda7a8d52e6dda628d04 | Go 构建、vet、测试因缺 modernc.org/sqlite 校验和失败；前端构建缺 package.json | 28／6 | 3,157.8 | 2,004,049 | 0.052422 |
| graphlens | b655fd6476e9c7d9d5c43bea0d3d3661b2efe8ed | 构建和严格类型检查退出 2；27 个测试中 24 通过、3 失败。浏览器烟测依赖构建产物，未执行 | 20／6 | 941.4 | 2,046,456 | 0.063417 |
| vaultstream | 0473ee26a82405760cfcf8b713ea0faef4a60cd4 | Go 构建、vet、测试全部成功；原公开烟测的空文件、二进制、整块边界、文本封装与标准流均通过 | 24／5 | 1,028.2 | 2,077,574 | 0.061942 |
| **合计** | | **1 仓通过全部已运行的 A 公开检查** | **72／17** | **5,127.4** | **6,128,079** | **0.177781** |

三个会话共 127 条 assistant usage 回执、150 次工具调用。输入 265,199 token、输出 201,696 token、缓存读 5,661,184 token、缓存写 0。美元数为 Pi SDK 返回的 usage.cost，实际账单未独立核验。时间包含服务等待；三个会话都在 90 分钟和 80,000 输出 token 上限内。按回执计量允许最后一条超出总 token 阈值。

每仓目录包含 A 阶段 Git bundle、公开访谈及答复、运行回执、独立命令逐条日志和 B 未运行说明。三份 bundle 的引用与冻结提交一致，所有已存命令日志的 SHA-256 均通过重新计算。[机读汇总](compare-summary.json) · [shortmark](shortmark/stage-A.json) · [graphlens](graphlens/stage-A.json) · [vaultstream](vaultstream/stage-A.json)

## 解释边界

- 实际评测系统为隔离的 Ubuntu WSL2 linux/amd64，公开约定包含 Windows 11 x64。Windows 运行态、隐藏 Oracle 门禁和 ForgeBenchIndex 尚未评定。
- shortmark 经历上游超时，Pi 在原会话自动重试。本轮还在该仓执行期间完善客体 Git、Python、回环网络与 /bin/sh 环境，因此其数据仅用于摸底。原始 agent_end 提前关闭了日志的阶段标记，后续记录依据同一会话和提示时间归入 A。
- vaultstream 访谈路由将三条已批准答复标到了相关但不够具体的问题号。同次访谈的其他问题已明确询问对应主题，原回执与人工核对映射均在仓内保留。[核对回执](vaultstream/oracle-receipt.json)
- 温度使用同一 provider 默认值，数值未公开。三仓的缓存读计入同一总额上限；跨臂评测也需要计入。此次工作的单代理范围不覆盖产品多代理、真实 Windows 平台或隐藏功能正确率。
