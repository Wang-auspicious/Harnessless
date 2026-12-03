---
id: sf-context
project: Software-factory
type: context
status: active
version: 1.3.0
depends_on:
  - sf-constraints@1.3.0
  - sf-decisions@1.4.0
updated_at: 2026-12-03T11:40:00Z
---

# 项目架构活地图 (CONTEXT.md)

## 1. 四层编排与控制面模块映射
- **顶层入口 (`Chief Bot`)**：`src/engines/master-agent.ts` + `renderer/src/components/v4/MasterChatPane.tsx`
- **需求工程总控 (`PM Bot`) 与一致性门禁**：`src/engines/req-lead-orchestrator.ts` + `src/engines/doc-consistency-gate.ts`
- **隔离验收沙箱 (`Verification Runner`)**：`src/engines/e2e-runtime-verifier.ts` + `verify/*.verify.ts`
- **工作区文件与历史快照浏览**：`src/server/workspace-browser.ts` + `renderer/src/components/v4/WorkspaceFileBrowser.tsx`
- **核心治理视图**：
  - `Inbox`（待拍板与离线归档）：`renderer/src/components/v4/EngineeringInboxView.tsx`
  - `Tasks`（Enobase 活文档任务单）：`renderer/src/components/v4/EngineeringTasksView.tsx`
  - `Loops`（需求探底、异构对质、受控变更与真实验收闭环）：`renderer/src/components/v4/EngineeringWorkflowsView.tsx`

## 2. 标准验证命令
- 增量类型与门禁校验：`npm run typecheck`
- 核心单元闭环测试：`node --test verify/triage-inbox.verify.ts verify/living-task.verify.ts verify/spec-loops-showcase.verify.ts verify/thread-file-links.verify.ts`
