---
id: harnessless-overhaul
doc_type: test
status: verified
env: windows-electron-vite-node22-sqlite
spec_version: v1.0.0
updated_at: 2026-12-01
owner: Harnessless Core Team
---

# Acceptance Test Plan: Harnessless Full Usability & Architecture Overhaul

## Acceptance Environment
- Target Environment: `windows-electron-vite-node22-sqlite`
- Rule: Verification MUST deploy/boot the real built application against an isolated SQLite runtime and execute real browser/API tasks. Static review alone never passes.

## Deploy & Boot Commands
- deploy_cmd: `npm run build`

## Real End-to-End Runnable Task Probes
- probe_cmd: `node --experimental-strip-types --test verify/openspec-e2e-gate.test.mjs`
- probe_cmd: `npm run verify:task-board`
- probe_cmd: `npm run verify:ui-probe`
- probe_cmd: `node --experimental-strip-types verify/delivery-history.visual.mjs evidence/协作交付复跑 --catalog`

## Observable Acceptance Criteria
- Production bundle builds cleanly and passes all 12 Twin Graph geometry states.
- OpenSpec pre-flight consistency check returns `ok: true` with zero frontmatter drift.
- Headless Chromium boots the built renderer against live ForgeRuntime with 0 console/page/HTTP>=400 errors.
- Visual screenshots confirm zero ugly inline forms, clean Meetings slide-over drawer, clean stepped Delivery History flow, Claude-style streaming tool/todo cards, and functional 1x1/2x2/4x4 multi-thread grid.
