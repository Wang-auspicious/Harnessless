# 交接工程文档：测试夹具数据库连接释放（store/test/store.go）

## 1. 事实、计划与验收状态

### 1.1 已由材料确认的事实

- 固定基线：`e5a4508b797a5fbdd7c633146152b14a5aba9061`。
- 验收命令：`go test -count=1 ./...`。
- 本次允许修改的文件只有：`store/test/store.go`。
- 当前 `store/test/store.go` 中，`NewTestingStore` 创建 driver 和 Store 后直接返回，**没有注册任何关闭 driver/Store 的清理逻辑**。
- 当前 `getTestingProfile(t)` 会调用 `t.TempDir()` 获得临时目录；SQLite 模式下 DSN 为 `<临时目录>/slash_prod.db`，因此每个测试调用拥有独立临时目录和数据库文件。
- 当前 `resetTestingDB` 只在 `profile.Driver == "postgres"` 时执行固定的 `DROP TABLE ...`；SQLite 路径不执行重置 SQL。
- 当前 `Store.Close() error` 存在，并委托给 `s.driver.Close()`；`store/store.go` 本次不应修改。
- 当前 `NewTestingStore` 对 `db.NewDBDriver` 和 `store.Migrate` 的错误只打印，不直接使测试失败。
- 会议共识：修复边界严格限定在 `store/test/store.go`；不引入等待、重试删除、跳过用例、放宽断言；不改 `store/store.go`。

### 1.2 计划中的修复

计划在 `NewTestingStore` 中，于 `db.NewDBDriver` 成功后注册一次 `t.Cleanup`，用于关闭该次测试创建的数据库 driver。若选择通过 `store.Close()` 关闭，则只注册 `store.Close()` 一次，不再同时注册 `driver.Close()`，避免重复关闭。

该计划旨在让以下两条路径走同一释放路径：

1. 测试正常返回；
2. 断言失败导致 `t.FailNow`/提前退出。

### 1.3 验收状态

截至本文材料，**尚无交付代码，也没有实际运行 `go test -count=1 ./...` 的输出**。因此：

- 修复结果：**计划，尚未确认已应用**。
- 验收结果：**未执行、未观察，不能声明测试通过**。
- 具体失败包、具体 SQLite 用例名、完整占用错误文本：材料未提供，仍未知。

---

## 2. 改动所在调用链

测试用例的典型调用链如下：

1. 测试函数调用  
   `NewTestingStore(ctx, t) *store.Store`
2. `NewTestingStore` 调用 `getTestingProfile(t)`：
   - 尝试加载 `.env`，失败仅记录日志；
   - 调用 `t.TempDir()` 创建测试临时目录；
   - 调用 `getUnusedPort()` 获取随机未用端口；
   - 调用 `getDriverFromEnv()` 决定 driver，未设置时默认 `sqlite`；
   - SQLite 模式下生成 DSN：`<t.TempDir()>/slash_prod.db`；
   - 返回包含 `Mode`、`Port`、`Data`、`DSN`、`Driver`、`Version` 的 `*profile.Profile`。
3. `NewTestingStore` 调用 `db.NewDBDriver(profile)` 创建 `store.Driver`。
4. 调用 `resetTestingDB(ctx, profile, dbDriver)`：
   - PostgreSQL：执行固定的 `DROP TABLE IF EXISTS ... CASCADE`；
   - SQLite：不执行重置 SQL。
5. 调用 `store.New(dbDriver, profile)` 构造 `*store.Store`。
6. 调用 `store.Migrate(ctx)` 执行迁移；当前错误只打印。
7. 返回 `*store.Store` 给测试用例使用。

清理链的计划变化：

- `getTestingProfile` 内的 `t.TempDir()` 已先注册临时目录清理。
- `NewTestingStore` 在 driver 创建成功后注册关闭 driver 的 `t.Cleanup`。
- 按后注册先执行的清理顺序，关闭 driver 应先于临时目录删除执行。
- 正常返回和 `t.FailNow` 提前退出均应触发该 `t.Cleanup`。

---

## 3. 接口契约

### 3.1 保持不变的外部契约

- `NewTestingStore(ctx context.Context, t *testing.T) *store.Store` 的签名和返回值不变。
- 调用者仍获得可用的 `*store.Store`，原有测试业务逻辑不应被迫改写。
- `Store.Close() error` 的契约不变：委托 `s.driver.Close()`；`store/store.go` 不修改。
- `resetTestingDB` 的 PostgreSQL 重置表集合和行为保留。
- `getTestingProfile` 的 SQLite 临时目录 DSN 生成方式保留，以维持数据隔离。
- `getUnusedPort`、`getDriverFromEnv` 的行为保留。
- 所有原有业务断言保留，不放宽、不删除。

### 3.2 新增的生命周期契约

- 每次 `NewTestingStore` 成功创建 driver 后，应注册**且仅注册一次**关闭逻辑。
- 关闭逻辑应在测试结束清理阶段执行，覆盖正常返回与断言提前退出。
- 关闭返回错误时不应静默忽略；应通过 `t.Errorf` 等等价方式使测试失败，避免“清理错误未使测试失败”的假通过。
- 不得同时注册 `dbDriver.Close()` 和 `store.Close()`；不得再额外添加 `defer Close` 造成重复关闭。
- 不引入等待、重试删除、跳过用例、放宽断言。

### 3.3 示意伪代码（非已应用代码）

```go
dbDriver, err := db.NewDBDriver(profile)
if err != nil {
    fmt.Printf("failed to create db driver, error: %+v\n", err)
} else {
    t.Cleanup(func() {
        if err := dbDriver.Close(); err != nil {
            t.Errorf("failed to close testing db driver: %v", err)
        }
    })
}
```

说明：

- 上述仅为计划示意，不是已交付代码。
- 仅当 `db.NewDBDriver` 成功时注册关闭逻辑。
- 若团队选择保留 `store.Close()` 作为统一关闭入口，则只注册 `store.Close()`，不得再注册 `dbDriver.Close()`。
- 现有 `db.NewDBDriver`/`store.Migrate` 失败时仅打印的既有行为不在本次修复范围内，不应借机扩大改动。

---

## 4. 应修改与应保留的文件

| 文件 | 处理 | 说明 |
|---|---|---|
| `store/test/store.go` | **唯一应修改** | 仅在 `NewTestingStore` 中增加一次性的测试清理注册；其他函数逻辑尽量不动。 |
| `store/store.go` | 保留，不修改 | `Store.Close()` 已存在并委托 driver 关闭；本次不改其实现。 |
| 其他业务测试文件 | 保留，不修改 | 原有业务断言、测试输入和数据隔离必须保持。 |
| `README.md`、依赖文件等 | 不修改 | 材料未要求，且修复不应引入新依赖。 |

特别要求：

- 不要改成共享数据库文件。
- 不要删除 SQLite 每测试独立 `t.TempDir()` DSN 的隔离方式。
- 不要跳过 SQLite 用例。
- 不要只跑部分包后声明验收通过。
- 不要用等待或重试删除掩盖连接未释放问题。

---

## 5. 输入输出示例（均为计划预期，不是已观察结果）

### 示例 1：SQLite 正常路径

输入：

```go
ctx := context.Background()
s := NewTestingStore(ctx, t)
// 使用 s 执行原有业务断言
```

环境：`DRIVER` 未设置或为 `sqlite`。

预期内部结果：

- `Profile.Driver = "sqlite"`；
- `Profile.DSN = "<t.TempDir()>/slash_prod.db"`；
- 返回非 nil `*store.Store`；
- 测试结束执行一次关闭 driver 的 cleanup；
- 随后临时目录清理；
- 完整测试输出中不应出现 `TempDir RemoveAll cleanup` 或数据库占用相关错误。

### 示例 2：断言提前退出

输入：

```go
s := NewTestingStore(context.Background(), t)
t.Fatalf("业务断言失败")
```

预期结果：

- 测试本身因业务断言失败而 FAIL；
- `t.FailNow` 后仍执行 `t.Cleanup` 关闭 driver；
- 不应额外出现 `TempDir RemoveAll cleanup` 或数据库占用错误；
- 不应因为清理顺序导致二次失败。

### 示例 3：关闭返回错误

输入：测试结束，cleanup 调用关闭方法，关闭返回非 nil error。

预期结果：

- cleanup 通过 `t.Errorf` 等等价方式报告错误；
- 测试失败；
- 不得静默忽略关闭错误后仍显示 PASS。
- 具体错误文本以实际 `Close()` 返回为准，材料未提供固定错误字符串。

### 示例 4：PostgreSQL 路径

输入：`DRIVER=postgres`，`DSN` 来自环境变量。

预期结果：

- `resetTestingDB` 仍执行原有 `DROP TABLE ... CASCADE` 集合；
- cleanup 仍关闭该测试创建的 driver；
- 本次 Windows SQLite 复现重点是 SQLite，但 PostgreSQL 路径不应被改坏。

---

## 6. 逐项验收与失败条件

验收必须以 Windows 干净工作区、固定基线加仅 `store/test/store.go` 修复后的完整输出为准，不能只看退出码。

| 检查项 | 通过条件 | 失败条件 |
|---|---|---|
| 修改范围 | 仅 `store/test/store.go` 有本次相关修改 | 修改了 `store/store.go` 或其他业务文件 |
| 函数签名 | `NewTestingStore` 签名和返回类型不变 | 调用方需要改写或契约变化 |
| cleanup 注册 | 每次成功创建 driver 后仅注册一次关闭逻辑 | 未注册；重复注册；同时注册 driver 和 Store 关闭 |
| 正常返回 | 测试结束后连接释放，临时目录删除无占用错误 | 出现 `TempDir RemoveAll cleanup` 或数据库占用错误 |
| 断言提前退出 | `t.FailNow` 后 cleanup 仍释放连接 | 提前退出后仍报数据库占用 |
| 清理顺序 | 关闭 driver 先于临时目录删除 | cleanup 顺序导致删除临时目录时仍占用 |
| 关闭错误处理 | 关闭错误使测试失败 | 错误被忽略，测试仍 PASS |
| 数据隔离 | SQLite 仍使用每测试独立临时目录 DSN | 改为共享数据库或固定 DSN |
| 业务断言 | 原有断言保留并通过/按原逻辑失败 | 删除、放宽或跳过断言 |
| SQLite 用例执行 | SQLite 用例真实执行且未被跳过 | 用例被 `Skip`、只跑部分包、只跑非 SQLite 包 |
| 全量命令 | 完整运行 `go test -count=1 ./...` | 只跑部分包或依赖缓存结果 |
| 输出检查 | 完整输出中无 `TempDir RemoveAll cleanup`、无数据库占用错误 | 仅看退出码，未检查输出 |
| 禁止手段 | 未引入等待、重试删除、跳过、放宽断言 | 使用上述手段制造假通过 |

假通过示例：

- 只执行部分包；
- SQLite 用例被跳过；
- 清理错误未使测试失败；
- 只看退出码不看完整输出；
- 通过放宽断言或跳过用例消除报错。

会议明确要求可用 `-v` 或逐包输出确认 SQLite 用例实际执行，并观察无 `TempDir RemoveAll cleanup` 报错来排除假通过；但这些辅助手段不能替代全量验收命令。

---

## 7. 复验命令

在 Windows 干净工作区、固定基线 `e5a4508b797a5fbdd7c633146152b14a5aba9061`、仅应用 `store/test/store.go` 修复后执行：

```bat
go test -count=1 ./...
```

辅助观察完整输出：

```bat
go test -count=1 -v ./... > test-output.txt 2>&1
```

PowerShell 可用：

```powershell
go test -count=1 -v ./... 2>&1 | Tee-Object -FilePath test-output.txt
```

如需定位 store 相关包，可逐包观察，但**不能替代**全量验收：

```bat
go test -count=1 -v ./store/...
```

复验时必须检查：

- `./...` 下所有包真实运行；
- SQLite 用例未被跳过；
- 完整输出无 `TempDir RemoveAll cleanup`；
- 完整输出无数据库仍被占用相关错误；
- cleanup 未重复关闭；
- 关闭错误未被静默忽略。

---

## 8. 仍未知的范围

以下内容材料未提供，交接工程师需要在实际环境中确认，不能假定已解决：

1. 当前 Windows 上具体哪些包、哪些 SQLite 用例失败，材料未列出。
2. 数据库占用错误的完整文本未提供；只能以实际输出为准。
3. 是否所有 SQLite 测试都通过 `NewTestingStore` 获取 Store，是否存在其他直接打开数据库但未关闭的路径，尚未确认。
4. 是否有测试自行调用 `Store.Close()`；若有，再注册 cleanup 是否存在重复关闭风险，尚未确认。
5. `db.NewDBDriver` 返回的 driver 的 `Close()` 是否幂等，材料未说明。
6. `store.Migrate(ctx)` 是否内部保留额外连接或资源，材料未说明。
7. `db.NewDBDriver` 失败和 `store.Migrate` 失败当前只打印、不使测试失败，这是否影响其他假通过场景，本次不扩大处理。
8. PostgreSQL 路径的实际验收结果未观察；本次重点是 Windows SQLite。
9. 实际目标 Go 版本下 `t.Cleanup` 与 `t.TempDir` 的执行顺序需在复验中确认；计划依赖后注册先执行的清理顺序。
10. 当前尚无交付，不能声明修复完成或验收通过。

---

## 9. 交接结论

本次修复的合范围方案是：**仅修改 `store/test/store.go` 的 `NewTestingStore`，在 driver 创建成功后注册一次测试清理关闭逻辑，并让关闭错误使测试失败；保留原有业务断言、SQLite 临时目录隔离、PostgreSQL 重置逻辑和 `store/store.go` 不变。**  
实际修复与验收结果尚待接手工程师在 Windows 干净工作区按上述命令完整执行并保存输出后确认。