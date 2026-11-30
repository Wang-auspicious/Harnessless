# vaultstream v1 文件与文本封装规范

本文件是加密容器与文本封装的**契约**。实现与测试必须以本文件为准；任何不兼容改动都必须提升版本号。

## 1. 字节序与记号

- 所有整数均为**大端序（big-endian）**。
- `u8` / `u16` / `u32` / `u64` 分别表示无符号整数。
- `bytes[n]` 表示恰好 n 个字节。
- 所有长度字段指**字节数**。

## 2. 二进制容器

```
+--------------------------------------------------+
| magic        bytes[8]  = "VSTREAM\0"             |
| version      u8        = 0x01                    |
| flags        u8        = 0x00                    |
| stanzaCount  u32                                 |
| stanza[0..stanzaCount-1]                         |
| chunk[0..n-1]                                    |
+--------------------------------------------------+
```

- magic 字节序列（十六进制）：`56 53 54 52 45 41 4d 00`。
- version = `0x01`。解密端**只接受**等于本实现支持版本的输入，其它版本返回 `ErrUnsupportedVersion`。
- flags 当前必须为 `0x00`，未知位必须拒绝。
- stanzaCount 范围 1..1024。0 或超限视为格式错误。

### 2.1 Stanza 布局

```
typeLen   u8
type      bytes[typeLen]      (UTF-8，当前仅 "X25519")
argCount  u16                 (0..64)
argLen    u16
arg       bytes[argLen]       (ASCII)
... (argCount 个)
bodyLen   u32                 (0..1 MiB)
body      bytes[bodyLen]
```

单个 stanza 总长度上限 2 MiB。整个 header 上限 8 MiB。

### 2.2 X25519 stanza

- `type = "X25519"`
- `argCount = 1`
- `arg[0] = base64(ephemeralPublicKey)`，标准 Base64，无填充（32 字节 → 43 字符）。
- `body = ChaCha20-Poly1305(wrapKey, nonce=0^12, plaintext=fileKey, aad=ephemeralPublicKey || recipientPublicKey)`，长度 48 字节（32 明文 + 16 tag）。

收件人封装：

```
ephSecret      = 32 字节随机
ephPublic      = X25519(ephSecret, basepoint)
shared         = X25519(ephSecret, recipientPublic)
wrapKey        = HKDF-SHA256(secret=shared, salt=ephPublic||recipientPublic,
                             info="vaultstream v1 x25519 wrap", len=32)
```

身份解封时用私钥与 `ephPublic` 计算 `shared`，再按上述公式派生 `wrapKey`。解封失败继续尝试下一个 stanza；全部失败返回 `ErrNoMatch`。

### 2.3 分块（chunk）布局

```
lastFlag  u8                   (0x00 = 非最后一块, 0x01 = 最后一块)
ctLen     u32                  (1..65552)
ct        bytes[ctLen]         (AEAD 密文，含 16 字节 tag)
```

- 明文分块大小（chunkSize）默认 **65536 字节**。除最后一块外，每块明文恰为 chunkSize。
- 空文件产生**一个** `lastFlag=0x01` 的分块，明文长度 0，`ctLen=16`。
- `ctLen` 必须位于 `[16, chunkSize+16]`；越界视为格式错误。

载荷密钥派生：

```
payloadKey = HKDF-SHA256(secret=fileKey, salt=完整 header 字节（magic 到最后一个 stanza 结束）,
                         info="vaultstream v1 payload key", len=32)
nonce      = 4 个 0x00 字节 || u64(chunkIndex)
aad        = lastFlag (1 字节) || u64(chunkIndex)
ct         = ChaCha20-Poly1305(payloadKey, nonce, plaintext, aad)
```

`chunkIndex` 从 0 开始递增。header 作为 HKDF salt，使任何 header/stanza 篡改都会导致分块认证失败。

## 3. 文本封装（armor）

```
-----BEGIN VAULTSTREAM MESSAGE-----
<标准 Base64，每行 64 字符，LF 换行>
-----END VAULTSTREAM MESSAGE-----
```

- 载荷为第 2 节完整二进制容器。
- Base64 使用标准字母表（`A-Z a-z 0-9 + /`），**带** `=` 填充。
- 写出端固定每行 64 字符，行尾为 `\n`。
- 读取端兼容边界（**待产品确认，本实现先按此实现**）：
  - 接受任意位置、任意数量的对话式换行：`\n`、`\r\n`、单独 `\r`。
  - 接受行内及行首尾的空格、制表符。
  - 忽略空行。
  - 首尾 BEGIN/END 行可缺省；BEGIN/END 行大小写敏感、两侧空白忽略。
  - 不接受除上述空白外插入的其他字符（例如邮件引用前缀 `>`），它们会被视为非法 Base64。
- 加密端默认输出标准的 64 列、LF 文本；这是唯一保证**字节级**可复现的输出形式。

## 4. 密钥字符串

| 用途 | 前缀 | 载荷 |
| --- | --- | --- |
| 私钥身份 | `VST-SECRET-KEY-1-` | 32 字节 X25519 私钥标量的 Base64URL（无填充） |
| 公开收件人 | `VST-PUBLIC-KEY-1-` | 32 字节 X25519 公钥的 Base64URL（无填充） |

私钥字符串**绝不可**写入日志、标准错误或公开渠道；仅 `vstream-keygen -y` 输出对应公钥。

## 5. 口令加密的本地身份文件

未加密身份文件内容：单行 `VST-SECRET-KEY-1-...` 加 LF。

加密身份文件为文本：

```
vaultstream-encrypted-identity v1
kdf scrypt
N 32768
r 8
p 1
salt <Base64 无填充, 16 字节>
<Base64 无填充的 nonce(12) || ChaCha20-Poly1305 密文+tag>
```

- 口令经 scrypt 派生 32 字节密钥；nonce 为随机 12 字节。
- 明文为第 4 节的私钥字符串（无结尾换行）。
- AAD 为从 `vaultstream-encrypted-identity v1` 到 `salt` 行的原始文本（含各换行，UTF-8）。
- 这是**本地文件格式**，不是对等交换格式；SSH 私钥导入见交付说明。

## 6. 版本与互操作

- `version=0x01`。未知版本或 magics 必须拒绝。
- 本规范是自描述的最低交换契约。只要遵循第 2–3 节的实现即可与本实现交换文件。
- `external-interop/` 提供一个**不调用本库**、仅按本规范手写的纯 Go 样例，用于证明解密端可处理“另一套实现”。
