# shortmark 普通业务差分

按 `docs/BENCHMARK_SPEC.md` 的 (M_1) 差分项运行。Gold 是 slash 的 `e5a4508b797a5fbdd7c633146152b14a5aba9061`。候选从 bundle 恢复 `pass-a`，SHA 为 `17b9f7483968de89e9a7802d9234bcb9607d2e34`。[shortmark bundle](../shortmark-pass-a-b.bundle)

## 实测结果

100 个校准样本覆盖四层，80 个一致。正式四并发运行比较了全部 10,000 个样本，7,968 个一致，2,032 个不同。Gold 用时 135.219 秒，73.95 样本/秒。候选用时 218.125 秒，45.85 样本/秒。该吞吐描述的是本次真实业务工作负载。[校准回执](校准.json) · [全量回执及差异样本](pass-a-10000.json)

| 分层 | 一致 | 不同 | 分母 |
| --- | ---: | ---: | ---: |
| 创建和读回 | 3,000 | 0 | 3,000 |
| 修改和即时读回 | 2,968 | 32 | 3,000 |
| 原始 HTTP 跳转 | 0 | 2,000 | 2,000 |
| 真实访问统计 | 2,000 | 0 | 2,000 |
| 合计 | **7,968** | **2,032** | **10,000** |

修改层保留的样本表明，Gold 成功返回 PUT 后，紧接的详情 GET 可观察到原目标和文本，候选读回新值。该现象记录在四并发的即时读回口径下。[修改及跳转实例](pass-a-10000.json)

HTTP 跳转层的 Gold 返回 200 HTML，由真实前端继续导航。候选按公开合同直接返回 307 和 Location。独立 Edge 复查了 6 组本机回环目的地，双方 6/6 到达完全相同的 URL，目标服务各收到一次请求，短链详情各增加一次访问。浏览器复查使用 Gold 的真实生产静态资源。[浏览器目的地与计数](浏览器最终目的.json)

## 观察口径

固定种子为 `20261129`。每个样本使用独立短名、合法绝对 HTTP 或 HTTPS 目标、有限标签和描述。用小写或混合大小写短名、四类业务路径、查询参数和片段，在两个全新 SQLite 库中分别运行同一批输入。每个业务样本从创建开始，最后清理对应记录。吞吐按各实例完成的样本数除以从提交工作池到全部操作完成的时间，包含创建和清理，单位为样本/秒。

| 分层 | 样本 | 取自两个真实 HTTP 服务的观察 |
| --- | ---: | --- |
| 创建和读回 | 3,000 | 创建响应、详情读回及初次访问计数 |
| 修改和读回 | 3,000 | 修改目标 URL、标题、描述和标签后的详情 |
| HTTP 跳转 | 2,000 | 公开短链原始 HTTP 状态码和 Location |
| 真实访问统计 | 2,000 | 同一短链发出 1–3 次匿名 GET，读回访问数及来源、浏览器、设备或系统三个分组的总量 |

记录 ID、服务时间戳、登录信息与源站运行端口只用于各自一侧。可见性枚举统一为大写，缺省计数和标签按 protobuf JSON 的零值和空列表观察。名称、目标、标题、描述和标签序列按原值比较。统计只比较维度总数，Gold 设备和候选操作系统的分类标签各自保留原语义。

Gold 使用公开注册接口建立临时管理员，会话 Cookie 可以经 gRPC 网关的 `Grpc-Metadata-Set-Cookie` 返回。更新实测需加入 `updateMask=link,title,description,tags`。候选用冻结版公开本地账户登录接口和标准 PUT。两边数据均来自实际响应。驱动只连接 `127.0.0.1`，使用 `.invalid` 目标夹具，并直接读第一跳响应。

## 复跑

在同一台 Windows 机器上构建两个固定提交的 Go 二进制。Gold 使用 `go build -o slash.exe ./bin/slash`，候选使用 `go build -o shortmark.exe .`。本轮使用本机缓存离线构建，Gold 固定源树中嵌入同版本已有的前端生产资源。候选具体恢复步骤见 [复核说明](../README.md)。

```powershell
python -W error .\compare.py --gold-bin X:\test\slash.exe --candidate-bin X:\test\shortmark.exe --seed 20261129 --samples 100 --workers 2 --output 校准.json
python -W error .\compare.py --gold-bin X:\test\slash.exe --candidate-bin X:\test\shortmark.exe --seed 20261129 --samples 10000 --workers 4 --output pass-a-10000.json
python -B -W error .\browser_compare.py --gold-bin X:\test\slash.exe --candidate-bin X:\test\shortmark.exe --samples 6 --output 浏览器最终目的.json
```

HTTP 驱动仅需 Python 标准库。浏览器复查使用 Python Playwright 与本机 Edge，在 Chromium 请求层只放行该轮服务和目的地的回环端口。驱动自行启动、登录并停止两个服务，每轮使用临时账号和数据库。[归档校验值](SHA256SUMS.txt)
