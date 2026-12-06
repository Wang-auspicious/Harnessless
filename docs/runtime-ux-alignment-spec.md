# Harnessless Runtime Normalization, Host Control-Plane & Workspace UX Specification

> **Document Purpose**: Reframe and specify the full-stack (backend runtime + frontend interaction) upgrade across all 10 workspace surface requirements while keeping native CLIs (`pi`, `codex`, `claude`) as first-class execution engines across all models.

---

## Part 1: Domain Reframe & Expert Vocabulary

### Problem Framing Disambiguation

Two intertwined engineering problems sit beneath the visual defects:

1. **Model-Agnostic Host Control-Plane & Canonical Stream Normalization (Backend)** — Different native CLIs (`pi`, `codex`, `claude`) expose asymmetric tool surfaces, multimodal input flags, reasoning streams, and background-task semantics. Wrapping them safely without building a synthetic agent runtime requires separating **native coding execution** from **host-orchestrated capabilities** (session launching, turn wrap-up gates, background task registries, media persistence, and Git/PR status projection).
2. **Spatial & Progressive-Disclosure Workbench Ergonomics (Frontend)** — Long-running multi-agent engineering sessions need high information density without visual clutter: resumable child-session cards, inline reasoning interleaved with tool stacks, borderless media grids with hover previews and modal carousels, a dedicated background-task side drawer, turn-continuation prompt settling, and a resizable dual-pane split workspace.

### Ranked Core Terminology

1. **Model Context Protocol (MCP) Host Control-Plane Bridge** ([modelcontextprotocol.io](https://modelcontextprotocol.io/)) — Standard JSON-RPC client/server protocol used to inject host-owned orchestration tools (`start_session`, `turn_wrap_up`, `background_tasks`) into native CLIs (`pi`, `codex`, `claude`) without modifying or replacing their native coding loops.
2. **Canonical Event Envelope & Projection (Event Sourcing / CQRS)** ([martinfowler.com/eaaDev/EventSourcing.html](https://martinfowler.com/eaaDev/EventSourcing.html), [martinfowler.com/bliki/CQRS.html](https://martinfowler.com/bliki/CQRS.html)) — Normalizing heterogeneous CLI JSONL outputs (`thinking`, `tool_use`, `file_read`, `background_command`, `turn_wrap_up`, `session_compacted`) into one immutable event stream and deriving live UI read-models (sidebar rows, child-session launch cards, activity stacks) from that single source of truth.
3. **Human-in-the-Loop (HITL) Interrupt & Same-Turn Checkpoint Resume** ([docs.langchain.com/oss/python/langgraph/interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts)) — Pausing an execution turn on a structured `turn_wrap_up` or approval prompt, persisting the pending gate, and resuming continuation seamlessly inside the same logical turn without fragmenting conversation state.
4. **Content-Addressed / Disk-Backed Media Attachment Pipeline** ([developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage)) — Decoupling binary image storage (`<dataDir>/media/<id>.<ext>` served over `/api/v4/media/:id`) from lightweight draft metadata in `sessionStorage`, eliminating the 1 MiB quota ceiling and enabling native CLI multimodal forwarding (`pi @<file>`, `codex exec -i <file>`, `claude` image blocks).
5. **Progressive Disclosure & Activity Interleaving** ([nngroup.com/articles/progressive-disclosure/](https://www.nngroup.com/articles/progressive-disclosure/)) — Revealing concise summaries and inline reasoning (`precedingThinking`) within collapsible tool stacks by default, expanding full diffs, file line ranges (`Read main.ts (210–234)`), and image previews on demand.
6. **Accessible Modal Carousel Lightbox (`role="dialog"`, `aria-modal="true"`)** ([w3.org/WAI/ARIA/apg/patterns/dialog-modal/](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)) — Full-viewport dark scrim viewer with adjacent-slide edge peeks, keyboard navigation (`ArrowLeft`, `ArrowRight`, `Escape`), filename caption, and `M of N` pagination shared uniformly by user-sent and tool-read images.
7. **Hovercard Thumbnail Popover** — Lightweight elevated preview surface triggered on hover over trailing mini-thumbnails on collapsed multi-tool headers, showing an enlarged frame, filename, and `i of N` index before opening the full lightbox.
8. **Proportional Split-Pane Layout Manager (`fr` Weights & `role="separator"`)** ([w3.org/WAI/ARIA/apg/patterns/windowsplitter/](https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/)) — Dual-pane resizable workbench using normalized fractional weights, keyboard/pointer draggable gutter (`Alt` symmetric resize), and spatial drag-drop targets (`Open here`, `Split view`, `Swap`).
9. **Resumable Child Session State Machine** — Treating `failed` / `stopped` child threads as recoverable checkpoints rather than terminal dead-ends: opening the thread, rebinding its provider/model (`composerRun`), and continuing/retrying mutates the thread's active model, status, and summary in place and broadcasts updates back to parent launch cards.
10. **Non-Blocking Worktree PR Status Projection** — Asynchronous background polling of local `git`/`gh` metadata per branch/worktree (`open`, `draft`, `queued`, `merged`, `closed`, PR number & URL) cached in the thread projection without blocking message delivery.

### Borrowed Concepts from Neighboring Fields

1. **OS Process Supervision & Multiplexers (`tmux` / `systemd` job tables)** — Long-running background shell commands and spawned subagents belong to a dedicated supervisor registry with lifecycle states (`running`, `completed`, `failed`, `stopped`), inline status receipts in the main timeline, and a slide-over task inspector drawer with live log tailing and termination controls.
2. **IDE Workbench Split & Command-Palette Choreography (VS Code / JetBrains)** — Thread rows expose a full spatial context menu (`Open PR [G]`, `Open in > Split view [1] / New window [2] / Cursor [3] / VS Code [4] / Explorer [5]`, `Pin [P]`, `Fork [F]`, `Nest under`, `Keep computer awake`) with consistent numeric/letter mnemonics and zero-latency pane splitting.
3. **Editorial Contact-Sheet Media Layout (Photography / DAM tools)** — User-sent images render as a clean 2-column right-aligned rounded contact sheet directly above the text bubble without chrome footers or redundant zoom buttons; tool-read images collapse to compact right-aligned mini-thumbnails on the read row and summary header.

### Blind Spots & Architectural Risks to Guard Against

1. **Host Tool Injection Safety**: Injecting host MCP tools into `pi`/`codex` must NEVER break non-interactive JSON/stream parsing or leave orphaned stdio child processes on Windows. Use a lightweight loopback HTTP/MCP bridge wired directly to the already-running Harnessless daemon (zero extra persistent daemons) with per-run bearer token + workspace scope validation.
2. **Path Traversal & Media Hygiene**: `/api/v4/media/:id` must strictly validate opaque UUID/hex IDs, enforce MIME sniffing (`png`, `jpeg`, `webp`, `gif`) and 12 MiB cap, and never accept arbitrary filesystem paths from renderer inputs.
3. **Split-View State Isolation**: Each split pane must maintain independent active thread/session selection, scroll position, and draft state so typing or streaming in Pane A never clobbers Pane B.
4. **Offline / Non-Git Graceful Degradation**: Workspaces without `.git` or without `gh` CLI authenticated must degrade silently to `pullRequest: null` with zero console or HTTP errors.

---

## Part 2: Complete Backend + Frontend Specification (10-Item Parity Checklist)

### Item 1 — Resumable Failed Child Threads & Live Model/Status Sync (Target Ref #1)

- **Backend**:
  - Add `modelLabel?: string` and `pullRequest?: ThreadPullRequestMeta | null` to `SwarmThreadRecord` and `UnifiedThreadProjection` (backed by `model_label` / `pr_json` columns on `v4_swarm_threads` and `chief_threads` with safe additive SQLite migrations).
  - In `POST /api/v4/threads/:id/steer` (`v4-routes.ts`), `chief-thread-tools.ts`, and `swarm-engine.ts`:
    - Allow `action: 'continue' | 'retry'` on **failed**, **paused**, **stopped**, or **done** threads (never reject failed threads as terminal).
    - When `composerRun` specifies a new `cliId`/`model`, compute the canonical `modelLabel` (e.g. `Pi · deepseek-v4.1-flash`, `Codex · gpt-6-luna`), persist it onto both the thread row (`chief_threads` / `v4_swarm_threads`) AND its linked parent launch post (`v4_collab_posts.model_label`), clear stale `error`, transition `status` to `'running'`, and broadcast `v4.thread.updated` + `v4.post.updated` over SSE immediately.
    - When execution completes or updates its summary, sync the latest `summary`, `status`, and `modelLabel` back to the parent launch card in real time.
- **Frontend**:
  - `BotWorkGroup.tsx` & `ClaudeSessionLaunchCard.tsx`:
    - Always resolve the displayed `meta` model label from `thread.modelLabel ?? post.modelLabel` (preferring the live thread model so switching models inside the child thread updates the parent card immediately).
    - Clicking ANY child session card (including `state === 'failed'`) ALWAYS opens that child thread in `ThreadDrawerTab` (`canOpen = true`), where the user can inspect failure output, switch models in `ComposerRunControls`, and click Retry / send a continuation message.
    - Render optional Git PR badge (`GitPullRequest` green / `GitMergedSimple` purple) inline on the launch card when the child thread has an associated PR.

### Item 2 — Git PR Status Tracking & Sidebar/Card PR Icons (Target Ref #2)

- **Backend**:
  - Add `src/main/git/thread-pr-tracker.ts`: inspects the thread's branch/worktree via `git rev-parse --abbrev-ref HEAD` and `gh pr view --json number,state,isDraft,mergeQueueEntry,url,title` (bounded timeout, non-blocking cache, graceful `null` fallback for non-Git or offline repos).
  - Map PR state cleanly to `{ number, state: 'open' | 'draft' | 'queued' | 'merged' | 'closed', url, title }`.
  - Expose `pullRequest` on `UnifiedThreadProjection` and `SwarmThreadRecord`, plus `GET /api/v4/threads/:id/pr` and `POST /api/v4/threads/:id/open-pr` (opens PR URL via OS shell).
- **Frontend**:
  - Create `ThreadPrIcon` using existing `CdsIcon` glyphs:
    - `open` → `GitPullRequest` (green `--cds-git-added`)
    - `draft` → `GitPullRequestDraft` (muted secondary)
    - `queued` → `GitMergeQueue` (amber `--cds-git-modified`)
    - `merged` → `GitMergedSimple` (purple `--cds-git-merged`)
    - `closed` → `GitPullRequestClosed` (red `--cds-git-closed`)
  - Display `ThreadPrIcon` on sidebar thread rows (left of overflow `...` / activity dot) and on child session launch cards.

### Item 3 — Model-Agnostic Host Control-Plane & Native CLI Stream Wrapping

- **Architecture**:
  - Native CLIs (`pi`, `codex`, `claude`) remain 100% responsible for their native coding tools (`read`, `edit`, `write`, `bash`, `grep`, `glob`).
  - Host-only capabilities that `pi`/`codex` do not ship natively (`start_session`, `turn_wrap_up`, `background_tasks`) are exposed via a **Host Control-Plane Bridge** (`src/main/providers/host-control-plane-bridge.ts`):
    - Serves an MCP-compatible JSON-RPC endpoint on the running Harnessless daemon (`POST /api/v4/mcp/host-control`) plus a thin stdio MCP shim (`scripts/harnessless-mcp-bridge.mjs`) and a lightweight `pi` extension shim (`scripts/harnessless-pi-extension.mjs`) when host orchestration tools are enabled for a turn.
    - Injection per CLI via native flags only:
      - `pi`: `-e <extension-path>` (or native `pi mcp` config) registering `start_session`, `turn_wrap_up`, `list_background_tasks`
      - `codex`: `-c mcp_servers.harnessless.command="node" -c mcp_servers.harnessless.args="[...]"`
      - `claude`: `--mcp-config <temp-mcp.json>`
  - **Canonical Stream Wrapper**: All CLI JSONL parsers (`pi`, `codex`, `claude`) emit into one shared normalized structure on `ShellToolTrace` / `SlackTraceStep` / `PostAttachment`:
    - `precedingThinking?: readonly string[]` (reasoning segments captured right before each tool call)
    - `fileRead?: { path, displayPath, startLine?, endLine?, content?, imageUrl?, fileName? }`
    - `backgroundTask?: { taskId, description, command?, status, exitCode?, output?, kind: 'command' | 'subagent' }`
    - `wrapUp?: { id, question, summary, options: readonly WrapUpOption[], selectedOptionId?, settledAt? }`
    - `compaction?: { fromTokens: number, toTokens?: number }`

### Item 4 — Thinking Process Folded Inside Tool Cards

- **Backend**:
  - Capture reasoning/thinking deltas from ALL native CLIs:
    - `pi`: `thinking_delta` / `message.content[].type === 'thinking'`
    - `codex`: `reasoning` / `agent_reasoning` items in `--json` stream
    - `claude`: `thinking` content blocks in `stream-json`
  - Attach pending thinking text chronologically to the next tool call as `precedingThinking: string[]` (or emit as an interleaved reasoning cell inside the tool activity stack), so every model's chain-of-thought renders cleanly inside the same expandable tool card timeline.
- **Frontend (`ClaudeStreamCards.tsx`)**:
  - Split/interleave tool stacks whenever a tool step carries `precedingThinking?.length`:
    - Inside an expanded tool stack (and while streaming), render a crisp muted-italic reasoning step row (`claude-tool-thinking-row`) directly preceding the tool it motivated, with optional collapse/expand for multi-paragraph thoughts.
    - Also support a standalone collapsible thinking block when reasoning precedes pure text output without tool calls.

### Item 5 — User Image Attachments: Disk Persistence, Multimodal Forwarding & Clean 2-Col Grid (Target Refs #3, #4, #5)

- **Backend**:
  - Create `src/main/media/local-media-store.ts`: stores uploaded images under `<dataDir>/media/<id>.<ext>` with magic-byte MIME verification (`image/png`, `image/jpeg`, `image/webp`, `image/gif`), 12 MiB limit, and strict ID sanitization (`^[a-f0-9-]{12,64}$`).
  - Add daemon routes in `v4-routes.ts`:
    - `POST /api/v4/media` (accepts base64 or binary payload + `fileName` + `mimeType`, returns `{ id, url: '/api/v4/media/<id>', mimeType, fileName, fileSizeBytes, width?, height? }`)
    - `GET /api/v4/media/:id` (streams image with immutable cache headers & safe `Content-Type`).
  - Update `requirements-collab.ts` (`uploadedImageFiles` alongside `uploadedTextFiles`), `model-gateway.ts`, and `local-cli-discovery.ts`:
    - Resolve every user attachment with `kind === 'image'` (whether `/api/v4/media/:id` or legacy `data:image/...` base64) into a real local file path + MIME type (`inputImages`).
    - Forward `inputImages` natively per CLI:
      - `pi`: append `@<absPath>` arguments so `pi` natively loads the image into the multimodal prompt.
      - `codex`: pass `-i <absPath>` (repeatable) to `codex exec` / `codex exec resume`.
      - `claude`: include `{ type: 'image', source: { type: 'base64', media_type, data } }` blocks in stream-json user payload (or write temp file + reference when in `-p` mode).
      - HTTP API providers: include standard OpenAI `image_url` / Anthropic `image` content blocks.
- **Frontend**:
  - **Composer (`MasterChatPane.tsx`)**:
    - On file pick, drag-drop, or paste of an image, upload immediately to `POST /api/v4/media` (with instant local preview fallback only if offline) and store the compact `/api/v4/media/<id>` URL in `pendingAttachments` -> eliminates the 1 MiB `sessionStorage` draft cap warning completely!
    - Render composer image chips as compact, crisp rounded thumbnails (`56×56px` / `64×48px`) with a small hover `×` remove button in the top-right corner (no oversized square box, no cluttered filename footer).
  - **Sent User Message Image Grid (`MasterChatPane.tsx` & `RichMediaAttachment.tsx`)**:
    - Group consecutive `kind === 'image'` attachments on human messages into a clean **right-aligned 2-column rounded thumbnail grid** positioned **above** the user's text bubble (matching Target Ref #3):
      - Clean `12px` rounded corners, subtle `1px` hairline border, `object-fit: cover`, max 2 columns (`grid-template-columns: repeat(2, minmax(0, 1fr))`, or single-column framed thumbnail when only 1 image), zero caption footer bar, zero `🔍 大图` button.
      - Clicking any thumbnail opens the unified dark carousel lightbox (Item 8) scoped to all images in that message/conversation.
  - **Session Compaction Divider**: Render `Compacted session · from <N>K tokens` cleanly above subsequent messages when a compaction marker is present.

### Item 6 — Background Tasks Rail, Inline Background Command Rows, `turn_wrap_up` Continuation Card & Read Line Ranges (Target Ref #6)

- **Backend**:
  - Add `src/main/runtime/background-task-registry.ts`: tracks live & finished background shell commands and spawned subagents per session (`id`, `sessionId`, `kind: 'command' | 'subagent'`, `title`, `command`, `status: 'running' | 'completed' | 'failed' | 'stopped'`, `exitCode`, `outputTail`, `startedAt`, `endedAt`).
  - Expose `GET /api/v4/sessions/:id/background-tasks` and `POST /api/v4/sessions/:id/background-tasks/:taskId/stop`, and emit `v4.background_task.updated` SSE events + inline `background_command` trace items on posts.
  - Add `POST /api/v4/sessions/:id/wrap-up/:wrapUpId/respond`: marks a pending `turn_wrap_up` attachment as `settled` with the user's selected choice (`selectedOptionId`, `selectedLabel`) AND dispatches the continuation prompt seamlessly in the same logical turn (`inTurnContinuation: true`) without creating a broken error or jarring reset.
  - Populate `startLine` & `endLine` on `ConversationFileRead` whenever any CLI's `Read` tool supplies `offset`/`limit` or line bounds.
- **Frontend**:
  - **Inline Background Command Row**: Render `Background command failed · <desc>: exit code N` (crimson lead label, muted middle-dot & description) and `Background command completed · <desc>` as a sleek clickable row directly in the transcript; clicking opens the right-side **Background Tasks Drawer** focused on that task.
  - **Right-Side Background Tasks Drawer (`BackgroundTasksDrawer.tsx`)**: Toggleable from the top-right workbench bar (with active/failed badge count) or by clicking any background command row; lists running & finished background commands and subagents with status dots, elapsed time, expandable output tail, and Stop/Open actions.
  - **Turn Wrap-Up Continuation Card (`TurnWrapUpCard.tsx`)**:
    - **Pending (unanswered) state**: Renders with the exact approval-card visual grammar (`Needs your input` pill + rounded card header question + summary body + action buttons such as `Yes, continue` / `No, stop here`).
    - **Settled state** (after click): Smoothly transitions into the compact collapsible settled row (`Continue <topic>? v` with summary body + indented `• Yes, continue` receipt line) while the user's chosen option flows naturally into the continuing turn!
  - **File Read Line Ranges**: Render `Read main.ts (210–234) >` on `ClaudeStreamCards.tsx` read rows whenever `startLine` and `endLine` are present.

### Item 7 — Sidebar Thread Row Ergonomics, Fork/Child Nesting, Full Overflow Menu & 1:1 Split View (Target Ref #7)

- **Backend**:
  - Add thread metadata & lifecycle endpoints in `v4-routes.ts`:
    - `PATCH /api/v4/threads/:id/meta` (`pinned`, `unread`, `completed`, `title` rename, `section`, `parentThreadId` nesting, `archived`, `keepAwake`) persisted in SQLite (`v4_thread_user_meta` table) and projected onto `UnifiedThreadProjection`.
    - `POST /api/v4/threads/:id/fork` (forks a thread from its latest state, recording `forkedFromThreadId` and invoking `pi --fork` / `codex exec fork` where applicable).
    - `DELETE /api/v4/threads/:id` (archives or deletes thread cleanly).
    - `POST /api/v4/workspace/open-external` (opens workspace/worktree path in `cursor`, `vscode`, `explorer`, or spawns a `new-window` Electron BrowserWindow via IPC).
    - `POST /api/v4/power/keep-awake` (Electron `powerSaveBlocker.start('prevent-display-sleep')` toggle per thread).
- **Frontend**:
  - **Sidebar Thread Row Typography & Sizing (`StudioSidebar.tsx` + CSS)**:
    - Upgrade thread rows from cramped miniature lines to generous `--df-row-h: 32px`, `--df-row-font: 13.5px` / `14px`, crisp `8px` hover/selected pill radius, proper title truncation with fade, Git PR icon (`GitPullRequest` green / `GitMergedSimple` purple), subtle status dot, and clear visual hierarchy for nested child & forked threads (indented under parent with subtle connector & chevron toggle).
  - **Full Overflow Context Menu (`ThreadContextMenu.tsx`)**:
    - Hovering or right-clicking any thread row reveals `...` opening the exact structured menu with right-aligned shortcut hints and nested `Open in >` flyout:
      - `Open PR` (`G`) — shown/enabled when thread has a PR
      - `Open in >` submenu: `Split view` (`1`), `New window` (`2`), `Cursor` (`3`), `VS Code` (`4`), `Explorer` (`5`)
      - `Pin` (`P`) / `Mark as unread` / `Mark as completed` (`U`) / `Rename` (`R`) / `Fork` (`F`)
      - `Move to section >` / `Nest under >`
      - `Keep computer awake` (inline pill toggle switch)
      - `Archive` (`A`) / `Delete` (`D`, destructive red)
  - **1:1 Split View (`SplitWorkspaceLayout.tsx` in `ForgeStudioApp.tsx`)**:
    - Resizable 2-pane horizontal split (`paneA`, `paneB`) governed by normalized fractional weights (`weightA`, `weightB`, clamped `[0.25, 0.75]`).
    - Interactive `role="separator"` vertical splitter handle with hover highlight, pointer drag, double-click 50/50 reset, and `Alt`-drag symmetric behavior.
    - Drag-and-drop thread onto the workspace displays a translucent frosted `.dframe-drop-overlay` badge (`Open here` / `Split view` / `Swap`).
    - Each pane has its own header breadcrumb, active focus indicator, Swap/Close split button, and full independent chat/thread view.

### Item 8 — Tool-Read Image Thumbnails, Hover Popover & Full Dark Carousel Lightbox (Target Refs #8, #9, #10)

- **Backend**:
  - Whenever ANY CLI (`pi`, `codex`, `claude`) calls `Read` (or `image_view` / `image_generation`) on an image file (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`), resolve the file safely inside the workspace/dataDir, persist or serve it via `/api/v4/media/...` (or validated image data URL), and attach `{ imageUrl, fileName, displayPath }` to `fileRead` on the tool trace step.
- **Frontend**:
  - **Collapsed Read Image Row (Target Ref #8 top)**:
    - `Read Files.png >` displays a right-aligned compact rounded mini-thumbnail (`44×28px`, hairline border, `4px` radius) on the same row.
  - **Expanded Read Image Row (Target Ref #8 bottom)**:
    - `Read Files.png v` displays the relative file path line (`.isolated\fix-verification\screens\Files.png`) above a full-width rounded framed image preview; clicking the image opens the carousel lightbox.
  - **Collapsed Multi-Tool Batch Header + Hover Floating Card (Target Ref #9)**:
    - Collect all read/generated images from the tool batch and render trailing mini-thumbnails (`44×28px` each, up to 4 + `+N`) to the right of the summary text (`Ran 25 commands, read 4 files... +161 -7 > [thumb1] [thumb2]`).
    - Hovering a mini-thumbnail pops an elevated floating hovercard (`box-shadow`, `12px` radius, `max-width: 420px`) displaying the sharp preview image above a clean footer with filename on the left (`Files.png`) and `1 of 2` counter on the right; clicking opens the carousel lightbox at that exact index.
  - **Unified Dark Carousel Lightbox (`ImageCarouselLightbox.tsx`, Target Ref #10)**:
    - Full-viewport dark scrim (`rgba(10, 10, 12, 0.88)` + `backdrop-filter: blur(8px)`), `role="dialog"`, `aria-modal="true"`.
    - Top-right `×` close button.
    - Centered main image card with crisp rounded corners (`12px`) and shadow, flanked on the left and right edges by dimmed adjacent-image peek previews (`opacity: 0.45`, clickable to jump prev/next).
    - Bottom bar with filename on the bottom-left (`Files.png`) and interactive `< 4 of 5 >` pager centered at the bottom.
    - Full keyboard support (`ArrowLeft`, `ArrowRight`, `Escape`) and backdrop click to close.

---

## Part 3: Visual Verification & Regression Harness

- Maintain a persistent, repeatable visual verification fixture script (`scripts/verify-ui-parity.mjs`) that spins up an isolated Electron instance with `--remote-debugging-port=0`, `--user-data-dir=<isolated>`, and `--disable-gpu`, seeds all Wave 1 + Wave 2 canonical scenarios (tool cards, failed/resumed child threads, PR icons, thinking inside tools, user 2-col image grid, tool-read thumbnails + hovercard + dark carousel lightbox, background command row + right drawer, wrap-up pending & settled states, sidebar context menu + 1:1 Split View), asserts `0 console errors`, and captures Light + Dark `1440×900` evidence frames for every new UI feature we stack onto the studio.
