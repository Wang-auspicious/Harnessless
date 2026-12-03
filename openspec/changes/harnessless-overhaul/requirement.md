---
id: harnessless-overhaul
doc_type: requirement
status: frozen
env: windows-electron-vite-node22-sqlite
spec_version: v1.0.0
updated_at: 2026-12-01
owner: Harnessless Core Team
---

# Requirement: Harnessless Full Usability & Architecture Overhaul

## Why
Current workspace UX contains intrusive inline forms, cluttered delivery transcripts, opaque master-agent execution state, and loose unstructured specs that stop at code review instead of deployed runtime verification.

## Scope Boundaries
- Mode: incremental
- Target runtime environment: `windows-electron-vite-node22-sqlite`
- Preserve single Master Agent home interaction and composer controls (`#composer-model`, `#composer-effort`, `#composer-permission`).

## Behavioral Requirements

### Requirement: Zero Inline Form Clutter
The workspace SHALL eliminate multi-field inline forms in Meetings and Master Chat, using clean slide-over drawers and single-box composers.

#### Scenario: Inspecting a scheduled meeting
- **GIVEN** the user is on the Meetings week calendar
- **WHEN** the user clicks a meeting block
- **THEN** a right-side slide-over detail drawer opens with participants, agenda, and a Join button

### Requirement: Structured Process & Task Decomposition Visibility
The workspace SHALL present every run's phase progression and hierarchical task decomposition clearly using the harnessless v2.2 Twin Graph visual floor.

#### Scenario: Presenting a multi-repo delivery run
- **GIVEN** a completed or active multi-repo run in Delivery History or Twin Graph
- **WHEN** the user opens the run
- **THEN** each project displays its stepped phase strip (`P1-01`..`P1-04`) and hierarchical task tree without duplicate empty shells

### Requirement: Deployed End-to-End Runtime Verification
The system SHALL never mark a delivery verified solely by code review; it MUST deploy/boot the built artifact and pass runnable end-to-end task probes.

#### Scenario: Verifying an OpenSpec change package
- **GIVEN** a change package with `requirement.md`, `spec.md`, `tasks.md`, and `test.md`
- **WHEN** pre-flight consistency check and deployed runtime verification run
- **THEN** any failed probe returns structured diagnostics routed back to the owning hierarchical task ID
