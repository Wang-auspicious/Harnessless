# `armor` 流式分块回归测试工程文档

## 1. 状态与范围摘要

### 1.1 已观察到的事实（来自仓库材料）

- 仓库存在以下文件：
  - `armor/armor.go`
  - `armor/armor_test.go`
  - `README.md`
- `armor/armor.go` 中公开的包路径为 `filippo.io/age/armor`，公开符号包括：
  - `const Header = "-----BEGIN AGE ENCRYPTED FILE-----"`
  - `const Footer = "-----END AGE ENCRYPTED FILE-----"`
  - `func NewWriter(dst io.Writer) io.WriteCloser`
  - `func NewReader(r io.Reader) io.Reader`
  - `type Error struct{ err error }`，其 `Error()` 返回 `"invalid armor: " + err.Error()`，并实现 `Unwrap()`
- 包注释声明该格式为 PEM、类型为 `"AGE ENCRYPTED FILE"`、64 字符列宽、无头部字段、严格 Base64 解码。
- `armor/armor_test.go` 是外部测试包 `armor_test`，其中已经定义并使用：
  - `ExampleNewWriter`
  - `ExampleNewReader`
  - `privateKey`
  - `TestArmor`
  - `TestWriterLifecycle`
  - `testArmor`
  - `FuzzMalleability`
- `armor/armor_test.go` 的 `TestWriterLifecycle/CloseWithoutWrite` 已经断言空输入经 `armor.NewWriter` 写入并 `Close` 后，输出恰为：

  ```text
  -----BEGIN AGE ENCRYPTED FILE-----
  -----END AGE ENCRYPTED FILE-----
  ```

  即 `armor.Header + "\n" + armor.Footer + "\n"`。
- 既有 `testArmor` 已使用 `encoding/pem` 对封装输出做整体校验，并做 writer→reader 往返；其 `FullLine` 用例使用 `10*format.BytesPerLine`，说明内部存在“每行明文字节数”的概念，但本任务不允许在新增测试中导入 `internal/format`。
- 任务给定固定基线为：

  ```text
  b74dce4cdbe35b5e5f66c06d9612b72f89028758
  ```

### 1.2 计划中的改动（尚未观察到交付）

- 计划仅新增一个文件：

  ```text
  armor/stream_chunks_test.go
  ```

- 包名计划为 `armor_test`，即外部测试包，只通过公开导入路径 `filippo.io/age/armor` 使用 `armor.NewWriter`、`armor.NewReader` 和公开常量。
- 计划不导入 `filippo.io/age/internal/format`。
- 计划不复用、不重命名、也不重新定义既有 `armor_test.go` 中的标识符，例如 `testArmor`、`privateKey`、`ExampleNewWriter` 等。
- 计划不改动任何生产代码，不改动既有测试，不改动其他文件。
- 当前尚未观察到 `armor/stream_chunks_test.go` 的实际内容，也尚未观察到该改动上的 `go test` 运行结果。
- 当前复核状态应记录为：**待验证**。在固定基线上跑绿并通过变异检查之前，不得记录为“已通过”。

---

## 2. 调用链与数据流

### 2.1 写入路径

计划中的测试调用链为：

```go
buf := &bytes.Buffer{}
w := armor.NewWriter(buf)
_, err := w.Write(chunk)
err = w.Close()
```

对应生产代码调用链：

```text
armor.NewWriter(dst)
  -> &armoredWriter{
         dst: dst,
         encoder: format.NewWrappedBase64Encoder(base64.StdEncoding, dst),
     }

armoredWriter.Write(p)
  -> 检查 closed
  -> writeHeader()
       -> 若未 started，向 dst 写 Header+"\n"
  -> encoder.Write(p)
       -> 由内部 WrappedBase64Encoder 负责按行输出 Base64

armoredWriter.Close()
  -> 检查 closed，并置 closed=true
  -> writeHeader()
  -> encoder.Close()
  -> 若 encoder.LastLineIsEmpty() 为 false，则在 Footer 前补一个 "\n"
  -> 向 dst 写 Footer+"\n"
```

关键事实：

- `armor.NewWriter` 返回 `io.WriteCloser`，不是具体类型。
- Header 是惰性写入的：首次 `Write` 或第一次有效 `Close` 时才写。
- `Close` 重复调用会返回错误；`Write` 在 `Close` 后调用也会返回错误。
- Footer 前是否出现一个空行，由 `encoder.LastLineIsEmpty()` 决定。该方法的实现和精确条件不在提供的材料中。

### 2.2 读取路径

计划中的测试调用链为：

```go
r := armor.NewReader(bytes.NewReader(armored))
out, err := io.ReadAll(r)
```

对应生产代码调用链：

```text
armor.NewReader(r)
  -> &armoredReader{r: bufio.NewReader(r)}

armoredReader.Read(p)
  -> 优先返回 unread 缓冲
  -> 若有 err 则返回 err
  -> 读取并校验 Header
       - 忽略前导空白行，累计空白超过 1024 字节报错
       - 第一行非空内容必须等于 Header
  -> 读取第一行数据
       - 若直接是 Footer，则调用 drainTrailing() 并结束
       - 空行报错
       - 行长度超过 64 报错
       - 行内出现 "\n" 或 "\r" 报错
  -> base64.StdEncoding.Strict().Decode(r.unread, line)
  -> 若解码字节数小于每行明文字节数，则下一行必须是 Footer
  -> 结束阶段 drainTrailing()
       - 后续最多读取 1024 字节，必须全为空白
       - 否则报 "trailing data after armored file"
       - 超过 1024 字节空白报 "too much trailing whitespace"
```

关键事实：

- `armor.NewReader` 返回 `io.Reader`，不是 `io.ReadCloser`。
- 读取器对空白和尾随数据有明确约束。
- 解码使用 `base64.StdEncoding.Strict()`。
- 错误通常包装为 `*armor.Error`，但 `io.EOF` 不包装。
- 读取器内部引用 `format.BytesPerLine` 和 `format.ColumnsPerLine`，但这两个常量的具体定义未在材料中给出。包注释给出“64 character columns”，会议确认测试中按“64 列、每行 48 字节”就地计算，不导入内部包。

---

## 3. 接口契约

### 3.1 `armor.NewWriter`

```go
func NewWriter(dst io.Writer) io.WriteCloser
```

契约与测试关注点：

- 输入：任意 `io.Writer`，测试中使用 `*bytes.Buffer`。
- 输出：`io.WriteCloser`。
- `Write(p []byte) (int, error)`：
  - 首次调用时写出 Header。
  - 正常路径返回写入长度；测试应检查 `n == len(p)` 且 `err == nil`。
  - `Close` 后调用返回 `0, error`。
- `Close() error`：
  - 首次 `Close` 正常结束封装。
  - 重复 `Close` 返回错误。
  - 空输入 `Close` 后输出必须精确等于：

    ```go
    armor.Header + "\n" + armor.Footer + "\n"
    ```

- 分多次 `Write` 与一次 `Write` 在明文层面必须等价；输出封装的具体换行位置由内部编码器决定，测试不应假设内部缓冲边界，而应以“逐行解析 + 往返”验证。

### 3.2 `armor.NewReader`

```go
func NewReader(r io.Reader) io.Reader
```

契约与测试关注点：

- 输入：任意 `io.Reader`，测试中使用 `bytes.NewReader(armored)`。
- 输出：`io.Reader`。
- 对合法封装，`io.ReadAll` 应返回原始明文字节，`err == nil`。
- 对空输入封装 `Header+"\n"+Footer+"\n"`，按代码逻辑预期 `io.ReadAll` 返回 0 字节且 `err == nil`；测试至少应断言读取结果长度为 0、字节内容与空明文一致。
- 读取器不是 `io.Closer`，测试不得调用 `Close`。
- 若发生错误，按材料中的实现，通常应为 `*armor.Error`；本任务的需求集中在合法输入往返与封装结构校验，不要求扩展非法输入错误矩阵。

### 3.3 封装格式契约

- 起始行：

  ```text
  -----BEGIN AGE ENCRYPTED FILE-----
  ```

- 数据行为 Base64 文本，每行最多 64 个字符。
- 按 Base64 的 4:3 比例，每行完整数据对应 48 字节明文：

  ```text
  64 / 4 * 3 = 48
  ```

- 末行可以短于 64 字符。
- 结束行：

  ```text
  -----END AGE ENCRYPTED FILE-----
  ```

- 根据 `armorWriter.Close()` 的逻辑，Footer 前可能存在一个空行；是否存在取决于 `encoder.LastLineIsEmpty()`，材料未给出其精确条件。因此测试解析封装内容时，应允许并忽略数据行之间的空行，而不是对整段文本做一次性 Base64 解码。

---

## 4. 测试设计：逐项验收

新增文件计划只放在：

```text
armor/stream_chunks_test.go
```

包名：

```go
package armor_test
```

导入建议限定为：

```go
import (
    "bytes"
    "encoding/base64"
    "io"
    "strings"
    "testing"

    "filippo.io/age/armor"
)
```

不得导入：

```go
"filippo.io/age/internal/format"
```

### 4.1 空输入

测试目标：

- 调用 `armor.NewWriter`，不写任何数据，直接 `Close`。
- 显式断言输出恰为：

  ```go
  want := armor.Header + "\n" + armor.Footer + "\n"
  ```

- 再用 `armor.NewReader` 读取同一输出，断言读取结果为空且无错误。

失败条件：

- 输出多出或缺少任何字节，包括多一个空行。
- 输出使用 `armor.Header`、`armor.Footer` 之外的字面量导致与公开常量不一致。
- 空输入读取返回非空内容或错误。

说明：

- 只做 writer→reader 往返对空输入会产生“自洽式假通过”：即使写入器和读取器同时偏离公开格式，也可能互相接受。因此必须显式断言精确输出字节。
- 既有 `TestWriterLifecycle/CloseWithoutWrite` 已覆盖该输出；新增测试仍按会议约定保留独立断言，用于回归和变异检查。

### 4.2 恰好对齐一行

测试目标：

- 输入明文长度取 48 字节。
- 单次 `Write` 全部字节，`Close`，再读取往返。
- 解析封装内容时：
  - 按行拆分；
  - 跳过 Header、Footer 和空行；
  - 除末行外每行长度必须恰为 64；
  - 末行长度为 64；
  - 数据行数为 1；
  - 逐行独立 Base64 解码后合并，必须等于原始 48 字节。

输入输出示例：

- 输入 48 个 `0x00` 字节。
- 该明文对应的一行 Base64 为 64 个字符 `'A'`：

  ```text
  AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
  ```

  长度为 64。
- 封装整体在结构上应包含 Header 行、该数据行、Footer 行；Footer 前是否有一个空行由 `LastLineIsEmpty()` 决定，测试解析时应容忍空行。

失败条件：

- 数据行长度不是 64。
- 数据行数不是 1。
- 逐行解码结果不是原始 48 字节。
- 往返读取结果不等于原始 48 字节。
- 对整段包含换行的文本一次性 Base64 解码后比较通过，但行宽断言缺失或错误。

### 4.3 跨一行

测试目标：

- 分别取 49 字节和 95 字节。
- 每例单次 `Write`、`Close`、读取往返。
- 逐行独立 Base64 解码并比对。
- 断言数据行数：

  ```text
  49 字节 -> ceil(49/48) = 2 行
  95 字节 -> ceil(95/48) = 2 行
  ```

- 断言除末行外每行长度为 64，末行长度合法且解码后字节数与剩余明文字节一致：
  - 49 字节：第一行 64 字符，末行 4 字符，解码为 1 字节。
  - 95 字节：第一行 64 字符，末行 Base64 解码为 47 字节。

失败条件：

- 行数不是 2。
- 第一行长度不是 64。
- 末行 Base64 解码结果与预期剩余字节数不符。
- 往返结果不完全等于原始明文。
- 测试假设 Footer 前一定有或一定没有空行，导致对合法输出误报失败。

### 4.4 同一数据拆成不同大小的多次写入

测试目标：

- 使用 611 字节明文，按会议约定拆分为多次 `Write`，例如：

  ```text
  1、47、48、49、剩余 466 字节
  ```

  校验总和：

  ```text
  1 + 47 + 48 + 49 + 466 = 611
  ```

- 每个分块写入后检查 `n == len(chunk)` 且 `err == nil`。
- 完整调用 `Close`。
- 对封装输出执行逐行独立 Base64 解码并与原始 611 字节比对。
- 使用 `armor.NewReader` 做全字节往返比对。
- 数据行数期望：

  ```text
  ceil(611/48) = 13 行
  ```

  其中前 12 行为完整行，末行承载剩余字节。

失败条件：

- 任一 `Write` 返回短写或错误。
- 未调用 `Close` 或 `Close` 返回错误。
- 任一行的 Base64 解码结果顺序错误或内容错误。
- 非末行长度不是 64。
- 行数不是 13。
- 往返读取结果不等于原始 611 字节。
- 测试只做往返而不检查封装结构，导致写入器和读取器共同偏离格式时仍通过。

### 4.5 逐行解码规则（所有非空用例统一）

新增测试内部应有唯一命名的辅助函数，例如：

```go
func decodeArmorDataLines(t *testing.T, armored []byte) []byte
func checkArmorLineLayout(t *testing.T, armored []byte, plainLen int)
```

具体名称由实现者确定，但必须避免与既有 `armor_test.go` 中任何标识符重名。建议全部使用 `streamChunks` 前缀或等价唯一前缀。

逐行处理规则：

1. 将封装输出按 `\n` 拆分。
2. 去除首尾 Header 和 Footer。
3. 忽略空行。
4. 对每个数据行：
   - 使用 `base64.StdEncoding` 或 `base64.StdEncoding.Strict()` 做独立解码。
   - 不将多行拼接后再一次性解码。
5. 断言：
   - 数据行数等于 `ceil(plainLen/48)`，空输入为 0。
   - 除末行外，每行长度为 64。
   - 末行长度符合 Base64 合法长度，且解码后的字节数等于 `plainLen - 48*(行数-1)`。
   - 非末行不应出现 Base64 填充字符 `=`，因为 48 字节整除 3，完整行为 64 个无填充 Base64 字符。
6. 合并所有行解码结果，必须逐字节等于原始明文。

失败条件：

- 对整段封装文本做一次性 Base64 解码。
- 未检查行宽。
- 未检查行数。
- 未检查末行解码长度。
- 只做“写后再读”的往返比较。

---

## 5. 应修改与应保留的文件

### 5.1 允许修改

```text
armor/stream_chunks_test.go
```

仅新增该文件。

### 5.2 必须保持原样

```text
armor/armor.go
armor/armor_test.go
```

以及仓库中其他所有文件。特别是：

- 不得修改 `armoredWriter`、`armoredReader`、`NewWriter`、`NewReader` 等生产实现。
- 不得修改既有 `testArmor`、`TestWriterLifecycle`、`ExampleNewWriter`、`ExampleNewReader`、`FuzzMalleability`。
- 不得将既有测试中的标识符重命名后复用。
- 不得导入 `filippo.io/age/internal/format`。
- 不得新增对 `encoding/pem` 的依赖来替代逐行 Base64 校验；需求指定使用标准 Base64 解码核对封装内容和数据行宽。

### 5.3 命名冲突注意事项

由于新文件与 `armor/armor_test.go` 同属 `armor_test` 包，以下标识符已经存在，不能再次定义：

- `privateKey`
- `testArmor`
- `ExampleNewWriter`
- `ExampleNewReader`
- `TestArmor`
- `TestWriterLifecycle`
- `FuzzMalleability`

新增测试函数和辅助函数应使用唯一名称，例如：

```text
TestStreamChunksEmptyInput
TestStreamChunksAlignedLine
TestStreamChunksCrossLine
TestStreamChunksSplitWrites
decodeStreamChunksArmorLines
checkStreamChunksLineLayout
```

这些名称是建议，是否采用由实现者决定，但必须保证编译期无重名。

---

## 6. 验收项与失败条件

### 6.1 验收命令

固定基线：

```text
b74dce4cdbe35b5e5f66c06d9612b72f89028758
```

验收命令：

```bash
go test -short -count=1 ./...
```

建议的局部复验命令：

```bash
go test -short -count=1 ./armor/
go test -short -count=1 -run 'TestStreamChunks' -v ./armor/
```

说明：

- 上述命令是复验计划，当前材料未显示已经执行。
- 只有在固定基线上执行并通过，才能记录“测试通过”。
- 当前状态为“待验证”。

### 6.2 逐项验收

| 编号 | 验收项 | 通过条件 | 失败条件 |
|---|---|---|---|
| A1 | 文件边界 | 仅新增 `armor/stream_chunks_test.go` | 修改了 `armor.go`、`armor_test.go` 或其他文件 |
| A2 | 包边界 | 新文件为 `package armor_test`，只使用公开接口 | 导入 `internal/format` 或访问非公开实现 |
| A3 | 命名冲突 | 新文件与既有 `armor_test` 标识符无重名，编译通过 | 重复定义 `testArmor`、`privateKey` 等 |
| A4 | 空输入精确输出 | 输出字节恰为 `armor.Header+"\n"+armor.Footer+"\n"` | 多/少任何字节，包括多一个空行 |
| A5 | 空输入往返 | 读取结果为空且无错误 | 返回非空内容或错误 |
| A6 | 48 字节对齐 | 1 个数据行，行宽 64，逐行解码等于原始 48 字节，往返一致 | 行宽、行数、解码内容或往返任一不符 |
| A7 | 49 字节跨行 | 2 个数据行，首行 64 字符，末行解码 1 字节，往返一致 | 行数、行宽、末行长度或内容不符 |
| A8 | 95 字节跨行 | 2 个数据行，首行 64 字符，末行解码 47 字节，往返一致 | 行数、行宽、末行长度或内容不符 |
| A9 | 611 字节分写 | 按 1/47/48/49/466 多次写入后 `Close`，13 个数据行，逐行解码与往返均等于原始 611 字节 | 任一分块短写、行数/行宽/内容不符或往返失败 |
| A10 | 不整段解码 | 测试按行独立 Base64 解码 | 对含换行的整段文本一次性解码 |
| A11 | 全仓库测试 | `go test -short -count=1 ./...` 全绿 | 任一包失败 |
| A12 | 变异检查 | 故意把行宽断言改为 65 或删除空输入精确字节断言后，新增测试应失败 | 变异后测试仍通过，说明测试无效 |

### 6.3 变异检查计划

以下为计划中的有效性检查，当前未执行：

1. 在新增测试中临时将期望行宽 `64` 改为 `65`。
2. 运行：

   ```bash
   go test -short -count=1 -run 'TestStreamChunks' ./armor/
   ```

   期望：新增测试失败。
3. 恢复行宽。
4. 临时删除或放宽空输入精确字节断言。
5. 运行同一命令，期望：空输入相关测试失败。
6. 恢复测试文件。

注意：

- 变异检查必须只作用于新增测试文件 `armor/stream_chunks_test.go`。
- 不得为制造变异而修改生产代码或既有测试。
- 只有“正常测试通过 + 变异测试失败”同时成立，才能说明新增测试确实验证了目标契约，而不是自洽式假通过。

---

## 7. 仍未知的范围

以下内容在提供的材料中没有依据，接手工程师不得将其当作既成事实：

1. `filippo.io/age/internal/format` 中 `BytesPerLine` 和 `ColumnsPerLine` 的实际定义值。
   - 包注释给出“64 character columns”。
   - “每行 48 字节”由 64 列按 Base64 4:3 比例推导，并符合会议约定。
   - 但内部常量的源码定义未在材料中出现。
2. `format.WrappedBase64Encoder.LastLineIsEmpty()` 的精确实现条件。
   - 因此不能在没有实际运行的情况下断言某一种明文长度下 Footer 前一定有空行或一定没有空行。
   - 测试解析封装内容时应容忍并忽略空行。
3. `WrappedBase64Encoder.Write` 的内部缓冲和换行策略。
   - 测试不应假设某次 `Write` 一定对应某一行输出。
4. 新增测试文件是否需要与既有 `armor_test.go` 相同的 `//go:build go1.18` 构建约束。
   - 材料未规定。
   - 建议新测试只使用当前模块支持的语法，不引入额外构建标签需求；若使用新语法，再按仓库约定处理。
5. 当前工作区是否严格处于基线 `b74dce4cdbe35b5e5f66c06d9612b72f89028758`，材料未显示验证结果。
6. `go test -short -count=1 ./...` 在当前改动上的实际结果，材料未显示。
7. 变异检查的实际结果，材料未显示。
8. 其他操作系统、其他 Go 版本或竞态检测下的行为，材料未覆盖；本任务验收命令未包含 `-race`。

---

## 8. 给接手工程师的操作清单

1. 确认当前工作区基线：

   ```bash
   git rev-parse HEAD
   ```

   期望与任务给定基线一致；若不打算在文档中记录，则至少自行核对。

2. 仅新增：

   ```text
   armor/stream_chunks_test.go
   ```

3. 文件使用：

   ```go
   package armor_test
   ```

4. 只导入公开包：

   ```go
   "filippo.io/age/armor"
   ```

5. 实现以下测试组：
   - 空输入精确输出与空往返；
   - 48 字节单行对齐；
   - 49 字节、95 字节跨行；
   - 611 字节按 1/47/48/49/466 分多次写入；
   - 所有非空用例逐行独立 Base64 解码、行宽 64、行数、末行长度、全字节往返。

6. 确保不重名定义既有测试标识符。

7. 运行局部测试：

   ```bash
   go test -short -count=1 ./armor/
   ```

8. 运行全仓库验收：

   ```bash
   go test -short -count=1 ./...
   ```

9. 执行一次计划中的变异检查，确认：
   - 行宽断言改错会失败；
   - 空输入精确断言移除会失败；
   - 恢复后重新跑绿。

10. 在交接记录中区分：
    - “已观察到的仓库事实”；
    - “计划中的改动”；
    - “实际执行过的命令及结果”；
    - “当前待验证项”。

---

## 9. 当前结论

- 本次改动的边界是明确的：只新增 `armor/stream_chunks_test.go`，使用外部测试包 `armor_test`，只通过公开接口和标准 Base64 工作。
- 测试设计必须避免“自洽式假通过”，因此空输入必须精确断言字节，非空用例必须逐行 Base64 解码并检查 64 列行宽、行数和末行长度。
- 生产代码 `armor/armor.go` 和既有测试 `armor/armor_test.go` 必须保持原样。
- 固定基线和验收命令已给出，但当前材料没有显示新增文件已创建，也没有显示 `go test -short -count=1 ./...` 已运行。
- 因此当前验收状态为：**待验证**。只有在固定基线上运行全绿，并且变异检查按预期失败后，才建议人类记录为通过。