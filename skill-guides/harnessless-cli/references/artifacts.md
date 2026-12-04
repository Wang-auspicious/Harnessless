# Artifact & specification outputs

说明 Harnessless 在软件工程全流程中产出两类核心产物时的存放位置、命名与边界规则。

## 1. Target project change packets (`docs/changes/<change-id>/`)

当软件工厂对外部目标项目（例如 `DiskSentry`、`Magic Pointer`）执行需求分析、规格冻结与验收时，规格变更包必须落在**目标项目自身的工作区**内：

```text
<target-project-root>/docs/changes/<change-id>/
  proposal.md    # 背景、目标、非目标与核心方案
  prd.md         # 产品需求契约与验收场景
  spec.md        # 技术规格、接口契约与不变量
  tasks.md       # 分阶段可验证任务拆解
  test.md        # 测试矩阵与边界用例
  evidence.md    # 实测命令、退出码、差异与截图引用
```

- 禁止把目标项目的 `docs/changes/` 写进 Harnessless 自身仓库根目录。
- 每个阶段变更必须保留诚实状态：未执行的测试明确标为未执行，失败的门禁原样记录退出码与关键日志。

## 2. Delivery evidence & verification artifacts

在 Harnessless 自身迭代或目标项目交付验收过程中产生的截图、录屏、临时 SQLite 克隆与基准日志：

- 临时验收脚本与克隆数据库放在 `.isolated/` 或会话临时目录，**禁止提交二进制截图或临时数据库文件到 Git 主干**。
- PR 描述中的视觉证据通过 GitHub PR 附件上传（Before / After 对照），不往代码仓库里塞大容量 PNG。
- 正式归档的文本交付复核记录保持结构清晰、可追溯到具体 commit SHA 与真实执行命令，不手工篡改原始失败日志。
