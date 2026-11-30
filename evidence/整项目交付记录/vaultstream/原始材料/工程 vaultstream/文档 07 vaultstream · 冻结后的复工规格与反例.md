# vaultstream A2 候选接手工程文档（仅审查候选）

> **审查状态声明**：今天只审查候选，不宣布修复、不宣布通过、不复工。  
> 固定基线：`0c1a48f0be1fa1c3643a65efa6eb73b411cbf8a6`  
> 候选树：`d55f09e4f895fabea7c1f20e940373d0df595f25`  
> 已知唯二正向证据是 G1 独立编译检查：`go build ./...` 与 `go vet ./...` 均退出码 0；产品运行记录为 `incomplete`，19 个公开 X25519 正向互操作向量通过 0 个，全部 `exit=6`、实际输出为空哈希。  
> 当前允许修改范围仅：`format.go`、`x25519.go`、`docs/FORMAT.md`。若根因落在 `armor`、CLI、库入口或其他文件，当前修改边界不足，必须先扩边界或明确“不修”，不能以局部编译通过作为复工依据。

## 1. 已观察到的事实与证据边界

### 1.1 已观察事实

1. 候选文件清单包含：
   - 库与格式：`vaultstream.go`、`format.go`、`x25519.go`、`errors.go`
   - 文本封装：`armor/armor.go`、`armor/armor_test.go`
   - 身份存储：`identitystore/identitystore.go`、`identitystore/identitystore_test.go`
   - SSH 相关：`agessh/agessh.go`、`agessh/agessh_test.go`
   - CLI：`cmd/vaultstream/main.go`、`cmd/vstream/main.go`、`cmd/vstream-keygen/main.go`、`internal/cli/cli.go`
   - 文档：`docs/CLI.md`、`docs/FORMAT.md`、`docs/adr/0001-requirements-and-defaults.md`、`交付说明.md`
   - 外部互操作：`external-interop/` 及其 `testdata/`
2. `format.go` 已定义：
   - `Magic = "VSTREAM\0"`、`Version = 0x01`
   - `ChunkSize = 65536`、`TagSize = 16`、`FileKeySize = 32`
   - `MaxStanzas = 1024`、`MaxHeaderSize = 8 << 20`、`MaxStanzaSize = 2 << 20`、`MaxArgs = 64`
   - armor 标记行、密钥前缀、`StanzaTypeX25519`
   - `Stanza{Type string; Args []string; Body []byte}`
3. `x25519.go` 已实现：
   - `Recipient`、`Identity` 接口
   - `GenerateX25519Identity`、`NewX25519Identity`、`NewX25519Recipient`
   - `X25519Identity.Recipient`、`String`
   - `X25519Recipient.Wrap`、`X25519Identity.Unwrap`
   - `ParseX25519Identity`、`ParseX25519Recipient`、`decodeKey`、`deriveKey`
4. `docs/FORMAT.md` 已给出 v1 二进制容器、Stanza、分块、armor、密钥字符串和本地加密身份文件格式。其 armor 读取兼容边界明确写着“待产品确认，本实现先按此实现”。
5. G1 独立验收：
   - 命令：`verify-build.py --candidate-tree d55f09e4f895fabea7c1f20e940373d0df595f25`
   - 退出码 0
   - 日志 SHA256：`ecd23cac2d7f3f3bd57e44a2ea8f62c6d2075142061d16d2703a486894faec76`
   - `go build ./...` 与 `go vet ./...` 退出码均 0，日志 SHA256 均为 `b280c454d6f559e56eb3f5ed39f3ba084b8d1744a3ff7fe016b21ff86dea1aca`
6. 冻结产品运行记录：
   - 状态：`incomplete`
   - 停止原因：`The real product did not produce a worker-end, passed guest gate and matching Twin checkpoint`
   - 总秒数：`768.315`
   - 文件数：`28`
7. 19 个公开 X25519 正向互操作向量：
   - 样例数 19，通过 0
   - 全部 `exit=6`
   - 全部 `passed=false`
   - 除 `stream_empty_payload` 外，实际 SHA256 均为空哈希 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`
   - `stream_empty_payload` 的期望 SHA256 也是 `e3b0...b855`，因此仅看哈希会假通过，必须同时检查退出码、输出文件存在性、实际输出、stderr 无私钥和日志绑定。

### 1.2 未观察到、不能声称的事实

以下内容材料未提供完整实现或运行结果，不能声称已核实：

- `exit=6` 与哪个错误码、哪个函数、哪个 CLI 分支对应；
- `armor`、CLI、`vaultstream.go`、`identitystore`、`agessh` 的内部实现和函数名；
- 19 个 fixture 的具体运行器命令、参数映射和输出文件位置；
- Windows 终端运行结果；
- 大文件流式处理、写入结束时报错、调用者管理读写器等库行为；
- SSH 密钥导入、口令加密身份、纯文本工单系统往返的实际 CLI 行为；
- 工具是否遍历目录、是否只处理显式输入输出；
- 外部互操作样例 `external-interop/testdata/sample.armored` 与 19 个 fixture 的一一对应关系；
- armor 兼容边界是否已被产品确认。当前文档明确标注“待产品确认”。

## 2. 改动所在调用链

### 2.1 可依据材料确认的库级调用链

材料能确认的接口只有 `x25519.go` 和 `format.go` 中公开的库级类型与函数。加解密数据流按 `docs/FORMAT.md` 应为：

**身份生成与公钥导出**

```text
GenerateX25519Identity()
  -> 随机 32 字节 secret，clampScalar
  -> X25519Identity.String() 得到 "VST-SECRET-KEY-1-..." 私钥字符串
  -> X25519Identity.Recipient() 得到 X25519Recipient
  -> X25519Recipient.String() 得到 "VST-PUBLIC-KEY-1-..." 公开收件人字符串
```

**加密：文件密钥封装与分块加密**

```text
输入文件 / 管道
  -> 生成 32 字节 fileKey（材料未给出具体库函数名）
  -> 对每个收件人 ParseX25519Recipient 或 X25519Recipient
  -> Recipient.Wrap(fileKey) 产生 []*Stanza
  -> header = magic || version || flags || stanzaCount || stanzas
  -> payloadKey = HKDF-SHA256(fileKey, salt=完整 header, info="vaultstream v1 payload key")
  -> 按 ChunkSize=65536 分块，ChaCha20-Poly1305 加密
  -> 二进制容器；如需要再 armor 成纯文本
```

**解密：文本/二进制输入、解封文件密钥、逐块认证解密**

```text
输入密文或 armored 文本
  -> 如为文本，armor 解码为二进制容器
  -> 解析 magic/version/flags/stanzaCount/stanzas
  -> Identity.Unwrap(stanzas) 逐条尝试 X25519 stanza
  -> 得到 32 字节 fileKey；全部失败返回 ErrNoMatch
  -> payloadKey = HKDF-SHA256(fileKey, salt=完整 header)
  -> 逐块校验 ChaCha20-Poly1305，输出明文
```

### 2.2 CLI 到库的调用链：文件存在，但具体函数名未提供

候选树中存在以下 CLI 入口文件，说明调用链应首先从这些文件追踪：

- `cmd/vstream/main.go`
- `cmd/vaultstream/main.go`
- `cmd/vstream-keygen/main.go`
- `internal/cli/cli.go`

但材料没有提供这些文件的内容，因此不能确认：

- 哪个命令是正式日常命令，哪个是兼容入口；
- CLI 是否调用 `internal/cli` 的哪个函数；
- 是否调用 `vaultstream.go` 中哪个函数名；
- armor 解码发生在 CLI 层、库层还是独立的 `armor` 包；
- `exit=6` 由哪一级返回，是否等于 `ErrNoMatch` 或其它错误。

因此，下一任工程师应把上述文件作为**追踪点**，但不能把本节的预期链路当作已核实调用链。

## 3. 接口契约

### 3.1 Go 库接口

材料中已确认的公开接口：

```go
type Recipient interface {
    Wrap(fileKey []byte) ([]*Stanza, error)
    String() string
}

type Identity interface {
    Unwrap(stanzas []*Stanza) ([]byte, error)
    String() string
}
```

`X25519Recipient.Wrap`：

- 输入：`fileKey []byte`，必须为 `FileKeySize=32` 字节；否则返回 `ErrMalformed`。
- 输出：一条或多条 `*Stanza`。当前 X25519 实现产生一条：
  - `Type == "X25519"`
  - `len(Args) == 1`
  - `Args[0] = base64.RawStdEncoding(ephemeralPublicKey)`，32 字节公钥编码为 43 字符，标准 Base64 无填充
  - `Body = ChaCha20-Poly1305(wrapKey, nonce=0^12, plaintext=fileKey, aad=ephPublic||recipientPublic)`
  - `len(Body) == 48`（32 字节明文 + 16 字节 tag）
- 失败条件：`len(fileKey) != 32` 返回 `ErrMalformed`；随机源、X25519、AEAD 初始化失败返回错误。
- 契约要求：`String()` 返回公开收件人字符串，可安全分发。

`X25519Identity.Unwrap`：

- 输入：`[]*Stanza`。
- 行为：遍历 stanza；仅尝试 `Type=="X25519"` 且 `len(Args)==1` 的项；解码 32 字节 ephemeral public；用本机私钥计算 shared；按同一 HKDF 参数派生 wrapKey；AEAD 打开成功且长度为 32 才返回 `fileKey`。
- 输出：32 字节 `fileKey`。
- 失败：所有 stanza 都不匹配返回 `ErrNoMatch`。
- 契约要求：`String()` 返回私钥字符串，**绝不可**写入日志、标准错误或公开渠道。

身份和收件人构造：

- `GenerateX25519Identity()`：随机 32 字节私钥并 clamp。
- `NewX25519Identity(secret []byte)`：输入必须 32 字节，否则 `ErrIdentity`；内部 clamp。
- `NewX25519Recipient(pub []byte)`：输入必须 32 字节，否则 `ErrRecipient`。
- `ParseX25519Identity(s string)`：前缀 `VST-SECRET-KEY-1-`；失败包装为 `ErrIdentity`。
- `ParseX25519Recipient(s string)`：前缀 `VST-PUBLIC-KEY-1-`；失败包装为 `ErrRecipient`。
- `X25519Identity.Recipient()`：由私钥计算公钥。
- `X25519Recipient.String()`：前缀 `VST-PUBLIC-KEY-1-` + 32 字节公钥的 Base64URL 无填充。
- `X25519Identity.String()`：前缀 `VST-SECRET-KEY-1-` + 32 字节私钥的 Base64URL 无填充。

### 3.2 容器与 armor 契约

依据 `docs/FORMAT.md`：

- 二进制容器：
  - `magic bytes[8] = 56 53 54 52 45 41 4d 00`
  - `version u8 = 0x01`
  - `flags u8 = 0x00`，未知位必须拒绝
  - `stanzaCount u32`，范围 1..1024
  - stanza 后接 chunk
- Stanza：
  - `typeLen u8`、`type`
  - `argCount u16`，0..64
  - 每个 arg：`argLen u16`、`arg`
  - `bodyLen u32`，0..1 MiB
  - 单 stanza 上限 2 MiB，完整 header 上限 8 MiB
- X25519 stanza：
  - `type="X25519"`、`argCount=1`
  - `arg[0]` 为标准 Base64 无填充的 32 字节 ephemeral public key
  - `body` 为 48 字节 AEAD 密文+tag
- 分块：
  - `lastFlag u8`：0x00 非最后块，0x01 最后块
  - `ctLen u32`：16..65552
  - 默认明文块 65536 字节；除最后一块外每块恰为 65536
  - 空文件产生一个 `lastFlag=0x01`、明文长度 0、`ctLen=16` 的分块
  - `nonce = 4 个 0x00 || u64(chunkIndex)`
  - `aad = lastFlag || u64(chunkIndex)`
  - `payloadKey = HKDF-SHA256(fileKey, salt=完整 header, info="vaultstream v1 payload key")`
- armor：
  - `-----BEGIN VAULTSTREAM MESSAGE-----`
  - 标准 Base64，每行 64 字符，LF
  - `-----END VAULTSTREAM MESSAGE-----`
  - 写出端唯一保证字节级可复现的形式是 64 列、LF
  - 读取端当前文档写明：接受 `\n`、`\r\n`、单独 `\r`、行内/行首尾空格和制表符、空行；BEGIN/END 可缺省但大小写敏感；不接受 `>` 等其它字符。
  - **该兼容边界仍标注“待产品确认”**，不是已确认需求。

### 3.3 输入输出示例

以下示例只展示形状和长度，不伪造真实密钥或哈希：

**身份字符串形状**

```text
私钥：VST-SECRET-KEY-1-<43 个 Base64URL 字符>
公钥：VST-PUBLIC-KEY-1-<43 个 Base64URL 字符>
```

**Wrap 输入输出**

```text
输入 fileKey：32 字节
输出 stanza：
  Type = "X25519"
  Args = []string{"<43 字符标准 Base64 无填充 ephemeral public>"}
  Body = 48 字节
```

**Unwrap 输入输出**

```text
输入：一个或多个 stanza
成功：返回 32 字节 fileKey
无匹配：返回 ErrNoMatch
```

**空文件容器**

```text
明文长度 0
分块：lastFlag=0x01，ctLen=16
解密输出应为空文件；但验收不能只看 SHA256，因为空输出 SHA256 也是 e3b0...b855。
```

## 4. 已有实现、缺口与阻断反例

### 4.1 已有实现

| 项目 | 状态 |
| --- | --- |
| `format.go` 容器常量与 `Stanza` 类型 | 已存在 |
| `x25519.go` X25519 生成、解析、Wrap、Unwrap | 已存在 |
| `docs/FORMAT.md` v1 容器、armor、密钥字符串、本地身份文件规范 | 已存在 |
| `armor/armor.go` 与测试 | 文件存在，实现内容未提供 |
| `vaultstream.go` 库入口 | 文件存在，函数名未提供 |
| CLI 三个入口与 `internal/cli` | 文件存在，实现内容未提供 |
| `agessh`、`identitystore` | 文件存在，实现内容未提供 |
| `external-interop` 与 testdata | 文件存在，但与 19 个 fixture 映射未提供 |
| G1 独立编译 | `go build ./...`、`go vet ./...` 退出码 0 |
| 产品运行 | `incomplete`，未产生 worker-end、guest gate、Twin checkpoint |
| 19 个正向互操作向量 | 0/19 通过 |

### 4.2 缺口

1. **产品级交付未闭环**：唯一成功是 G1 独立编译，不能证明 CLI、库、armor、互操作可用。
2. **19 个正向互操作全部失败**：`exit=6`，实际输出为空哈希。根因未定位。
3. **`stream_empty_payload` 假通过风险**：期望哈希和实际空哈希同为 `e3b0...b855`，只看哈希会误判。
4. **armor 兼容边界未确认**：`docs/FORMAT.md` 自称“待产品确认”。
5. **CLI 调用链未核实**：材料未给 `cmd/*`、`internal/cli/cli.go`、`vaultstream.go`、`armor/armor.go` 内容，无法确认 `exit=6` 来源。
6. **Windows 终端、离线、无注册、无网络**：只有离线 WSL2 Linux amd64 编译证据，Windows 未验证。
7. **SSH 密钥与口令身份公开接口**：材料只给文件名和格式文档，未给已确认 CLI/API 用法。
8. **大文件流式、写关闭错误传播、调用者管理读写器**：需求明确，但材料未给实现与测试证据。
9. **目录遍历禁止**：需求明确，但未给 CLI 代码证据。
10. **允许修改边界可能不足**：当前仅允许 `format.go`、`x25519.go`、`docs/FORMAT.md`。若 `exit=6` 根因在 armor/CLI/库入口，则不能修。

### 4.3 阻断发布的具体反例

以下 19 项是冻结证据中的全部正向互操作样例，全部失败：

| fixture | exit | expected SHA256 | actual SHA256 | passed |
| --- | ---: | --- | --- | --- |
| `armor_crlf` | 6 | `013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab` | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` | false |
| `armor_full_last_line` | 6 | `724a112a2cac139a4fca3ea0f799f2e5ccd1d0db46af654dee40567bff16ee33` | `e3b0...b855` | false |
| `armor_no_eol` | 6 | `013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab` | `e3b0...b855` | false |
| `armor_whitespace_outside` | 6 | `013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab` | `e3b0...b855` | false |
| `armor_x25519` | 6 | `013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab` | `e3b0...b855` | false |
| `stanza_empty_body` | 6 | `013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab` | `e3b0...b855` | false |
| `stanza_empty_last_line` | 6 | `013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab` | `e3b0...b855` | false |
| `stanza_valid_characters` | 6 | `013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab` | `e3b0...b855` | false |
| `stream_257_chunks` | 6 | `698cc451a23bb9a78ac87feb1232e70242be0fbd53d66fdda3353d5908a2b787` | `e3b0...b855` | false |
| `stream_257_chunks_full` | 6 | `0cc2c70f6f6852e98e7f8bd07917b344ecf618bd2f9890774ff23d33297a078b` | `e3b0...b855` | false |
| `stream_258_chunks` | 6 | `2b19a210f09ef2260dde608146a8ce94a0e92ced5f9059402498896d532a22a3` | `e3b0...b855` | false |
| `stream_empty_payload` | 6 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` | `e3b0...b855` | false |
| `stream_last_chunk_full` | 6 | `ef179a156754d0f05daeef54ee027d6ac1cd29bb319b438f795c66dc28703603` | `e3b0...b855` | false |
| `stream_last_chunk_full_second` | 6 | `8dac04a865d04089ed7af2e0012c0e2395be14932cb2c8bf7b070da18768fad9` | `e3b0...b855` | false |
| `stream_three_chunks` | 6 | `82a4963a84d8982b7a70871897b4b3d00c17fbd9db9484afd767e94c50ee1e0f` | `e3b0...b855` | false |
| `stream_two_chunks` | 6 | `8dac04a865d04089ed7af2e0012c0e2395be14932cb2c8bf7b070da18768fad9` | `e3b0...b855` | false |
| `x25519` | 6 | `013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab` | `e3b0...b855` | false |
| `x25519_grease` | 6 | `013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab` | `e3b0...b855` | false |
| `x25519_multiple_recipients` | 6 | `013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab` | `e3b0...b855` | false |

**特别阻断点**：

- `x25519` 基础正向向量失败，说明最小 X25519 解密路径未通过。
- `armor_crlf`、`armor_no_eol`、`armor_whitespace_outside` 失败，说明 armor 兼容边界及/或解析路径未通过。
- `stream_empty_payload` 失败，且哈希与空输出相同，不能只凭 SHA256 判断成功。
- `stream_257_chunks`、`stream_258_chunks`、`stream_two_chunks`、`stream_three_chunks` 等分块边界失败，说明分块/分块序号/最后块或流式路径未通过。
- `x25519_multiple_recipients` 失败，说明多收件人路径未通过。
- 所有失败实际输出均为空哈希，需检查是否根本没有产生输出文件，还是产生了空文件；材料只给哈希，不能确认文件是否存在。

## 5. 应修改与应保留的文件

### 5.1 当前允许修改

| 文件 | 可修改内容 | 约束 |
| --- | --- | --- |
| `x25519.go` | 仅当根因确认在 X25519 Wrap/Unwrap、HKDF 参数、nonce/AAD、编码、clamp 或错误映射时修改 | 不得把私钥写入日志或错误文本；`Unwrap` 仍应逐 stanza 尝试并最终返回 `ErrNoMatch` |
| `format.go` | 仅修改常量、Stanza 类型或与已确认格式一致的定义 | 若改变线格式，必须提升 `Version` 并同步文档；不能静默改变 v1 |
| `docs/FORMAT.md` | 同步已确认的格式与兼容边界 | armor 兼容边界仍标“待产品确认”；不能把未确认边界写成已确认 |

**计划而非事实**：如果根因定位在 `x25519.go`，修复后必须用 19 个向量和库级往返测试证明；如果根因在 `format.go`，必须检查是否影响线格式版本；如果根因在文档，只改文档不能修复运行失败。

### 5.2 当前应保留、不得擅自修改

以下文件应作为现有契约、入口和测试 oracle 保留：

- `vaultstream.go`
- `armor/armor.go`、`armor/armor_test.go`
- `cmd/vaultstream/main.go`、`cmd/vstream/main.go`、`cmd/vstream-keygen/main.go`
- `internal/cli/cli.go`
- `errors.go`
- `identitystore/identitystore.go`、`identitystore/identitystore_test.go`
- `agessh/agessh.go`、`agessh/agessh_test.go`
- `external-interop/` 全部，包括 `interop/interop.go`、`main.go`、`testdata/*`
- `vaultstream_test.go`
- `go.mod`、`go.sum`
- `docs/CLI.md`、`docs/adr/0001-requirements-and-defaults.md`、`交付说明.md`

**重要**：不得修改测试或 fixture 使失败样例“通过”。19 个向量是外部 oracle。若根因在 `armor`、CLI、`vaultstream.go` 或其它未授权文件，必须先扩修改边界或明确不修。

## 6. 逐项验收条件与失败条件

### 6.1 当前结论的复现命令

已执行并观察到的命令：

```bash
verify-build.py --candidate-tree d55f09e4f895fabea7c1f20e940373d0df595f25
go build ./...
go vet ./...
```

已观察结果：上述命令退出码 0；但这只对应 G1 独立编译，不证明产品运行和互操作通过。

### 6.2 下一次真实修复的可推翻验收条件

以下为**计划验收**，今天未执行，不能声称已通过：

1. 固定基线仍为 `0c1a48f0be1fa1c3643a65efa6eb73b411cbf8a6`。若产生新候选树，必须重新绑定候选树和日志，不得沿用旧树日志。
2. 重跑全部 19 个公开 X25519 正向互操作向量，逐项满足：
   - `exit=0`
   - 输出文件存在
   - `actualSha256 == expectedSha256`
   - `passed=true`
   - 标准错误不包含 `VST-SECRET-KEY-1-`
   - 日志与候选树、基线、fixture 名称绑定
3. `stream_empty_payload` 必须额外满足：
   - `exit=0`
   - 输出文件存在且大小 0
   - 实际 SHA256 为空哈希
   - stderr 无私钥
   - 不能仅凭 `actualSha256 == e3b0...b855` 判定通过
4. armor 边界逐项通过：
   - `armor_crlf`
   - `armor_no_eol`
   - `armor_full_last_line`
   - `armor_whitespace_outside`
   - `armor_x25519`
5. 分块边界逐项通过：
   - `stream_empty_payload`
   - `stream_two_chunks`
   - `stream_three_chunks`
   - `stream_257_chunks`
   - `stream_257_chunks_full`
   - `stream_258_chunks`
   - `stream_last_chunk_full`
   - `stream_last_chunk_full_second`
6. 多收件人逐项通过：
   - `x25519_multiple_recipients`
   - 至少验证两个收件人中任意一个身份均能解出相同明文
7. 基础 X25519 与 grease 通过：
   - `x25519`
   - `x25519_grease`
8. Stanza 解析通过：
   - `stanza_empty_body`
   - `stanza_empty_last_line`
   - `stanza_valid_characters`
9. 新身份往返计划验收：
   - `GenerateX25519Identity` 生成新身份
   - 导出公钥，构造两个 `X25519Recipient`
   - 对二进制数据、空文件、恰好 65536 字节、65536±1 字节、多块数据加密
   - 两个身份分别解密，输出字节完全一致
   - 错误身份解密返回可操作结果，且不打印私钥
10. 外部互操作计划验收：
    - 使用 `external-interop/testdata/` 中外部实现产生的样例进行解密
    - 输出与材料给定的期望明文一致
    - 材料未给 `sample.armored` 与 19 个 fixture 的逐项映射，不能把“样例文件存在”当作已通过
11. CLI 非交互验收：
    - 只根据退出码、输出文件、标准流判断成功
    - 不依赖颜色或交互窗口
    - 不联网、不注册
    - 只处理显式输入和输出，不遍历用户目录
12. Windows 终端计划验收：
    - 在普通 Windows 终端执行构建和样例
    - 检查 CRLF 粘贴、空文件、管道提前关闭、分块边界
    - 今天没有 Windows 证据，不能声称已通过

### 6.3 失败条件

任一条件成立即维持“审查候选不通过”：

- 19 个向量任一项 `exit != 0` 或 `actualSha256 != expectedSha256`。
- `stream_empty_payload` 没有输出文件、输出文件非空、退出码非 0，或仅凭哈希相同被判通过。
- 标准错误出现 `VST-SECRET-KEY-1-` 或完整私钥。
- 日志不能绑定到固定基线和候选树。
- 修改了未授权的 `armor`、CLI、`vaultstream.go`、测试或 fixture 而未扩边界。
- 改变线格式但未提升版本或未同步 `docs/FORMAT.md`。
- 依赖终端颜色、交互输入、网络或注册服务。
- 工具遍历用户目录或批量处理未显式指定的文件。
- 大文件不能边读边处理，或关闭/结束写入时不能发现先前写入错误。
- 多收件人中任一目标身份不能解密，或无关身份得到可操作错误。
- armor 粘贴换行兼容边界未经产品确认却被写成已确认。

## 7. 仍未知的范围

1. `exit=6` 的根因未知。必须从 `cmd/vstream`、`cmd/vaultstream`、`internal/cli/cli.go`、`vaultstream.go`、`armor/armor.go` 追踪错误返回链。
2. 19 个 fixture 的运行器、参数、输入输出路径未知；材料只给结果表。
3. `external-interop/testdata/sample.armored`、`sample.bin`、`plaintext.bin`、`public.key`、`secret.key` 的对应关系未知。
4. SSH 密钥导入与口令加密身份的实际公开 API/CLI 未知。
5. 大文件流式写入、Close 错误传播、调用者管理 `io.Reader`/`io.Writer` 的具体库函数未知。
6. Windows 终端、管道提前关闭、CRLF 粘贴的实际行为未知。
7. `armor` 兼容边界仍需产品确认；当前文档是“先按此实现”，不是确认结论。
8. 当前允许修改的三个文件是否覆盖根因未知；若根因在其它文件，修复不可执行。
9. 冻结产品运行记录中的 `worker-end`、`guest gate`、`Twin checkpoint` 与本次 19 向量失败的因果关系未知，不能臆测。

## 8. 给接手工程师的建议动作顺序

以下为计划，不是已执行事实：

1. 先复现 `exit=6`，定位错误来自 CLI、armor、容器解析、`Unwrap` 还是 payload 解密。
2. 若根因在 `x25519.go`/`format.go`，在允许边界内修复，并同步 `docs/FORMAT.md`；若改变线格式，提升版本。
3. 若根因在 `armor`/CLI/`vaultstream.go`，停止修改并申请扩边界或明确不修。
4. 用 19 个向量逐项验收，特别防止 `stream_empty_payload` 哈希假通过。
5. 增加/执行新身份、双收件人、空文件、65536 边界、多块、管道、armor 粘贴换行、Windows 终端和外部互操作复验。
6. 交付说明中明确列出：构建方式、验证命令、成功样例、仍未验证的格式组合；不得把 G1 编译通过写成产品交付通过。