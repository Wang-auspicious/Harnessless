# Vaultstream 候选与复核

| 阶段 | 冻结提交 | 独立 Go 分层 | CLI、公开冒烟和增量 |
| --- | --- | ---: | ---: |
| A | `3f237c2639c8635e47e8043d8430ed669b7a43ad` | 7/7 | 23/23 |
| B | `f11b2ccb3043b8fcffe1ba0de896401435f17f4b` | 7/7 | 28/28 |

A 的独立互通包含原生 X25519 的二进制、Armor，普通 scrypt 口令文件，以及未加密 OpenSSH Ed25519 和 RSA 身份。B 在 A 冻结后才收到五项增量，且用同一 Go 与 CLI 基础组复核默认行为。逐条独立验证见 [A Go](pass-a-layers.json)、[A CLI](pass-a-cli.json)、[B Go](pass-b-layers.json) 和 [B CLI 与新增约束](pass-b-cli.json)。25 条产品回执包含洁净运行的 24 条以及早期外层 Git 诊断。每条保留产品结果、产物 Git 信息及脱敏后的实际模型事件。编译失败和独立验证失败的过程见盲建记录。[产品回执](product-attempts.jsonl) · [迭代记录](../vaultstream-盲建记录.md)

## 从空仓恢复 A 和 B

[vaultstream-ab.bundle](vaultstream-ab.bundle) 包含从独立空仓基线 `6c49431b9ecc57a30eb8d5dd448c87eeef2f85ac` 开始的两版候选历史。A 是 B 的祖先。整个包的 SHA-256 为 `2e1d957b5c7701119c792ff597762eb64448026a6c5f17fb5eeddf55748e8a26`。

在本目录用 PowerShell 7 执行下列命令。本机使用 Git、Go 1.27.0 和本地 Go 模块缓存。恢复脚本校验哈希，在操作系统临时目录新建空仓，恢复两版提交，离线复跑候选 `go test -count=1 ./...` 并编译 `vstream.exe` 和 `vstream-keygen.exe`。两版均完成临时身份生成、公钥导出、文件加密及逐字节解密验证。B 额外核对 `inspect --json` 的元数据。脚本在结束时删除本次验证生成的临时身份文件。[恢复脚本](restore.ps1) · [本机恢复回执](restore-result.json)

```powershell
pwsh -NoProfile -File ./restore.ps1
```

## 固定 CCTV 向量覆盖

从 CCTV 固定提交 `b88c4b206254ac543df240097e0f1fcc6a664821` 逐一按 Git blob 字节读取。Windows Git 工作树和默认归档可能转换向量中的换行，正式结果使用未经转换的原始字节。适配器用 Go 公开接口检查普通输入和协议规定的普通错误。成功或载荷错误时校验全部已输出明文的 SHA-256。错误检查按 Armor、身份匹配、头部初始化和载荷读取的返回阶段计分。

| 阶段 | 固定向量 | 实际运行 | 通过 | 失败 | 不适配 | 未运行 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 147 | 104 | 64 | 40 | 19 | 24 |
| B | 147 | 104 | 68 | 36 | 19 | 24 |

两版均通过 21 项实际运行且预期成功的向量。19 项涉及当前 Go API 缺少的混合 KEM 身份。24 项超出本轮正常兼容校验范围，涉及高开销阈值或载荷完整性等边界，未执行。固定参考 `age` 使用字节一致的同一批向量运行解密子测试，104/104 通过。[参考校准回执](cctv-reference.json)

B 的 36 项失败包括 14 项 Armor 折行与空白规则过宽、15 项头部错误被归为身份不匹配，以及 7 项应拒绝的头部被接受。与 A 相比，B 多通过 4 项二进制头部非规范 Base64 检查。后续可以按公开协议规范校正 Armor 的折行和空白验证、收件人头部语法及错误传播。固定向量成绩和独立 CLI/Go 分组分别统计。[A 逐条 CCTV 回执](cctv-a.json) · [B 逐条 CCTV 回执](cctv-b.json)
