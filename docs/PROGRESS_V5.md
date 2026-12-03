# SDLC-Studio (harnessless) Progress Report v5

Date: 2026-11-24  
Workspace: `d:\Desktop\Courses_27\SE\Software-factory`  
Baseline Commit: `4472fbe`  

---

## 1. Phase 1 — Frontend Visual & Interaction Parity (1:1 Magic Pointer + Slack/Raft + Google Docs Workflow)

### Shell, Tokens, Account Menu & i18n
- Removed card-wrapper framing (`.sd-post-card`), colored left borders, and terracotta (`--mp-clay`) primary button accents in favor of monochrome MP design tokens and fonts (`Anthropicons`, `Anthropic Sans`, `Anthropic Serif`, `Anthropic Mono`) in [`harnessless_bridge.css`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/styles/mp/harnessless_bridge.css).
- Rebuilt [`StudioSidebar.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/StudioSidebar.tsx) `#account-footer`, `#account-menu`, and `#account-submenu` with live English/中文 switching (`mp:language:v1`), Settings (`general` / `models`), Usage (`dashboard`), Help, Changelog, and Shortcuts/Legacy/About controls using [`studioLocale.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/studioLocale.ts).
- Updated [`TitleBar.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/TitleBar.tsx) and [`SettingsModal.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/SettingsModal.tsx) to keep language/theme controls consistent.

### Flat Slack/Raft Channel Feed & MP Composer
- Ported Magic Pointer syntax highlighting and Markdown renderer into ESM modules [`chatHighlight.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/lib/mp-markdown/chatHighlight.ts) and [`chatMarkdown.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/lib/mp-markdown/chatMarkdown.ts), wrapped by [`MpMarkdown.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/MpMarkdown.tsx).
- Rebuilt [`MasterChatPane.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/MasterChatPane.tsx) to render flat `.sd-feed-row` entries, date dividers, hover reaction/thread quick bars, and the MP composer (`.mp-composer-context-row` with `#composer-workspace`, real git `#composer-branch`, `#composer-worktree`; `.mpw-card` with `#composer-model`, `#composer-effort` slider, `#composer-context` SVG ring, `#composer-usage-popover`, `#composer-usage-breakdown`).
- Added rich media rendering for images (with lightbox), videos, unfurled URLs, file attachments, interactive HTML mockups, and polls via [`RichMediaAttachment.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/RichMediaAttachment.tsx) and [`MediaPreviewTab.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/MediaPreviewTab.tsx), backed by [`renderer/index.html`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/index.html) CSP updates and backend routes in [`v4-routes.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/server/v4-routes.ts) and [`v4-client.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/api/v4-client.ts).

### Right Workspace (Real Open-Source Google Docs WYSIWYG Editor + Yjs CRDT Live Sync)
- Replaced the markdown-block simulation in [`CollabDocPane.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/CollabDocPane.tsx) with a real embeddable **Google Docs WYSIWYG Collaborative Editor** built on **Tiptap v3.35.0 (MIT) + ProseMirror + Yjs 13.6.33 (MIT)**:
  - Custom ProseMirror/Tiptap schema & plugins in [`googleDocsExtensions.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/googleDocsExtensions.ts): `SectionHeading` (preserving Spec `sectionKey`), `ParagraphIndent`, `CommentHighlight` (`<mark data-comment-id>`), `SuggestionInsert` (`<ins class="gdocs-sug-insert">`), `SuggestionDelete` (`<del class="gdocs-sug-delete">`), `SuggestingTracker` intercepting edits in `Suggesting` mode, bidirectional Markdown/HTML serializers, and Word `.doc` / `.md` / `.html` / Print-PDF exporters.
  - True Google Docs workspace chrome in [`google_docs.css`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/styles/mp/google_docs.css): `#F9FBFD` desk, `#FFFFFF` sheet, `#EDF2FA` pill formatting toolbar, `File / Edit / View / Insert / Format / Tools / Extensions / Help` menu bar (`[data-testid="gdocs-menubar"]`), draggable horizontal inch ruler (`[data-testid="gdocs-ruler"]`), fullscreen Document Tabs (`+`) & live Outline left rail (`[data-testid="gdocs-tabs-outline"]`), `Editing / Suggesting / Viewing` mode switch, Share & Cloud Yjs modal (`[data-testid="gdocs-share-modal"]`), Word Count, Find & Replace, **Review Council**, anchored comment margin cards, and **Approve & Lock Plan** (`[data-testid="gdoc-plan-drawer"]`).
- Added live multi-client CRDT synchronization via [`yjs-collab-hub.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/server/yjs-collab-hub.ts) (`ws@8.23.0` + SQLite `v4_yjs_docs` persistence) wired into [`http-router.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/server/http-router.ts) (`upgrade /ws/yjs/:roomKey` with token auth + `GET /api/v4/sessions/:id/collab/doc/sync-info`) plus optional external `wss://` Hocuspocus/Yjs relay support in the Share modal.
- Added the `N Comments` steering queue capsule (`[data-testid="composer-pending-comments"]`) above `.mpw-card` and clickable inline artifact gate pills (`[data-testid="sd-artifact-gate-bar"]`) in [`MasterChatPane.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/MasterChatPane.tsx) backed by atomic batch-apply routes in [`requirements-collab.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/engines/requirements-collab.ts) and [`v4-routes.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/server/v4-routes.ts).
- Completed full English/中文 localization (`X-Forge-Language` + `mp:language:v1`) across backend seeding/commands/reviews and all active v4 views (`StudioSidebar`, `MasterChatPane`, `RightWorkspacePane`, `CollabDocPane`, `BoardSpecTab`, `CodeDiffTab`, `TasksPlanTab`, `VerifyHtmlTab`, `MountedKernelsTab`, `DagCheckpointTab`, `AgentDashboardView`, `FeedbackTriageView`, `LibraryViews`, `SettingsModal`, `ForgeStudioApp`) plus offline Excalidraw font/listener shims in [`excalidraw-env.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/excalidraw-env.ts).
- Updated [`ThreadDrawerTab.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/ThreadDrawerTab.tsx) and [`RightWorkspacePane.tsx`](file:///d:/Desktop/Courses_27/SE/Software-factory/renderer/src/components/v4/RightWorkspacePane.tsx) for borderless threaded replies and open-comment badges.

---

## 2. Phase 2 — Backend Harness Overhaul (ForgeBench v2.0 `F1–F12`)

1. **PRD -> Spec IR & Non-Overlapping Architecture Board (`F1 / F9 / F10`)** — [`requirements-collab.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/engines/requirements-collab.ts), [`v4-types.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/shared/v4-types.ts):
   - Removed the 4-module truncation limit (`MAX_SPEC_MODULES = 12`) and 220-char `boundaryPseudocode` slice limit.
   - Extracted real `goals`, `nonGoals`, `boundaryErrorMatrix`, `nonFunctionalBudget`, conditional `uiStateTransitions` / `semanticAnchors`, and explicit `compileDiagnostics`.
   - Added workspace/PRD target-stack inference (`go`, `go-react-fullstack`, `python`, `ts-web`, `ts-node`) for disjoint module `allowedPaths` and deterministic 3-column non-overlapping `BoardNode` grid coordinates.

2. **Task Graph Validation & Multi-Language Stack Decomposition (`F2 / F3 / F6 / F12`)** — [`task-decomposer.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/core/task-decomposer.ts):
   - Upgraded same-wave `fileScope` overlap in `validateTaskGraph()` from warning to hard validation error (`valid: false`).
   - Added `detectRepoStack()` and stack-specific Wave 0 / Wave 1 / Wave 2 contracts (`internal/contracts/contracts.go` + `CGO_ENABLED=0 go build ./...` for Go, `design-tokens.css` for Web/Fullstack, `src/contracts/spec_types.py` + `py_compile` for Python, `src/contracts/spec-types.ts` + `tsc --noEmit` for TS).

3. **Deterministic Static Gates & Certifier Wiring (`F4 / F5 / F6 / F7`)** — [`static-gates.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/core/static-gates.ts), [`certifier.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/engines/certifier.ts):
   - Created `static-gates.ts`: `detectSuppressionDirectivesInDiff` (`@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `as any`, `eslint-disable`, `//nolint`, `# noqa`/`type: ignore`), `detectProtectedConfigEdits` (blocks non-`steward`/`infra_steward` modifications to `tsconfig*.json`, `eslint.config.*`, `.eslintrc*`, `biome.json`, `.golangci.*`, `pyproject.toml`), `analyzeTestQualityInDiff` (rejects assertionless, `< 1.0` assertion density, and happy-path-only multi-test diffs), and `detectImportCycles` (3-color DFS on relative TS/JS imports excluding type-only imports).
   - Wired all four deterministic checks fail-closed into `CompletionCertifier.certifyHardGates()` and `CompletionCertifier.certifyAudit()`.

4. **Continuity Rollover Anchoring & Rollback Memory Pruning (`F8`)** — [`continuity.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/engines/continuity.ts), [`hindsight-engine.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/src/memory/hindsight-engine.ts):
   - Pinned `## Frozen Spec & Invariant Anchor (Anti-Drift)` directly above `renderEpistemicRolloverBlock()` in slice `contractMarkdown`.
   - Implemented `HindsightEngine.pruneRolledBackObservations()` (retiring non-`L3_locked` observations and invalidating uncommitted recent facts after checkpoint timestamps) and invoked it from both manual `rewindToCheckpoint` and automatic phase-barrier rollback handlers in `continuity.ts`.

5. **Headless Chromium CDP UI Probe (`G7–G10 & U_box`)** — [`verify-ui-probe.mjs`](file:///d:/Desktop/Courses_27/SE/Software-factory/scripts/verify-ui-probe.mjs), [`package.json`](file:///d:/Desktop/Courses_27/SE/Software-factory/package.json):
   - Boots an ephemeral `ForgeRuntime`, same-origin static/`/api` reverse-proxy server, and preinstalled Playwright Chromium (`chrome.exe`) via Node `child_process.spawn` + native `WebSocket` CDP (zero extra npm dependencies, zero LLM visual scoring).

---

## 3. Verified Commands & Results (All Executed After Final Code Edit)

| Check | Command | Outcome | Key Metrics |
| --- | --- | --- | --- |
| ESLint | `npm run lint` | Passed (exit `0`) | 0 errors, 0 warnings across `src renderer verify scripts` |
| TypeScript | `npm run typecheck` | Passed (exit `0`) | 0 errors (`tsconfig.json` & `tsconfig.renderer.json`) |
| Electron + Vite Build | `npm run build` | Passed (exit `0`) | Built `dist/electron/main.cjs`, `dist/electron/preload.cjs`, `dist/renderer/` (1959 Vite modules) |
| Backend Gates & Unit Tests | `npm run verify:gates` | Passed (exit `0`) | **24/24 tests across 7 suites passed**, 0 failed, 0 skipped, including live Yjs CRDT WebSocket multi-client sync & auth check ([`requirements-collab.verify.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/verify/requirements-collab.verify.ts), [`core-and-memory.verify.ts`](file:///d:/Desktop/Courses_27/SE/Software-factory/verify/core-and-memory.verify.ts)) |
| Chromium CDP UI Probe | `npm run verify:ui-probe` | Passed (exit `0`) | 8 viewport/theme cells (`studio-home` + `active-workspace` across `1440x900` / `1280x720` in `light` & `dark`): `0` page/console/HTTP>=400 errors, `0` `.sd-post-card`, `0px` horizontal overflow, `googleDocsVerified: true` (menubar, toolbar, ruler, `.ProseMirror`, Document Tabs & Outline, Share Yjs modal, `Suggesting` `<ins>`, Council Review, `N Comments` steering apply, Lock Plan), and **0 CJK / "Overleaf" leaks across all 19 audited English views** ([`ui-probe-evidence.json`](file:///d:/Desktop/Courses_27/SE/Software-factory/evidence/ui-probe-evidence.json)) |
