---
id: harnessless-overhaul
doc_type: spec
status: frozen
env: windows-electron-vite-node22-sqlite
spec_version: v1.0.0
updated_at: 2026-12-01
owner: Harnessless Core Team
---

# Specification: Harnessless Full Usability & Architecture Overhaul

## Delta Contracts

### ADDED
- `src/core/openspec-manager.ts`: 4-doc OpenSpec parser, YAML frontmatter validator, hierarchical `<id>` task tree parser, and `checkOpenSpecConsistency()` pre-flight gate.
- `src/engines/proposal-discussion.ts`: AutoGen2 `SelectorGroupChat`-style dynamic speaker selection with blocking critique routing and composite termination.
- `src/engines/e2e-runtime-verifier.ts`: Deployed runtime verification runner executing `deploy_cmd` and `probe_cmd` from `test.md` with structured failure feedback packets.
- `/api/v4/openspec/changes`, `/api/v4/openspec/changes/:id/check`, `/api/v4/openspec/changes/:id/verify-runtime`.
- Claude Desktop REA streaming conversation cards (thinking, tool-use cards, inline todo progress card) and `1×1 / 2×1 / 2×2 / 4×4` multi-thread grid layout.

### MODIFIED
- `renderer/src/views/ForgeStudioApp.tsx`: Remove `<FormalDecisionCreate>` inline form from chat top.
- `renderer/src/components/v4/EngineeringMeetingsView.tsx`: Remove bottom speaker/decision form; add clean slide-over Meeting Detail Drawer.
- `src/engines/delivery-history.ts` & `DeliveryHistoryPane.tsx`: Disambiguate shared-session thread names, deduplicate empty sections, add stepped `ProcessStageFlow`.
- `renderer/src/components/v4/TwinGraphView.tsx`: Add hierarchical Phase → Task decomposition tree inside docked inspector.

### REMOVED
- Inline multi-field decision creation form at top of `WorkspaceMain`.
- Inline `发言人姓名` / `点名发言` / `记录决定` form in `EngineeringMeetingsView`.

## Architecture & Data Invariants
- Every OpenSpec document starts with 5 required frontmatter fields (`id`, `doc_type`, `status`, `env`, `spec_version`).
- Pre-flight consistency check MUST pass before task dispatch or runtime verification.
- Multi-thread grid (`1×1`..`4×4`) renders live conversation streams without blocking Master Agent automation.
