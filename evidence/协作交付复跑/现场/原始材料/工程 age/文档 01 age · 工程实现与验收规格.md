# armor 流式分块回归测试工程文档

## 1. 文档目的与依据

本文供接手工程师实现并验收 `armor/stream_chunks_test.go`。材料来源为：仓库中的 `armor/armor.go`、`armor/armor_test.go`、`README.md`，以及本次会议记录。下面严格区分：

- **已观察到的事实**：材料中直接出现的代码、接口、既有测试行为和会议结论。
- **本次计划**：需要新增的测试文件及其断言方式。
- **仍未知**：材料未给出、且没有执行验证的范围。

本文不声称已经创建文件、执行命令或运行测试。

## 2. 固定基线与改动边界

任务给出的固定基线为：

```text
b74dce4cdbe35b5e5f66c06d9612b72f89028758
```

### 2.1 应修改的文件

| 文件 | 动作 | 说明 |
|---|---|---|
| `armor/stream_chunks_test.go` | 新增 | 唯一允许新增/修改的文件 |
| `armor/armor.go` | 保持不变 | 生产代码不得改动 |
| `armor/armor_test.go` | 保持不变 | 既有测试不得改动或删除 |
| `internal/format` 相关文件 | 保持不变 | 生产实现依赖，不应为测试改动 |

测试文件必须使用外部测试包：

```go
package armor_test
```

并只通过公开接口测试：

- `armor.NewWriter`
- `armor.NewReader`
- `armor.Header`
- `armor.Footer`

不得为了测试而导入或访问 `filippo.io/age/internal/format`，不得访问 `armoredWriter`、`armoredReader`、`format.WrappedBase64Encoder` 等未导出实现。标准库可使用 `bytes`、`encoding/base64`、`io`、`strings`、`testing`。

> 说明：既有 `armor/armor_test.go` 中确实导入了 `filippo.io/age/internal/format`，但本次会议要求新测试只使用公共 API。因此新文件不沿用该做法。

## 3. 调用链

### 3.1 Writer 路径

材料中 `armor.NewWriter` 的实际行为：

```go
func NewWriter(dst io.Writer) io.WriteCloser {
    return &armoredWriter{
        dst:     dst,
        encoder: format.NewWrappedBase64Encoder(base64.StdEncoding, dst),
    }
}
```

调用链：

```text
测试
  -> armor.NewWriter(&bytes.Buffer{})
  -> w.Write(chunk)
       -> armoredWriter.Write
       -> 首次写入时 writeHeader，向 dst 写 Header+"\n"
       -> format.WrappedBase64Encoder.Write
       -> 以 base64.StdEncoding 编码，并按 64 列换行
  -> w.Close()
       -> armoredWriter.Close
       -> writeHeader（若尚未开始）
       -> encoder.Close() 刷出剩余 Base64
       -> 若 LastLineIsEmpty() 为 false，先写 "\n"
       -> 写 Footer+"\n"
```

因此测试可以只通过 `w.Write` 和 `w.Close` 得到完整封装文本，然后用标准 Base64 独立核对。

### 3.2 Reader 路径

材料中 `armor.NewReader` 的实际行为：

```go
func NewReader(r io.Reader) io.Reader {
    return &armoredReader{r: bufio.NewReader(r)}
}
```

调用链：

```text
测试
  -> armor.NewReader(bytes.NewReader(armored))
  -> io.ReadAll(reader)
       -> armoredReader.Read
       -> 跳过前导空白，读取并校验 Header
       -> 读取数据行
       -> 校验行宽不超过 64 列、无 \n/\r
       -> base64.StdEncoding.Strict().Decode 解码
       -> 若本行解码结果少于 format.BytesPerLine，则下一行必须是 Footer
       -> drainTrailing 校验尾随内容
```

正常路径下，测试用 `io.ReadAll` 读取全部明文字节，并与写入前明文逐字节比较。

### 3.3 独立证据链

会议明确要求不能只做 writer 与 reader 的往返，否则两边共同错误可能相互抵消。测试必须：

1. 保留 writer 输出的完整封装字节；
2. 用标准库 `encoding/base64` 独立解码封装体中的数据行；
3. 独立断言解码结果等于明文；
4. 独立断言数据行宽符合 64 列规则；
5. 再用 `armor.NewReader` 做一次往返核对。

## 4. 接口契约

### 4.1 公开 API

```go
func NewWriter(dst io.Writer) io.WriteCloser
func NewReader(r io.Reader) io.Reader

const Header = "-----BEGIN AGE ENCRYPTED FILE-----"
const Footer = "-----END AGE ENCRYPTED FILE-----"
```

### 4.2 Writer 契约

根据材料中的实现，可在测试中依赖以下正常路径行为：

- `Write` 首次调用或 `Close` 首次触发时写出 `Header+"\n"`。
- `Close` 写出 `Footer+"\n"`。
- 输出使用标准 Base64 编码。
- 数据行最多 64 列。
- 空输入时，`Close` 后输出为：

```text
-----BEGIN AGE ENCRYPTED FILE-----
-----END AGE ENCRYPTED FILE-----
```

即精确等于：

```go
armor.Header + "\n" + armor.Footer + "\n"
```

这与既有 `TestWriterLifecycle/CloseWithoutWrite` 的断言一致。

- 数据行结束后，若编码器最后一行非空，`Close` 会先补一个换行再写 Footer；若最后一行是空行，则直接写 Footer。因此正常数据输出中 Footer 前不会缺少换行。

### 4.3 Reader 契约

正常路径下：

- 第一行必须是 `armor.Header`。
- 最后一行必须是 `armor.Footer`。
- 数据行不能超过 64 列。
- 数据按严格标准 Base64 解码。
- 若某数据行解码结果小于 `format.BytesPerLine`，则下一行必须是 Footer。
- 空输入读取应得到零字节内容和 `io.EOF` 处理后的正常 `io.ReadAll` 结果。
- 正常数据不应返回 `*armor.Error`。

本次测试只覆盖正常往返和结构断言，不重复既有 Fuzz/错误路径测试。

## 5. 测试设计

### 5.1 测试入口

计划新增：

```go
func TestStreamChunks(t *testing.T)
```

并包含至少以下子测试，便于用 `-run 'TestStreamChunks'` 验证：

```text
TestStreamChunks/Empty
TestStreamChunks/ExactlyOneLine
TestStreamChunks/CrossesOneLine
TestStreamChunks/SplitWrites
TestStreamChunks/SplitAtLineBoundary
```

### 5.2 行宽常量

会议和 `armor.go` 使用 64 列规则。标准 Base64 中 4 个字符表示 3 字节，因此：

```text
每行最多 64 个 Base64 字符
64 / 4 * 3 = 48 字节
```

测试中可定义：

```go
const columnsPerLine = 64
const bytesPerLine = columnsPerLine / 4 * 3 // 48
```

> 材料展示了 `format.ColumnsPerLine` 和 `format.BytesPerLine` 的引用，但没有展示它们的字面值。以上 48 是由 64 列 Base64 规则推导，不应表述为已从 `format` 包读取常量。

### 5.3 用例一：空输入

输入：

```go
plain := []byte(nil)
```

过程：

```go
buf := &bytes.Buffer{}
w := armor.NewWriter(buf)
if err := w.Close(); err != nil { ... }
```

预期输出精确为：

```go
armor.Header + "\n" + armor.Footer + "\n"
```

即：

```text
-----BEGIN AGE ENCRYPTED FILE-----
-----END AGE ENCRYPTED FILE-----
```

同时：

```go
got, err := io.ReadAll(armor.NewReader(bytes.NewReader(buf.Bytes())))
```

预期 `err == nil` 且 `len(got) == 0`。

独立结构断言：解析出的数据行数量必须为 0，不能出现空数据行、额外空行或额外内容。

### 5.4 用例二：恰好对齐一行

选择 48 字节明文：

```go
plain := bytes.Repeat([]byte{0x00}, 48)
```

预期封装体数据部分恰好 1 行，且该行长度为 64：

```text
-----BEGIN AGE ENCRYPTED FILE-----
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
-----END AGE ENCRYPTED FILE-----
```

其中 48 个 `0x00` 的标准 Base64 是 64 个 `A`。

断言：

- 数据行数 == 1；
- 该行长度 == 64；
- 标准 Base64 解码结果与 `plain` 逐字节相等；
- `io.ReadAll(armor.NewReader(...))` 结果与 `plain` 逐字节相等。

### 5.5 用例三：跨一行

选择 49 字节明文：

```go
plain := append(bytes.Repeat([]byte{0x00}, 48), 0x01)
```

预期数据部分两行：

```text
-----BEGIN AGE ENCRYPTED FILE-----
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AQ==
-----END AGE ENCRYPTED FILE-----
```

第一行 64 列，第二行 4 列。

断言：

- 数据行数 == 2；
- 第一行长度 == 64；
- 最后一行为非空且长度 <= 64（本例预期为 4）；
- 标准 Base64 解码结果等于明文；
- 公共 reader 往返结果等于明文。

### 5.6 用例四：同一数据拆成不同大小的多次写入

同一份明文至少用三种写入方式：

```text
一次性写入：       [100]
分块方案 A：       [47, 53]
分块方案 B：       [1, 7, 13, 29, 50]
```

以上长度和均为 100。另建议覆盖恰好跨 48 字节边界的情况，例如：

```text
明文 49 字节，分块 [47, 2]
明文 96 字节，分块 [48, 48]
明文 96 字节，分块 [47, 49]
```

每个方案都必须：

1. 新建独立的 `bytes.Buffer` 和 `armor.NewWriter`；
2. 按分块顺序调用 `Write`，每块检查返回错误；
3. 调用 `Close`；
4. 对封装体执行独立 Base64 解码和行宽断言；
5. 用 `armor.NewReader` 往返核对完整字节。

计划中的加强断言：同一明文的不同分块方案，其 writer 输出的完整封装字节应逐字节相等。这个断言能直接暴露分块边界处理错误；它不是会议中替代两条证据链的条件，而是额外边界证据。

### 5.7 建议的辅助函数

```go
func testStreamChunks(t *testing.T, plain []byte, chunks []int)
func checkArmoredBytes(t *testing.T, armored, plain []byte)
```

`testStreamChunks` 负责：

- 创建 writer；
- 按 `chunks` 写入；空输入不调用 `Write`；
- `Close`；
- 调用 `checkArmoredBytes`；
- 调用 `io.ReadAll(armor.NewReader(...))` 并比较往返结果。

`checkArmoredBytes` 负责独立结构断言，核心逻辑如下：

```go
func checkArmoredBytes(t *testing.T, armored, plain []byte) {
    t.Helper()

    s := string(armored)
    if !strings.HasSuffix(s, "\n") {
        t.Fatalf("armored output does not end with newline: %q", s)
    }

    lines := strings.Split(strings.TrimSuffix(s, "\n"), "\n")
    if len(lines) < 2 {
        t.Fatalf("armored output has %d lines, want at least 2", len(lines))
    }
    if lines[0] != armor.Header {
        t.Fatalf("first line = %q, want %q", lines[0], armor.Header)
    }
    if lines[len(lines)-1] != armor.Footer {
        t.Fatalf("last line = %q, want %q", lines[len(lines)-1], armor.Footer)
    }

    dataLines := lines[1 : len(lines)-1]

    for i, line := range dataLines {
        if len(line) > columnsPerLine {
            t.Fatalf("data line %d has %d columns, want <= %d", i, len(line), columnsPerLine)
        }
        if i != len(dataLines)-1 && len(line) != columnsPerLine {
            t.Fatalf("non-final data line %d has %d columns, want %d", i, len(line), columnsPerLine)
        }
        if len(line) == 0 {
            t.Fatalf("empty data line at index %d", i)
        }
    }

    decoded, err := base64.StdEncoding.Strict().DecodeString(strings.Join(dataLines, ""))
    if err != nil {
        t.Fatalf("standard base64 decode failed: %v", err)
    }
    if !bytes.Equal(decoded, plain) {
        t.Fatalf("base64-decoded content does not match plaintext")
    }

    if len(plain) == 0 && len(dataLines) != 0 {
        t.Fatalf("empty plaintext produced %d data lines, want 0", len(dataLines))
    }
}
```

说明：空输入时 `dataLines` 为空，`strings.Join` 得到空字符串，标准 Base64 解码得到空字节；这符合空输入预期。

### 5.8 具体输入输出示例汇总

| 用例 | 明文 | 预期数据行宽 | 预期读取结果 |
|---|---|---|---|
| 空输入 | `nil` | 无数据行 | 零字节，无错误 |
| 恰好一行 | 48 个 `0x00` | 1 行 × 64 列 | 48 个 `0x00` |
| 跨一行 | 48 个 `0x00` + `0x01` | 64 列 + 4 列 | 原 49 字节 |
| 分块 100 字节 | 100 字节固定数据 | 64 列 + 64 列 + 8 列 | 原 100 字节 |

100 字节全零时，按 Base64 规则总长度为 136 列，可分为 64、64、8 三行；测试不需要依赖具体字符内容，只需要标准 Base64 解码等于明文。

## 6. 逐项验收与失败条件

### 验收项 A：文件与包边界

通过条件：

- 新增文件仅为 `armor/stream_chunks_test.go`；
- 包名为 `armor_test`；
- 只导入公共 API 所需包；
- 不导入 `filippo.io/age/internal/format`；
- 不访问未导出标识符；
- `armor/armor.go`、`armor/armor_test.go` 无修改。

失败条件：

- 改动生产代码或既有测试；
- 测试包写成 `armor` 并直接访问内部结构；
- 依赖 `internal/format` 的常量或未导出函数；
- 新增文件之外出现 diff。

### 验收项 B：空输入精确断言

通过条件：

- `Close` 后输出精确等于 `armor.Header+"\n"+armor.Footer+"\n"`；
- 解析后不存在数据行；
- `io.ReadAll(armor.NewReader(...))` 返回零字节且无错误。

失败条件：

- 输出多出空行或数据行；
- 输出不是精确的头尾两行；
- 将空输入只做“读取不报错”检查，而没有断言无数据行；
- 读取结果非空。

### 验收项 C：恰好一行

通过条件：

- 48 字节明文产生且仅产生 1 行数据；
- 该行长度精确为 64；
- 标准 Base64 解码等于明文；
- 公共 Reader 往返等于明文。

失败条件：

- 数据行数不是 1；
- 行宽不是 64；
- 只有往返比较，没有独立 Base64 解码；
- 独立解码失败或内容不等。

### 验收项 D：跨一行

通过条件：

- 49 字节明文产生 2 行数据；
- 第一行 64 列；
- 第二行非空且不超过 64 列；
- 标准 Base64 解码等于明文；
- 公共 Reader 往返等于明文。

失败条件：

- 行数不是 2；
- 第一行不是 64 列；
- 第二行为空或超过 64 列；
- 没有覆盖跨行边界。

### 验收项 E：分块写入

通过条件：

- 对同一明文覆盖至少三种不同写入方式；
- 至少覆盖一次性写入、跨 48 字节边界的分块、多块小分块；
- 每种方式都执行独立 Base64 断言和公共 Reader 往返；
- 建议额外断言不同分块方式的完整输出字节相等。

失败条件：

- 只测一次性 `Write`；
- 分块方案长度和不等于明文长度；
- 某一分块方案未做独立 Base64 解码；
- 分块写入后未 `Close` 就读取；
- 用同一个 writer/reader 的错误结果互相掩盖。

### 验收项 F：独立证据链

通过条件：

- 从 writer 输出的原始封装体提取数据行；
- 使用标准库 `encoding/base64` 独立解码；
- 独立断言解码内容等于明文；
- 独立断言行宽规则；
- 再执行公共 Reader 往返。

失败条件：

- 只比较“写入前明文”和“Reader 输出”，没有独立解码；
- 用 Reader 的输出作为 Base64 解码输入，形成同源循环；
- 仅检查 `pem.Decode` 或内部编码器，而不检查 64 列行宽；
- 将测试失败信息写成无法定位行号/用例的笼统错误。

### 验收项 G：测试确实被执行

通过条件：

```bash
go test -short -count=1 -run 'TestStreamChunks' -v ./armor/
```

输出中应出现 `TestStreamChunks` 及其子测试，并显示 `PASS`。

失败条件：

- `-run` 表达式没有匹配到新测试，却只看退出码为 0；
- 新测试因构建标签、包名或函数名错误未编译进测试二进制；
- 测试被 `t.Skip` 跳过；
- 只运行全仓库命令而没有确认新测试被执行。

### 验收项 H：基线验收命令

通过条件：

```bash
go test -short -count=1 ./...
```

通过，且前一项已确认 `TestStreamChunks` 实际执行。

失败条件：

- 全仓库命令失败；
- 新测试编译失败；
- 因修改既有文件导致既有测试行为变化；
- 没有先确认新测试执行就宣称通过。

### 验收项 I：基线与 diff 审阅

计划核对步骤：

```bash
git rev-parse HEAD
git status --short
git diff --stat
```

预期：

- `git rev-parse HEAD` 等于任务给出的固定基线 `b74dce4cdbe35b5e5f66c06d9612b72f89028758`；
- diff 仅包含新增的 `armor/stream_chunks_test.go`；
- 不包含 `armor/armor.go`、`armor/armor_test.go` 或 `internal/format` 的改动。

失败条件：

- HEAD 不是给定基线且未说明；
- diff 出现非新增测试文件的改动；
- 修改了既有测试来“配合”新测试。

> 以上是复核计划；材料未显示这些命令已经执行，因此不宣称当前工作树状态或测试结果已经通过。

## 7. 仍未知的范围

以下内容材料未给出，或未经过执行验证，接手工程师不应自行当作已知事实：

1. **`format.BytesPerLine` 和 `format.ColumnsPerLine` 的字面值**：材料展示了它们被引用，但没有展示定义。本文的 48 字节和 64 列来自 Base64 行宽规则推导；测试不导入 `internal/format`。
2. **新文件是否需要 `//go:build go1.18`**：既有 `armor_test.go` 有该构建标签，但材料未说明模块的最低 Go 版本或新文件是否应添加相同标签。计划默认不添加额外构建标签，除非实际构建环境要求。
3. **当前工作树是否干净、HEAD 是否等于固定基线**：需要实际执行 `git rev-parse HEAD` 和 `git status` 确认。
4. **`go test -short -count=1 ./...` 当前是否通过**：材料没有执行记录，本文不宣称通过。
5. **分块覆盖是否足以证明所有边界**：测试是抽样覆盖，不是对任意分块组合的穷举。会议要求的 47/48 边界、48 的整数倍和多种分块方案应覆盖，但不能表述为形式化证明。
6. **Reader 的错误路径、CRLF、尾随空白上限、Fuzz 行为**：这些属于既有测试和 Fuzz 范围，本次只聚焦正常流式往返和封装结构，不新增协议级错误测试。
7. **是否允许并发写/并发读**：材料没有相关契约，本次不测试并发场景。
8. **具体明文数据内容**：除空输入、48 字节和 49 字节示例外，100 字节等用例的数据内容可由实现选择固定字节；本文只规定长度类别和断言目标，不规定必须使用随机数据。

## 8. 交接摘要

接手工程师应只新增 `armor/stream_chunks_test.go`，使用 `package armor_test`，通过 `armor.NewWriter`、`armor.NewReader`、`armor.Header`、`armor.Footer` 完成：

- 空输入的精确头尾断言与零数据行断言；
- 48 字节恰好一行的 64 列断言；
- 49 字节跨行的 64 列 + 末行断言；
- 同一明文多种分块写入的往返断言；
- 从 writer 原始输出出发的标准 Base64 独立解码断言和行宽断言。

验收时先运行 `go test -short -count=1 -run 'TestStreamChunks' -v ./armor/` 确认新测试执行，再运行 `go test -short -count=1 ./...`，并审阅 diff 只包含新增测试文件。只有这些步骤实际完成后，才能给出“通过”结论。