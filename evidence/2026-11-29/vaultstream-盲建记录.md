# Vaultstream 盲建记录

本轮从冻结的公开需求开始。候选代码只接受软件工厂产品对话和限定文件派工生成。评价侧单独运行本机 Go 工具链、公开接口检查和固定版本的独立客户端。参考源码、私有样例与断言保留在评价侧。

## 第一次产品调用

| 项目 | 实测结果 |
| --- | --- |
| 运行 | `run-WYCzyQ`，2026-11-29 16:00:26–16:00:32 UTC |
| 正常入口 | `POST /api/v4/sessions/:id/collab/posts`，普通需求消息 |
| 产品结果 | `no-attested-reply`，本轮未产生可评分的候选回复 |
| 模型元数据 | 一次锁定的 Pi 调用，请求与观察到的模型均为 `opencode-go/deepseek-v4.1-flash`，结果为 `failed` |
| 隔离校验 | 运行目录缺少自己的 `.git`，`git rev-parse --show-toplevel` 解析到产品仓。该轮保留作诊断，没有切换 SHA 或进入实现派工。 |

## 洁净仓续跑

新建 `run-IdofQP` 位于工厂仓外，`.git` 与 `forgeops.sqlite` 都独立。隔离空仓基线为 `6c49431b9ecc57a30eb8d5dd448c87eeef2f85ac`，仓库验证命令为 `go test ./...`。首轮需求 SHA-256 为 `a9e1c124af1e9298cb4a1d02dc94e645fb3d9990e5474483917686b7b57b16e5`。

| 尝试 | 产品结果 | 模型事件 |
| --- | --- | --- |
| `edde2723`，新仓发送原始需求 | `no-attested-reply` | 一次 Pi + DS4.1 调用，`failed`，事件用时 3807 ms |
| `51bc2c5a`，同一会话 `--resume` 重发同一需求 | `no-attested-reply` | 一次 Pi + DS4.1 调用，`failed`，事件用时 5622 ms |
| `b1319465`，产品增加脱敏失败分类后在同一会话重发一次 | `no-attested-reply` | 一次 Pi + DS4.1 调用，`failed`，事件用时 7575 ms，分类为“没有已完成的可核验回复” |

三次事件都携带指定模型标识。最新事件的分类仍不足以定位供应商或本机原因。本轮停在需求对话，未收到澄清问题，未发送实现波次。

## 评价准备

- Pass A 夹具分别检查候选自往返和独立客户端两向互通，覆盖二进制及文本封装。Go 接口夹具检查分块进展、读写器所有权和关闭时报错。
- 参考客户端使用 `age` 固定提交 `b74dce4cdbe35b5e5f66c06d9612b72f89028758`，在 Windows x64 的 Go 1.27.0、`CGO_ENABLED=0`、`GOPROXY=off` 环境离线编译成功。`age.exe` 的 SHA-256 为 `742b71abbadc56b729296e633552372ed6ee7b0e803034283ac9bcc4bb955a7d`，`age-keygen.exe` 为 `80a4d33889bccfb34a4f88e64c17602b42fe570b43cdf1b0fb061bde7737dad0`。
- 用固定版本参考 CLI 完成了标准流二进制、Armor 封装的校准。另在临时评价模块对固定参考库运行 Go API 夹具，两项通过。这些是评价前置校准，候选成绩仍待生成。
- 评测只使用临时身份和常见有效输入。现阶段没有可执行的候选提交。Pass A 的候选功能、双向互通与性能均未测，Pass B 五项增量也未进入候选验证。
