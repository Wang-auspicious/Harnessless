# 三仓冻结候选与失败派工续修独立验收

本轮复跑 Shortmark、Vaultstream 的冻结候选，以及 Harnessless 的正式续修与工作区 Bot 入口。所有候选均在临时目录中还原。Git 操作只针对试验仓，产品没有调用线上模型。Graphlens 采用同日已完成的独立复核。

| 候选 | A | B | 证据范围 |
|---|---:|---:|---|
| Shortmark | HTTP 10/10、Edge 10/10 | HTTP 14/14、Edge 14/14 | 从 bundle 导入空仓并核对 SHA 与继承关系。两版 Go 测试和构建、离线 npm 安装、Vite 构建，以及还原后真实 HTTP、Edge 的逐项结果均通过。B 的迁移检查使用本次重建的 A 二进制。 |
| Vaultstream | Go 分层 7/7、CLI 23/23 | Go 分层 7/7、CLI 28/28 | 两版都从 bundle 恢复，离线测试、编译、正常文件加解密逐字节往返通过。独立分层与 CLI 组调用固定参考仓本地构建的程序，逐项与公开回执核对。 |
| Graphlens | Chromium 22/22 | Chromium 27/27，三轮 | [此前独立复核](../graphlens/独立复核/README.md)含原探针两次失败、完成下载的 GUID 与焦点证据。本轮未重复浏览器检验。 |

对应机器结果见 [Shortmark 空仓恢复](shortmark-恢复.json)、[Vaultstream 空仓恢复](vaultstream-恢复.json)和[公开分组复跑](公开分组-实际复跑.json)。

## Vaultstream 兼容性勘误

固定 CCTV 版本为 b88c4b206254ac543df240097e0f1fcc6a664821。本次从 Git 对象库逐个读取 147 个 blob，校验每个对象的字节身份，并将目录成员与两份公开逐项回执一一对应。A、B 实际计分的是同一组 104 项。

| 对象 | 通过 | 未通过 | 不适配 | 未运行 |
|---|---:|---:|---:|---:|
| A | 64/104 | 40 | 19 | 24 |
| B | 68/104 | 36 | 19 | 24 |
| 固定参考 age，原校准回执 | 104/104 | 0 | — | — |

B 较 A 多通过 4 项。两版均通过 21 项预期成功的已测输入。B 仍有 36 项协议符合性差异，不能据此宣称与参考实现等价。开发者可按 Armor 格式约束、头部语法和错误分类修正，继续与同一固定输入集合比较。此处的兼容成绩来自逐项收据独立复算；本轮重新执行的是上表 Go 和 CLI 正常产品验证，没有重演完整 CCTV 矩阵。不得把两组分数合并。

在项目根目录，以 Python 3 运行下列命令可重新核对公开分数和原始 blob。输出不含向量内容。[本轮机器结果](固定向量-收据复算.json)

```powershell
python "evidence/2026-11-29/独立验收-三仓与续修/audit-public-receipts.py" "evidence/2026-11-29/vaultstream" ".isolated/benchmark-vault/gold/cctv"
```

## 4025ae3 的正式续修和工作区入口

在固定源码快照运行 node --experimental-strip-types --test verify/coordinator-bot.verify.ts，通过。该组从普通产品 HTTP 入口调用，模型由本地 fixture 代替。它覆盖缺失或错用续修范围、其他会话与不匹配基线；模拟失败工作树被改写且用户主仓已有修改，续修仍从服务端持久化的原始提案开始。原轮保持失败，新轮有单独线程和来源关联，原工作树及用户暂存区保留。

独立只读核对真实 Slash 两次运行的 SQLite 收据。项目、会话、基础提交与验证命令一致；已保存文件的字节哈希可重算，README 的旧提案内容在新收据中原样保留。新提交 2454a2c48fba4c1a942f1029a86a1d2a0b437b36 直接继承登记基线 e5a4508b797a5fbdd7c633146152b14a5aba9061。Git 树只改 README.md 和 store/test/store.go。把提交归档至另一干净目录后，以 CGO_ENABLED=0、GOPROXY=off 重新运行 go test -count=1 ./...，退出码 0。

重新构建固定 4025ae3 的 Electron，通过侧栏进入工程 Bot。三次检查均通过，打开的是无项目路径的工作区收件箱，界面没有具体项目的分支和文档操作。既有真实桌面运行的各项结果和五次已完成 Pi 调用回执另行核对，均锁定 opencode-go/deepseek-v4.1-flash。点击入口自身无需模型调用。[续修和入口机器结果](续修与入口-实测.json)
