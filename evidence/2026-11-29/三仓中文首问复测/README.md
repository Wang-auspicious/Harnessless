# 三仓中文首问复测

本轮在《BENCHMARK_SPEC.md》固定的 Slash、age 和 JSONCrack 上复测产品聊天首问。结果衡量普通中文请求从工程会话进入限定派工、验证与候选交付的实际路径。盲建 A/B 冻结分数有各自的候选和独立记录。

每个首次请求从真实固定提交独立克隆，使用独立 SQLite 和工程会话。产品运行器通过实际 REST 频道入口发送 Markdown 原文。`--scope` 只核对结果，服务从原消息解析文件授权。SQLite 中每个新会话只有一条人类原文，可与相应输入逐字核对。线上模型限定 Pi 的 `opencode-go/deepseek-v4.1-flash`，各次调用串行。登记的仓库命令与先前真实三仓回执一致。

## 结果

| 工程 | 产品结果 | 新克隆独立复验 |
| --- | --- | --- |
| Slash | 通过。普通首问生成 `774ed13c857c4f84cffc922d834c22d6c89af896`，仅改 `store/test/store.go`。连接清理通过 `t.Cleanup` 注册。 | 同一条 `go test -count=1 ./...` 退出 0。SQLite 测试组通过。 |
| age，首轮 | 授权、模型和隔离修改成功；产品中的 `go test -short -count=1 ./...` 退出 1。生成的外部测试引用了错误的 `software-factory/armor`，因此保留失败线程。 | 无产品候选 SHA。 |
| age，修订版 | 只更换中文文件范围解析源码，完整提供上游导入路径 `filippo.io/age/armor`。同一登记命令通过，候选为 `69cf17ff87fa8f699f9d08fb9bd8472b57ce62c3`，仅新增外部包测试 `armor/stream_chunks_test.go`。 | 新克隆独立复核，原短测试及 Go 全量测试均退出 0。 |
| JSONCrack，首轮 | 普通首问正确授权两个文件，Pi 返回提案。产品执行原生门禁后，删除验证工作树时发生 `Filename too long`，线程中止。 | 独立克隆导入原提案的暂存差异，原生 pnpm 门禁退出 0，Vitest 80/80，独立颜色样本 11/11。随后由同版验证器复现清理异常。首轮无产品候选 SHA。 |
| JSONCrack，第二轮 | 原文和门禁相同。Git 工作树清理启用长路径，仍在清理时失败，线程记录了失败阶段。 | 对第二轮提案独立核对，Vitest 86/86，清理进程退出 255，原始错误为 `Directory not empty`。第二轮无产品候选 SHA。 |
| JSONCrack，第三轮 | 临时验证目录清理成功。离线安装 810 项依赖，Vitest 加载 Vite 配置时遇到 `ERR_PACKAGE_IMPORT_NOT_DEFINED`，原生命令退出 1，未发布 SHA。 | 原提案在更短的独立检出通过同一命令，Vitest 58/58，独立颜色样本 11/11。最小对照从清单路径 259 增至 260 字符便稳定复现包内导入失败。该轮产品的 Vite 清单路径为 262 字符，独立检出为 240 字符。 |
| JSONCrack，第四轮 | 产品将验证目录放到 C: 的较短临时根，Vite 清单路径缩至 154 字符，清理通过。pnpm 在 C: 选择了另一套缓存，离线缺包，原生命令在启动 Vitest 前退出 1。 | 在 D: 原始检出和 C: 系统临时目录分别执行 `pnpm store path`，确认为两套缓存。 |
| JSONCrack，第五轮 | 产品使用原卷的短验证目录，原文、锁文件和命令保持相同。Vite 清单路径为 228 字符，门禁通过，留下 `2cd420cbc9c484afe058edd28363ea861b71dd10`，仅修改获准的两个文件。 | 新克隆检出固定 SHA，离线锁文件安装与 Vitest 均退出 0，58/58 用例、11/11 个独立颜色样本通过。验证目录已清理。 |

主检出均保留固定 HEAD 和干净状态。Git 补丁与运行的产品、模型、进度、独立检出回执详见各仓结果。age 修订前的解析对照中，完整 Go 包名错误触发 `needs-file-scope`，修订后仍只授权请求指定的一个测试文件。

JSONCrack 最终修订先在独立克隆上复跑首轮提案。80 项用例全部通过，文件观察器未报告授权文件被改写，Git 树保持一致，验证工作树和 Git 登记都已清理。另用 Windows 本地探针核对，新增无关 `node_modules` 目录不算授权文件改写，授权文件改写后还原、祖先目录更名后还原则仍被记录。[离线门禁回执](jsoncrack-最终修订离线门禁.json)

保留原卷并使用短目录名后，第四轮原提案在同盘独立克隆通过相同命令，Vite 清单路径为 230 字符。83 项用例全通过，授权文件和 Git 树未被验证改写，隔离目录和 Git 登记全部清理。[同盘短目录源码清单](JSONCrack-同盘短目录源码清单.json) · [独立离线回执](jsoncrack-同盘短目录离线门禁.json)

另在 C: 重新验证第四轮原提案，仅对一次验证进程设置 `npm_config_store_dir` 指向此前 D: 的离线缓存。pnpm 实际读回原缓存，原命令退出 0，83 项用例全通过，文件观察与目录清理也通过。[跨卷缓存对照](jsoncrack-离线缓存卷对照.json)

## 可复查材料

- [初版产品源码 SHA-256 清单](产品源码清单.json)、[age 修订版单文件清单](age-修订源码清单.json)、[JSONCrack 第二轮源码清单](JSONCrack-修订源码清单.json)和[JSONCrack 最终修订源码清单](JSONCrack-最终源码清单.json)。
- [固定仓库、原命令和中文输入索引](验收配置.json)。
- [Slash 回执](slash-结果.json)、[age 首轮回执](age-结果.json)、[age 修订版回执](age-retry-结果.json)、[JSONCrack 首轮回执](jsoncrack-结果.json)和[JSONCrack 首轮独立诊断](jsoncrack-首轮独立诊断.json)。
- [JSONCrack 第二轮回执](jsoncrack-retry-结果.json)和[独立诊断](jsoncrack-第二轮独立诊断.json)。
- [JSONCrack 第三轮回执](jsoncrack-third-结果.json)和[Node 导入路径对照](jsoncrack-Node导入路径对照.json)。
- [JSONCrack 第四轮回执](jsoncrack-fourth-结果.json)和[pnpm 离线缓存卷对照](jsoncrack-离线缓存卷对照.json)。
- [JSONCrack 第五轮回执](jsoncrack-fifth-结果.json)和[第五轮路径及产物复核](jsoncrack-第五轮路径及产物复核.json)。

本机使用 Git 2.45.1、Go 1.27.0、Node 24.13.1 和 pnpm 10.31.0。Go 使用 `CGO_ENABLED=0`、`GOPROXY=off`、`GOSUMDB=off`、`GOWORK=off`、`GOFLAGS=-p=4` 和 `GOMAXPROCS=4`。pnpm 按原锁文件从本机缓存准备依赖，并沿用 `pnpm_config_manage_package_manager_versions=false` 与 `npm_config_manage_package_manager_versions=false`。

本机隔离脚本 `.isolated/r29cn/run.ps1` 用以下产品命令格式启动。`audit.py` 校验原始 SQLite 帖子与模型证据，从产品仓独立克隆并按候选 SHA 检出，再执行原生命令。

```text
node --experimental-strip-types scripts/benchmark-product.mjs --mode edit --natural-input --repo <独立基线克隆> --scope <预期文件列表> --verify-command <登记命令> --model-timeout-seconds 360 --verify-timeout-seconds 900 --output-dir <独立运行目录> --export-reply --input <中文首问>
```
