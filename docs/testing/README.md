# TestPilot-QA 配置与运行

TestPilot-QA 读取目标仓库基线提交中的 `.testpilot-qa.json`。运行端需使用 Node.js 24 或更高版本。在受信任的工作站上，宿主进程设置 `FORGEOPS_ALLOW_TRUSTED_TESTPILOT=1` 后可运行已登记且配置了该文件的仓库。Git 工作树提供版本与文件交接隔离。目标测试可执行程序仍以宿主用户身份运行，适用范围限于可信源码、测试配置和依赖。生成测试通过现有 Agent Adapter Hub 调用，使用当前 Mission 的模型和权限配置。

策略键采用 `<阶段代码>/<开发任务代码>`。冻结 FR 编译后的功能任务通常为 `P1/1.1`、`P1/1.2`，NFR 或集成任务通常位于 `P2`。请以联合计划中的任务代码为准。下面是一个 Node 套件配置。

```json
{
  "P1/1.1": {
    "framework": "node",
    "level": "unit",
    "files": ["tests/registration.test.mjs"],
    "afterCoding": false,
    "timeoutMs": 30000,
    "minLineCoverage": 70,
    "acceptanceCases": {"AC-1": "rejects an empty registration"}
  },
  "P2/2.1": {
    "framework": "playwright",
    "level": "system",
    "files": ["e2e/registration.spec.ts"],
    "afterCoding": true,
    "acceptanceCases": {"AC-1": "registers a student"}
  }
}
```

`afterCoding` 默认 `false`，有明确接口契约时可并行生成。测试文件须放在 `tests/`、`test/`、`__tests__/` 或 `e2e/`。每个文件必须产生真实案例，路径在同一策略内唯一。`acceptanceCases` 的键必须属于开发任务。值采用报告里的确切案例名，pytest 使用 `tests/file.py::test_name`，Vitest/Jest 使用 `fullName`，Node 和 Playwright 使用测试标题。支持 `unit`、`integration`、`system`、`acceptance` 和 `regression`。阈值以 0–100 表示，缺失的覆盖率证据会阻断已配置的阈值。无适用 suite 的文档任务可以省略。

| 框架 | 目标环境 |
| --- | --- |
| Node | Node.js 24+ 内置测试运行器 |
| pytest | `pytest`、`pytest-json-report`，使用覆盖率时加 `pytest-cov`。可用 `FORGEOPS_TESTPILOT_PYTHON` 指定 Python 解释器 |
| Vitest | 目标仓库配置 Vitest，覆盖率需要对应 provider |
| Jest | 目标仓库配置 Jest 及对应转换器 |
| Playwright | `@playwright/test` 和已安装的浏览器，通过目标 `playwright.config.*` 的 `webServer`、`baseURL` 和 `screenshot` 管理应用与截图。设置 `reuseExistingServer: false` 以便实验独占自己的服务 |

Node 包验证复用现有离线 npm 预备流程。执行所需依赖应已进入缓存，目标仓库应包含 npm lockfile。预备过程关闭安装脚本，不修改目标仓库依赖文件。Playwright Trace 支持 ZIP，截图支持 PNG。对浏览器场景使用测试数据，Trace 可能包含请求和页面内容。

仓库级配置审核完成后，从既有 Mission 入口创建 `live` Mission，冻结需求，确认带测试节点的计划，然后沿用原审批开始执行。维护人员可以调用同一个测试执行函数验证一组已准备的文件，或者在目标 Change 的后续阶段配置回归套件。[设计说明](./Design.md)

### 本地演练

```powershell
node --test verify/testpilot-qa.verify.ts
```

这个用例在临时目录创建独立 Git 目标仓库。它通过实际 `MissionOrchestrator`、Change 规划和执行器验证 A 的局部门禁可在独立 B 结束前解锁 C，并验证报告和证据链。模型输入由确定性 Worker 提供。

可选真实框架演练使用 `verify/testpilot-frameworks.verify.ts`，依赖可装到仓库忽略的目录。以 Windows PowerShell 为例：

```powershell
python -m venv .isolated/testpilot-python
& .isolated/testpilot-python/Scripts/python.exe -m pip install pytest pytest-json-report pytest-cov
npm install --prefix .isolated/testpilot-frameworks --no-save --ignore-scripts vitest@3 jest@30 @vitest/coverage-v8@3 @playwright/test@1.57.0
$env:FORGEOPS_ALLOW_TRUSTED_TESTPILOT = '1'
$env:FORGEOPS_TESTPILOT_PYTHON = (Resolve-Path .isolated/testpilot-python/Scripts/python.exe).Path
$env:TESTPILOT_VERIFY_NODE_MODULES = (Resolve-Path .isolated/testpilot-frameworks/node_modules).Path
$env:TESTPILOT_VERIFY_BROWSER_CHANNEL = 'msedge'
node --test verify/testpilot-frameworks.verify.ts
```

安装 Playwright Chromium 后，也可将浏览器通道设为 `chromium`。若相邻目录保存 `hw1`、`hw2` 原始参考仓库和对应历史运行证据，设置 `TESTPILOT_VERIFY_HISTORY_ROOT` 为它们的共同父目录会启用四个历史用例。

## Bottom-Up 增量集成

原任务套件配置继续可用。需要正式增量集成时，使用 `schemaVersion: 2`，将任务套件放在 `tasks`，并在 `integrationGroups` 指定模块成员、依赖和真实集成套件。v2 的默认策略是 `bottom_up`。任务键使用 `<阶段>/<任务>`，以 Change 蓝图为准。

```json
{
  "schemaVersion": 2,
  "strategy": "bottom_up",
  "tasks": {
    "P1/1.1": {
      "framework": "node", "level": "unit", "files": ["tests/db-driver.test.mjs"],
      "double": {"kind": "driver", "simulates": "RegistrationService", "contractVersion": "registration-v1", "scope": "database reservation paths"}
    },
    "P1/1.2": {"framework": "node", "level": "unit", "files": ["tests/service.test.mjs"]}
  },
  "integrationGroups": [
    {"id": "foundation", "tasks": ["P1/1.1"], "suite": {"framework": "node", "level": "integration", "files": ["tests/db-integration.test.mjs"]}},
    {"id": "service", "tasks": ["P1/1.2"], "dependsOn": ["foundation"], "earlyCoding": ["P1/1.2"], "maxAttempts": 2,
     "suite": {"framework": "node", "level": "integration", "files": ["tests/service-integration.test.mjs"]}}
  ]
}
```

组成员需要任务套件和明确的源码范围，每个模块只能由一个集成任务拥有。`dependsOn` 使用组 ID。`earlyCoding` 只接受本组成员，成员需有已批准的输入契约。没有 `earlyCoding` 的任务沿用既有编码依赖。组内 `suite` 必须验证真实模块，支持 `integration`、`system` 或 `acceptance`，`maxAttempts` 默认 3。局部套件可以通过 `double` 声明 `driver`、`stub` 或 `mock`。替身写入受保护的测试路径，其通过结果不计入真实验收映射。真实套件的 `acceptanceCases` 可引用本组及依赖组的验收项。

从已有 `live` Mission 启动即可执行。以下命令在临时目标仓中演练实际 Git 拼装、正式测试、人工审核后的局部修复、回归和预算停止。

```powershell
node --test verify/testpilot-integration.verify.ts
```

Playwright 的双服务实验复用上面的框架验证环境。采用测试数据和隔离浏览器上下文，可在 `webServer` 中声明前端与后端服务。
