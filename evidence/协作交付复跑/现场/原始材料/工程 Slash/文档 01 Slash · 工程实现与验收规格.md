# 测试夹具数据库连接释放修复：工程交接文档

> 状态说明：本文依据仓库材料和会议记录编写，**未执行任何命令，也未观察到修复后的测试结果**。文中“计划”均表示待实现/待复验事项；“已观察到事实”仅指材料中直接可见的代码与会议结论。

## 1. 背景与问题

材料显示，`store/test/store.go` 中的 `NewTestingStore` 会为每个测试创建数据库驱动、执行初始化/迁移并返回 `*store.Store`，但当前没有在测试结束时关闭该 `Store`。SQLite 测试的 DSN 位于 `t.TempDir()` 下，测试结束后 Windows 清理临时目录时，可能仍持有 SQLite 文件句柄，从而报告数据库仍被占用。

本次改动目标：让共享测试夹具在**正常结束**和**断言提前退出（如 `t.Fatal/FailNow`）**时都释放各自创建的数据库连接，同时保持原有业务断言和数据隔离。等待、重试删除、跳过用例、放宽断言均明确超出范围。

## 2. 调用链

### 2.1 当前已观察到的调用链

测试用例调用：

```go
NewTestingStore(ctx, t)
```

内部依次执行：

1. `getTestingProfile(t)`
   - `godotenv.Load(".env")`，失败仅记录日志；
   - `dir := t.TempDir()`；
   - `mode := "prod"`；
   - `port := getUnusedPort()`；
   - `driver := getDriverFromEnv()`，默认 `"sqlite"`；
   - `dsn := os.Getenv("DSN")`；
   - 若 `driver == "sqlite"`，则 `dsn = fmt.Sprintf("%s/slash_%s.db", dir, mode)`；
   - 返回 `*profile.Profile`。
2. `db.NewDBDriver(profile)`，返回 `store.Driver` 和错误。当前创建失败时只打印，不终止。
3. `resetTestingDB(ctx, profile, dbDriver)`：仅当 `profile.Driver == "postgres"` 时执行 `DROP TABLE ... CASCADE`；失败会 `panic`。
4. `store.New(dbDriver, profile)`，返回 `*store.Store`。
5. `store.Migrate(ctx)`，失败当前只打印。
6. 返回 `*store.Store`。

`Store.Close()` 的已观察实现为：

```go
func (s *Store) Close() error {
    return s.driver.Close()
}
```

即关闭动作最终落在该测试自己创建的 driver 上。

### 2.2 修复后的计划调用链

计划在 `store.New` 成功后立即注册 `t.Cleanup`：

```go
st := store.New(dbDriver, profile)
t.Cleanup(func() {
    if err := st.Close(); err != nil {
        t.Errorf("failed to close testing store: %v", err)
    }
})
```

之后继续执行 `st.Migrate(ctx)` 并返回 `st`。这样：

- 测试正常返回时，`testing` 在清理阶段执行 `st.Close()`；
- 测试内部 `t.Fatal/FailNow` 提前退出时，已注册的 cleanup 仍会执行；
- `Close()` 错误通过 `t.Errorf` 可见，不被静默吞掉；
- 每个测试关闭的是自己通过 `NewTestingStore` 创建的连接，不共享其他测试连接。

`t.Cleanup` 的注册位置必须在 `db.NewDBDriver` 成功之后，并且不能在 `store` 为 `nil` 时注册 `Close()`，否则 driver 创建失败路径可能导致 `nil` 调用 panic。计划中 driver 创建失败应让测试失败（例如 `t.Fatalf`），不再继续注册 cleanup。

## 3. 接口契约

### 3.1 `NewTestingStore`

签名：

```go
func NewTestingStore(ctx context.Context, t *testing.T) *store.Store
```

计划后的契约：

- 输入：非 nil 的 `ctx` 和非 nil 的 `t`；具体测试环境由 `.env`、`DRIVER`、`DSN` 决定。
- 行为：创建本测试独立的 profile 和数据库驱动，执行原有重置/迁移逻辑，返回可用的 `*store.Store`。
- 资源责任：由 `NewTestingStore` 注册 cleanup 关闭返回的 `Store`；调用方不需要再负责关闭。
- 清理错误：`Store.Close()` 返回错误时，cleanup 中通过 `t.Errorf` 记录，使测试失败可见。
- 隔离：SQLite 仍使用每个测试自己的 `t.TempDir()` 生成 DSN；Postgres 仍使用原有 `resetTestingDB` 清表逻辑。

### 3.2 `Store.Close`

签名：

```go
func (s *Store) Close() error
```

契约保持：关闭底层 driver 连接；错误由调用方处理。本次计划不修改 `store/store.go`，只复用现有 `Close()`。

### 3.3 输入输出示例

示例 A：SQLite 默认环境

- 输入：`DRIVER` 未设置，`DSN` 未设置，测试调用 `NewTestingStore(context.Background(), t)`。
- `getTestingProfile` 输出：`Driver = "sqlite"`，`Mode = "prod"`，`Data = <t.TempDir()>`，`DSN = <Data>/slash_prod.db`，`Port = getUnusedPort()` 得到的端口。
- `NewTestingStore` 输出：非 nil 的 `*store.Store`。
- 测试结束：cleanup 调用 `st.Close()`；成功时临时目录可清理。若 `Close()` 返回错误，测试输出包含 `failed to close testing store: ...` 并失败。

示例 B：断言提前退出

- 输入：测试已通过 `NewTestingStore` 获得 `st`，随后执行 `t.Fatalf("assertion failed")`。
- 预期计划行为：`testing` 执行已注册 cleanup，调用 `st.Close()`；原有断言不被修改。
- 不预期行为：因为提前退出而跳过关闭，导致 Windows 临时目录仍被占用。

示例 C：Postgres 环境

- 输入：`DRIVER=postgres`，`DSN` 由环境提供。
- 行为：`resetTestingDB` 执行原有 `DROP TABLE ... CASCADE`；不把 DSN 改写成 SQLite 路径；cleanup 仍关闭本测试创建的 driver。

> 上述代码为计划示意，不是已应用修改。

## 4. 应修改与应保留的文件

### 4.1 应修改

仅允许修改：

- `store/test/store.go`

计划修改点集中在 `NewTestingStore`：

1. 在 `db.NewDBDriver` 成功后处理错误路径，避免注册 `nil` store 的 cleanup；
2. 在 `store.New` 成功后立即注册 `t.Cleanup`，调用 `Store.Close()`；
3. cleanup 中 `Close()` 错误使用 `t.Errorf` 暴露；
4. 保留 `Migrate` 现有行为或仅做不超出范围的必要处理，不借此修改业务断言。

### 4.2 应保留

- `store/store.go`：`Store.New`、`Store.Close` 保持原样，不修改底层关闭语义。
- `store/test/store.go` 中：
  - `getTestingProfile` 的 `t.TempDir()`、SQLite DSN 生成逻辑；
  - `getDriverFromEnv` 默认 `sqlite` 逻辑；
  - `getUnusedPort`；
  - `resetTestingDB` 的 Postgres 清表逻辑；
  - 原有业务断言。
- `README.md`：与本次修复无关，不应修改。
- 其他测试文件和业务文件：不应修改。

## 5. 逐项验收与失败条件

以下均为**计划验收项**，材料未提供执行记录，不能据此宣称已通过。

| 编号 | 验收项 | 通过标准 | 失败条件 |
|---|---|---|---|
| 1 | 修改范围 | `git diff` 显示仅 `store/test/store.go` 被修改 | 修改了 `store/store.go`、业务断言或其他文件 |
| 2 | 正常结束释放连接 | 测试正常返回后 cleanup 调用 `Store.Close()`，Windows 临时目录清理不再报数据库占用 | 正常结束后仍持有 SQLite 句柄 |
| 3 | 提前退出释放连接 | 测试中 `t.Fatal/FailNow` 提前退出时 cleanup 仍执行 `Close()` | 仅正常路径关闭，断言失败路径泄漏连接 |
| 4 | 错误可见 | `Close()` 返回错误时通过 `t.Errorf` 使测试失败可见 | 静默忽略、仅打印而不让测试失败 |
| 5 | 不注册 nil cleanup | `db.NewDBDriver` 失败时不注册 `nil` store 的 `Close()` | 失败路径触发 nil panic |
| 6 | 数据隔离 | 每个测试仍使用自己的 `t.TempDir()` 和 SQLite DSN；Postgres 清表逻辑不变 | 复用连接、改变 DSN 隔离或改变重置逻辑 |
| 7 | 业务断言不变 | 原有断言数量和严格程度不变 | 放宽断言、删除断言 |
| 8 | 无规避手段 | 未引入等待、删除重试、跳过用例 | 通过 sleep/retry/skip 才通过 |
| 9 | 全量测试 | 干净工作区、基线 `e5a4508b797a5fbdd7c633146152b14a5aba9061` 上运行 `go test -count=1 ./...` 全部通过 | 任一测试失败，或仍出现 SQLite 占用/临时目录清理错误 |
| 10 | 用例数量一致 | SQLite 用例数量与基线一致，无新增跳过 | 用例数减少或出现 skip |

**假通过定义**：清理未真正执行、只靠删除重试/跳过用例/放宽断言通过、或 `Close()` 错误被吞掉，均不能算验收通过。

## 6. 仍未知的范围

材料未提供以下信息，接手工程师需在实现/复验时确认：

1. Windows 上当前失败的具体 SQLite 用例名和完整错误文本；只知道“清理临时目录时报告数据库仍被占用”。
2. 基线中 SQLite 用例的具体数量和名称，无法在文档中给出准确对照值。
3. `db.NewDBDriver` 失败时最终采用 `t.Fatalf` 还是其他失败方式；会议只明确 cleanup 必须在 driver 成功之后注册。
4. `Migrate` 失败当前仅打印，是否应改为测试失败，会议未明确；本次不应擅自扩大范围。
5. `Store.Close()` 是否幂等，以及其他测试是否已自行调用 `Close()` 导致重复关闭；材料未说明。
6. 是否所有 SQLite 测试都通过 `NewTestingStore` 创建 store；材料未给出完整测试清单。
7. 验收环境中的 `DRIVER`、`DSN` 实际值，以及 Postgres 用例是否参与本次验收。
8. 测试是否使用 `t.Parallel()`，以及它对 cleanup 顺序的实际影响；材料未提及。

## 7. 复验命令

在 Windows 干净工作区、固定基线 `e5a4508b797a5fbdd7c633146152b14a5aba9061` 上执行：

```bash
git status --short
git diff --name-only
git diff -- store/test/store.go
go test -count=1 ./...
```

复验要求：

- `git diff --name-only` 只应出现 `store/test/store.go`；
- `go test -count=1 ./...` 不得添加 `-run` 过滤来回避 SQLite 用例；
- 观察输出中不得出现 SQLite 数据库仍被占用或临时目录清理失败；
- 对照基线确认 SQLite 用例数量一致、无跳过、无断言放宽；
- 若出现失败，应保留失败用例名和错误文本，不能通过重试或跳过处理。