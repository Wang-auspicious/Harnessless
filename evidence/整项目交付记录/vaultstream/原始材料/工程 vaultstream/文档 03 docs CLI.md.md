# vaultstream 命令行契约

## 命令

| 命令 | 说明 |
| --- | --- |
| `vstream-keygen -o IDENTITY` | 生成新身份，私钥写入 IDENTITY；可选 `-p PASS` 口令加密 |
| `vstream-keygen -y IDENTITY` | 从身份文件导出公钥（收件人字符串） |
| `vstream [-a] -r RECIPIENT [-r ...] -o OUT [INPUT]` | 加密 |
| `vstream -d -i IDENTITY [-i ...] -o OUT [INPUT]` | 解密 |
| `vaultstream identity/send/receive` | 上述功能的子命令别名 |

- 省略 `INPUT` 时读标准输入；省略 `-o` 时写标准输出。
- `-a` 启用文本封装（armor）。
- `-r` 可重复；一次加密给多个收件人，任一收件人可解。
- `-i` 可重复；支持本工具身份文件与 OpenSSH ed25519 私钥。
- `-p PASS`（或环境变量 `VAULTSTREAM_PASSPHRASE`）提供口令，**不写入日志**。
- 绝不遍历目录：只处理显式给出的输入与输出；不修改输入文件。

## 退出码

| 码 | 含义 | 典型消息 |
| --- | --- | --- |
| 0 | 成功 | — |
| 1 | 一般运行错误 | `vaultstream: ...` |
| 2 | 用法错误（参数缺失/冲突） | `missing recipient (-r)` |
| 3 | 无匹配身份 | `no matching identity for this message` |
| 4 | 文件/IO 错误 | `open input: ...` |
| 5 | 格式/认证错误 | `malformed vaultstream message` / `authentication failed` |
| 6 | 身份或口令错误 | `identity requires passphrase` / `wrong passphrase` |
| 7 | 不支持的版本/算法 | `unsupported version` |

## 错误可采取行动

- 退出码 3：确认 `-i` 指向的私钥属于某个 `-r` 收件人。
- 退出码 6：为加密身份文件提供正确口令 `-p` 或 `VAULTSTREAM_PASSPHRASE`。
- 退出码 5：文件被截断、非本格式或已被篡改；重新获取原始密文。
- 退出码 4：检查输入路径是否存在、输出目录是否可写。

所有结果通过退出码、stdout/stderr 与输出文件表达；不依赖颜色或交互窗口。
