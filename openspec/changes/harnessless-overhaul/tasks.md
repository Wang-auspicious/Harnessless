---
id: harnessless-overhaul
doc_type: tasks
status: verified
env: windows-electron-vite-node22-sqlite
spec_version: v1.0.0
updated_at: 2026-12-01
owner: Harnessless Core Team
---

# Tasks: Harnessless Full Usability & Architecture Overhaul

## Phase 1: Form Cleanup & Process Visualization
- [x] <id P1:T1:S1> Remove inline FormalDecisionCreate form and Meetings speaker/decision form [file: renderer/src/components/v4/EngineeringMeetingsView.tsx]
- [x] <id P1:T1:S2> Add slide-over Meeting Detail Drawer matching reference layout (depends: P1:T1:S1) [file: renderer/src/components/v4/EngineeringMeetingsView.tsx]
- [x] <id P1:T2:S1> Fix shared-session thread naming in delivery-history and add stepped ProcessStageFlow (depends: P1:T1:S1) [file: src/engines/delivery-history.ts]
- [x] <id P1:T2:S2> Add hierarchical Phase-Task tree in TwinGraphView preserving 12-state geometry gate (depends: P1:T2:S1) [file: renderer/src/components/v4/TwinGraphView.tsx]

## Phase 2: OpenSpec, AutoGen2 Discussion & E2E Deployed Verification
- [x] <id P2:T1:S1> Implement OpenSpec 4-doc manager and Pre-Flight State Consistency Gate [file: src/core/openspec-manager.ts]
- [x] <id P2:T1:S2> Implement AutoGen2 dynamic speaker selection and critique routing (depends: P2:T1:S1) [file: src/engines/proposal-discussion.ts]
- [x] <id P2:T1:S3> Implement deployed runtime verification runner and REST endpoints (depends: P2:T1:S1) [file: src/engines/e2e-runtime-verifier.ts]
- [x] <id P2:T2:S1> Surface OpenSpec packages, consistency checks, and runtime verification in Documents UI (depends: P2:T1:S3) [file: renderer/src/components/v4/EngineeringNotesDocsView.tsx]

## Phase 3: Claude Desktop REA Streaming Cards, Magic Pointer Chat Flow & Multi-Thread Matrix
- [x] <id P3:T1:S1> Complete 3+1 subagent REA of Claude Desktop app.asar and ion-dist.asar [file: scratch/rea_claude_verified_blueprint.md]
- [x] <id P3:T1:S2> Implement Magic Pointer editorial chat flow, quiet consolidated tool groups, Clay-tracked clickable plan cards, delivered file cards, and floating selection quote bar (depends: P3:T1:S1) [file: renderer/src/components/v4/MasterChatPane.tsx]
- [x] <id P3:T1:S3> Implement 1x1, 2x1, 2x2, and 4x4 multi-thread monitoring grid layout (depends: P3:T1:S2) [file: renderer/src/components/v4/ThreadMatrixView.tsx]
- [x] <id P3:T2:S1> Integrate Orca-parity orchestrator thread and pass full deployed verification suite (depends: P3:T1:S3) [file: docs/OVERHAUL_REQUIREMENTS_AND_CHECKLIST.md]
