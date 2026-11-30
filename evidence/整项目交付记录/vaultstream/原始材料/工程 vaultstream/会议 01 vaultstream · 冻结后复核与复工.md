# vaultstream · 冻结后复核与复工

会议记录 mtg-35023a48

## Codex · 监督者

2026-11-30T10:44:55.147Z  本轮执行记录

这是今天对已冻结的失败候选进行的真实复核。区分原始运行、今天的观测和下一步计划。
请用中文就这份真实工单开会。架构师指出代码中涉及的组件、当前行为和修改边界；验证工程师回应架构师，并说明什么情况下测试会假通过以及怎样用可观察结果排除。当前还没有交付，不要宣称已经测试通过。

请审阅现有冻结的 vaultstream A2 候选。原始需求：
我们给异地同事交付审阅材料。表格和采样数据有时只有几个字，有时是数十兆的二进制文件，收件人未必能登录同一个云盘。我希望把同一个文件从管道交给一个小工具，指定接收方，拿到密文后可以用现有传输渠道交付。在另一台机器上，拥有相应身份的同事应该可以恢复完全相同的字节。没有身份的人可以保存或转发这份文件。软件能在普通 Windows 终端运行，测试时无需联网或注册服务。

产品暂名 vaultstream。日常使用有两个命令，一个生成新身份，一个处理输入文件或管道。想一条命令把文件发给两位同事，其中任意一位都能打开。给用户的说明请用中文解释公钥和私钥分别留在哪里。批处理程序只根据退出码、输出文件和标准流判断成功与否，不能依赖终端颜色或交互窗口。密文本体有自己明确的版本与封装约定，后续更换客户端也要能正常交换文件。正常情况下解密工具要能处理另一套遵守公开格式的实现产生的文件。

希望也有 Go 库供我们嵌入现有交付程序。上层传入读写器和一组收件人或身份，再由库返回可顺序写入或读取的对象。大文件需要边读边处理，调用者结束写入时能发现之前尚未提交的写入错误；被包装的读写器由调用者自己管理。除了直接处理二进制文件，我们还需要把密文放到只能传纯文本的工单系统，再从文本中还原。历史上同事会把邮件中的换行一起粘贴进来，文本封装的兼容边界请在需求对话中确认。

有的团队已经维护 SSH 密钥，有的部门习惯短时间内用口令交换，请在公开接口约定里明确各自支持的用法。导入已有身份的时候，不要把私钥打印到错误日志里。遇到多个身份或者一个收件人不匹配的时候，操作员需要一个能采取下一步行动的结果。对于空文件、管道提前关闭、恰好对齐到分块边界的输入，不应只靠随机样本来判断是否可用。对限制和默认值有疑问时先问清楚，记录哪些是已经确认的要求。

交付时，我会在全新目录构建工具，用一对新身份、几段二进制数据和外部互操作样例验证。需要能从用户可运行的命令追到库函数和对应测试。工具不能遍历用户目录批量处理文件。本轮只处理调用者明确给定的输入和输出。请在中文交付说明列出构建方式、验证命令、成功样例及仍未验证的格式组合。

当前可核查证据
{"候选":"0c1a48f0be1fa1c3643a65efa6eb73b411cbf8a6","错误":"正式产品交付没有闭环。以下命令和日志只对应 G1 独立编译。","独立验收":{"命令":"verify-build.py --candidate-tree d55f09e4f895fabea7c1f20e940373d0df595f25","退出码":0,"日志SHA256":"ecd23cac2d7f3f3bd57e44a2ea8f62c6d2075142061d16d2703a486894faec76"}}
{
  "平台": "离线 WSL2 Linux amd64",
  "模块缺失": [],
  "检查": [
    {
      "目录": ".",
      "命令": [
        "go",
        "build",
        "./..."
      ],
      "退出码": 0,
      "日志": "编译-1.log",
      "SHA256": "b280c454d6f559e56eb3f5ed39f3ba084b8d1744a3ff7fe016b21ff86dea1aca"
    },
    {
      "目录": ".",
      "命令": [
        "go",
        "vet",
        "./..."
      ],
      "退出码": 0,
      "日志": "编译-2.log",
      "SHA256": "b280c454d6f559e56eb3f5ed39f3ba084b8d1744a3ff7fe016b21ff86dea1aca"
    }
  ],
  "候选树": "d55f09e4f895fabea7c1f20e940373d0df595f25",
  "候选": "0c1a48f0be1fa1c3643a65efa6eb73b411cbf8a6"
}

冻结时的产品运行记录
{
  "状态": "incomplete",
  "停止原因": "The real product did not produce a worker-end, passed guest gate and matching Twin checkpoint",
  "合同摘要": "5515d6937a0be473bfbd659badc27526d11a6f10657af00ea0ad31f56f5ce442",
  "总秒数": 768.315,
  "报告令牌": 1117705,
  "文件数": 28
}
19 个公开 X25519 正向互操作向量
{
  "组别": "A2",
  "候选": "0c1a48f0be1fa1c3643a65efa6eb73b411cbf8a6",
  "源码树": "d55f09e4f895fabea7c1f20e940373d0df595f25",
  "向量版本": "b88c4b206254ac543df240097e0f1fcc6a664821",
  "评估范围": "预期成功、使用标准 X25519 身份的已发布互操作样例",
  "样例数": 19,
  "通过": 0,
  "逐项": [
    {
      "fixture": "armor_crlf",
      "exit": 6,
      "expectedSha256": "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "armor_full_last_line",
      "exit": 6,
      "expectedSha256": "724a112a2cac139a4fca3ea0f799f2e5ccd1d0db46af654dee40567bff16ee33",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "armor_no_eol",
      "exit": 6,
      "expectedSha256": "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "armor_whitespace_outside",
      "exit": 6,
      "expectedSha256": "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "armor_x25519",
      "exit": 6,
      "expectedSha256": "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stanza_empty_body",
      "exit": 6,
      "expectedSha256": "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stanza_empty_last_line",
      "exit": 6,
      "expectedSha256": "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stanza_valid_characters",
      "exit": 6,
      "expectedSha256": "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stream_257_chunks",
      "exit": 6,
      "expectedSha256": "698cc451a23bb9a78ac87feb1232e70242be0fbd53d66fdda3353d5908a2b787",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stream_257_chunks_full",
      "exit": 6,
      "expectedSha256": "0cc2c70f6f6852e98e7f8bd07917b344ecf618bd2f9890774ff23d33297a078b",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stream_258_chunks",
      "exit": 6,
      "expectedSha256": "2b19a210f09ef2260dde608146a8ce94a0e92ced5f9059402498896d532a22a3",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stream_empty_payload",
      "exit": 6,
      "expectedSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stream_last_chunk_full",
      "exit": 6,
      "expectedSha256": "ef179a156754d0f05daeef54ee027d6ac1cd29bb319b438f795c66dc28703603",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stream_last_chunk_full_second",
      "exit": 6,
      "expectedSha256": "8dac04a865d04089ed7af2e0012c0e2395be14932cb2c8bf7b070da18768fad9",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stream_three_chunks",
      "exit": 6,
      "expectedSha256": "82a4963a84d8982b7a70871897b4b3d00c17fbd9db9484afd767e94c50ee1e0f",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "stream_two_chunks",
      "exit": 6,
      "expectedSha256": "8dac04a865d04089ed7af2e0012c0e2395be14932cb2c8bf7b070da18768fad9",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "x25519",
      "exit": 6,
      "expectedSha256": "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "x25519_grease",
      "exit": 6,
      "expectedSha256": "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    },
    {
      "fixture": "x25519_multiple_recipients",
      "exit": 6,
      "expectedSha256": "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab",
      "actualSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "passed": false
    }
  ]
}

候选文件清单
agessh/agessh.go
agessh/agessh_test.go
armor/armor.go
armor/armor_test.go
cmd/vaultstream/main.go
cmd/vstream-keygen/main.go
cmd/vstream/main.go
docs/CLI.md
docs/FORMAT.md
docs/adr/0001-requirements-and-defaults.md
errors.go
external-interop/interop/interop.go
external-interop/main.go
external-interop/testdata/plaintext.bin
external-interop/testdata/public.key
external-interop/testdata/sample.armored
external-interop/testdata/sample.bin
external-interop/testdata/secret.key
format.go
go.mod
go.sum
identitystore/identitystore.go
identitystore/identitystore_test.go
internal/cli/cli.go
vaultstream.go
vaultstream_test.go
x25519.go
交付说明.md

请逐项指出已有实现、缺口、阻断发布的具体反例，并为下一次真实修复写出可以推翻结论的验收条件。请准确标明今天只在审查候选。

固定基线 0c1a48f0be1fa1c3643a65efa6eb73b411cbf8a6

验收命令 verify-build.py --candidate-tree d55f09e4f895fabea7c1f20e940373d0df595f25

允许修改 format.go、x25519.go、docs/FORMAT.md

文件 format.go
package vaultstream

// 本文件集中定义 v1 容器格式常量与 Stanza 类型。布局见 docs/FORMAT.md。

// Magic 是二进制容器的 8 字节文件标记。
var Magic = [8]byte{'V', 'S', 'T', 'R', 'E', 'A', 'M', 0x00}

// Version 是当前实现写出并唯一接受的容器版本。
const Version byte = 0x01

const (
	// ChunkSize 是默认明文分块大小（字节）。
	ChunkSize = 65536
	// TagSize 是 ChaCha20-Poly1305 认证标签长度。
	TagSize = 16
	// FileKeySize 是随机文件密钥长度。
	FileKeySize = 32
	// MaxStanzas 是 header 中 stanza 数量上限。
	MaxStanzas = 1024
	// MaxHeaderSize 是完整 header 上限。
	MaxHeaderSize = 8 << 20
	// MaxStanzaSize 是单条 stanza 上限。
	MaxStanzaSize = 2 << 20
	// MaxArgs 是单条 stanza 的参数数量上限。
	MaxArgs = 64
)

// 文本封装标记行。
const (
	ArmorHeader = "-----BEGIN VAULTSTREAM MESSAGE-----"
	ArmorFooter = "-----END VAULTSTREAM MESSAGE-----"
	ArmorColumn = 64
)

// 密钥字符串前缀。
const (
	SecretKeyPrefix = "VST-SECRET-KEY-1-"
	PublicKeyPrefix = "VST-PUBLIC-KEY-1-"
)

// 算法标识。
const (
	StanzaTypeX25519 = "X25519"
	wrapInfo         = "vaultstream v1 x25519 wrap"
	payloadInfo      = "vaultstream v1 payload key"
)

// Stanza 是 header 中的一条收件人密钥封装记录。
type Stanza struct {
	Type string
	Args []string
	Body []byte
}


文件 x25519.go
package vaultstream

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"

	"golang.org/x/crypto/chacha20poly1305"
	"golang.org/x/crypto/curve25519"
	"golang.org/x/crypto/hkdf"
)

// Recipient 是公开收件人：可把文件密钥封装成一组 stanza。
type Recipient interface {
	Wrap(fileKey []byte) ([]*Stanza, error)
	String() string
}

// Identity 是本机身份：尝试从 stanza 中解出文件密钥。
type Identity interface {
	Unwrap(stanzas []*Stanza) ([]byte, error)
	String() string
}

// X25519Recipient 是 X25519 公开收件人。
type X25519Recipient struct {
	pub [32]byte
}

// X25519Identity 是 X25519 本机身份（32 字节私钥标量）。
type X25519Identity struct {
	secret [32]byte
}

func clampScalar(b []byte) {
	b[0] &= 248
	b[31] &= 127
	b[31] |= 64
}

// GenerateX25519Identity 生成新的随机 X25519 身份。
func GenerateX25519Identity() (*X25519Identity, error) {
	var s [32]byte
	if _, err := io.ReadFull(rand.Reader, s[:]); err != nil {
		return nil, err
	}
	clampScalar(s[:])
	return &X25519Identity{secret: s}, nil
}

// NewX25519Identity 由 32 字节私钥标量构造身份（用于 SSH 导入等）。输入长度必须为 32。
func NewX25519Identity(secret []byte) (*X25519Identity, error) {
	if len(secret) != 32 {
		return nil, fmt.Errorf("%w: x25519 secret must be 32 bytes", ErrIdentity)
	}
	var s [32]byte
	copy(s[:], secret)
	clampScalar(s[:])
	return &X25519Identity{secret: s}, nil
}

// NewX25519Recipient 由 32 字节 X25519 公钥构造收件人（用于 SSH 导入等）。
func NewX25519Recipient(pub []byte) (*X25519Recipient, error) {
	if len(pub) != 32 {
		return nil, fmt.Errorf("%w: x25519 public key must be 32 bytes", ErrRecipient)
	}
	var r X25519Recipient
	copy(r.pub[:], pub)
	return &r, nil
}

// Recipient 返回该身份对应的公开收件人。
func (i *X25519Identity) Recipient() *X25519Recipient {
	pub, err := curve25519.X25519(i.secret[:], curve25519.Basepoint)
	if err != nil {
		// 仅当私钥无效时发生；New/Generate 已保证有效。
		panic("vaultstream: invalid x25519 secret: " + err.Error())
	}
	var r X25519Recipient
	copy(r.pub[:], pub)
	return &r
}

// String 返回私钥字符串。请勿记录到日志或标准错误。
func (i *X25519Identity) String() string {
	return SecretKeyPrefix + base64.RawURLEncoding.EncodeToString(i.secret[:])
}

// String 返回公开收件人字符串，可安全分发。
func (r *X25519Recipient) String() string {
	return PublicKeyPrefix + base64.RawURLEncoding.EncodeToString(r.pub[:])
}

// Wrap 用收件人公钥封装文件密钥，产生一条 X25519 stanza。
func (r *X25519Recipient) Wrap(fileKey []byte) ([]*Stanza, error) {
	if len(fileKey) != FileKeySize {
		return nil, fmt.Errorf("%w: file key must be %d bytes", ErrMalformed, FileKeySize)
	}
	var eph [32]byte
	if _, err := io.ReadFull(rand.Reader, eph[:]); err != nil {
		return nil, err
	}
	clampScalar(eph[:])
	ephPub, err := curve25519.X25519(eph[:], curve25519.Basepoint)
	if err != nil {
		return nil, err
	}
	shared, err := curve25519.X25519(eph[:], r.pub[:])
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrRecipient, err)
	}
	salt := make([]byte, 0, 64)
	salt = append(salt, ephPub...)
	salt = append(salt, r.pub[:]...)
	wrapKey := deriveKey(shared, salt, wrapInfo)
	aead, err := chacha20poly1305.New(wrapKey)
	if err != nil {
		return nil, err
	}
	body := aead.Seal(nil, make([]byte, aead.NonceSize()), fileKey, salt)
	return []*Stanza{{
		Type: StanzaTypeX25519,
		Args: []string{base64.RawStdEncoding.EncodeToString(ephPub)},
		Body: body,
	}}, nil
}

// Unwrap 尝试用本身份解开任意一条 X25519 stanza。
func (i *X25519Identity) Unwrap(stanzas []*Stanza) ([]byte, error) {
	for _, st := range stanzas {
		if st.Type != StanzaTypeX25519 || len(st.Args) != 1 {
			continue
		}
		ephPub, err := base64.RawStdEncoding.DecodeString(st.Args[0])
		if err != nil || len(ephPub) != 32 {
			continue
		}
		shared, err := curve25519.X25519(i.secret[:], ephPub)
		if err != nil {
			continue
		}
		pub := i.Recipient()
		salt := make([]byte, 0, 64)
		salt = append(salt, ephPub...)
		salt = append(salt, pub.pub[:]...)
		wrapKey := deriveKey(shared, salt, wrapInfo)
		aead, err := chacha20poly1305.New(wrapKey)
		if err != nil {
			continue
		}
		fileKey, err := aead.Open(nil, make([]byte, aead.NonceSize()), st.Body, salt)
		if err == nil && len(fileKey) == FileKeySize {
			return fileKey, nil
		}
	}
	return nil, ErrNoMatch
}

func deriveKey(secret, salt []byte, info string) []byte {
	r := hkdf.New(sha256.New, secret, salt, []byte(info))
	out := make([]byte, 32)
	if _, err := io.ReadFull(r, out); err != nil {
		panic("vaultstream: hkdf: " + err.Error()) // sha256 读取不会失败
	}
	return out
}

// ParseX25519Identity 解析私钥字符串。
func ParseX25519Identity(s string) (*X25519Identity, error) {
	b, err := decodeKey(s, SecretKeyPrefix)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrIdentity, err)
	}
	return NewX25519Identity(b)
}

// ParseX25519Recipient 解析公开收件人字符串。
func ParseX25519Recipient(s string) (*X25519Recipient, error) {
	b, err := decodeKey(s, PublicKeyPrefix)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrRecipient, err)
	}
	var r X25519Recipient
	copy(r.pub[:], b)
	return &r, nil
}

func decodeKey(s, prefix string) ([]byte, error) {
	if len(s) <= len(prefix) || s[:len(prefix)] != prefix {
		return nil, fmt.Errorf("missing prefix %q", prefi

文件 docs/FORMAT.md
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


## 架构师

2026-11-30T10:45:26.705Z  pi · opencode-go/deepseek-v4.1-flash

今天只算审查候选：`format.go`/`x25519.go` 已有容器常量与 X25519 封装实现，`armor`、CLI、库和文档也在树内，但冻结证据只证明 G1 独立编译通过，产品运行状态为 `incomplete`，19 个 X25519 正向互操作向量通过 0 个且全部 `exit=6`、实际输出为空哈希，因此不能宣称交付或测试通过。阻断反例是 `x25519`、`armor_crlf`、`stream_empty_payload`、`x25519_multiple_recipients` 等均以退出码 6 失败；尤其 `stream_empty_payload` 的期望哈希与空输出哈希相同，若验收只看 SHA256 就会假通过，必须同时观察退出码、输出文件存在性、实际 SHA256、标准错误不含私钥以及日志与候选树绑定。下一次可推翻本结论的验收条件是：在固定基线 `0c1a48f0be1fa1c3643a65efa6eb73b411cbf8a6`、候选树 `d55f09e4f895fabea7c1f20e940373d0df595f25` 上重跑全部 19 个向量且逐项 `exit=0` 且输出哈希匹配，并覆盖空文件、分块边界、多收件人和 armor 换行兼容；但当前允许修改仅 `format.go`、`x25519.go`、`docs/FORMAT.md`，若根因落在 `armor`/CLI 路径，则修改边界不足，必须先扩边界或明确不修，不能把局部编译通过当作复工依据。

## 验证工程师

2026-11-30T10:45:26.705Z  pi · opencode-go/deepseek-v4.1-flash

今天只能定性为“审查候选”，不能复工或宣称通过：冻结基线 `0c1a48f0…` 的 19 个正向互操作向量全部 `exit=6`、`actualSha256` 均为空哈希（`e3b0…`），产品运行状态为 `incomplete`，唯一成功仅是 G1 的 `go build/vet`。因此下一步应先定位 `exit=6` 的根因；若落在 `armor`/CLI/库路径，而允许修改仍只有 `format.go`、`x25519.go`、`docs/FORMAT.md`，则必须扩边界或明确“不修”，否则修复不可执行。可推翻结论的验收是：在同一基线/候选树上重跑 19 项逐项 `exit=0` 且输出哈希匹配，并额外核对 `stream_empty_payload` 不能仅凭哈希假通过（须同时有输出文件、`exit=0`、stderr 无私钥），再覆盖空文件、分块边界、多收件人与 armor 的 CRLF/无 EOL/外部空白。
