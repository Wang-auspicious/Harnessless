export const ORCHESTRATION_CLI_VERSION = '1.0.0';

export const ORCHESTRATION_SKILL_STUB = `---
name: harnessless
description: >-
  Structured multi-agent CLI orchestration for Harnessless: runs, task DAGs,
  fenced dispatches, persistent SQLite actor mailbox, blocking ask/reply, and
  dual-layer AppThread/ProviderThread delta context handoff.
---

# Harnessless Multi-Agent Orchestration (CLI + Skill Discovery Stub)

This file is a thin discovery stub so command flags never drift from the runtime.
Load the version-matched CLI reference directly from the executable before running commands:

\`\`\`bash
harnessless skills get orchestration
\`\`\`

If running from the repository checkout without a global bin link, invoke:

\`\`\`bash
node dist/cli/harnessless.mjs skills get orchestration
\`\`\`

Always pass \`--json\` for machine-parsed agent calls and compose fan-out with standard shell pipes.
`;

export function buildOrchestrationSkillGuide(cli = 'harnessless'): string {
  return `# Harnessless Multi-Agent Orchestration Reference (v${ORCHESTRATION_CLI_VERSION})

## Architecture

1. **CLI + Skill Injection**: Zero preloaded MCP schema token tax. Agents compose fan-out directly in shell pipelines (\`git diff | jq | while read ... -> ${cli} dispatch\`).
2. **Persistent SQLite Actor Mailbox**: Every agent address has a durable sequence-ordered inbox. Coordinator consumption uses single-outstanding FIFO Deliveries fenced by \`consumer_generation\`.
3. **Two-Stage Crash & Stale-Write Defense**:
   - **Pre-dispatch Transactional Outbox**: \`dispatch\` writes \`orch_dispatches\` and \`effects_outbox\` in one SQLite transaction. Process crashes before spawning a worker are automatically recovered by the outbox worker.
   - **Post-dispatch Task/Dispatch Fencing**: Every attempt receives a unique \`dispatchId\` and SHA-256-hashed \`dispatchCapability\`. Stale workers reporting with an old dispatch ID are rejected cleanly and cannot overwrite a newer retry. Three consecutive failures circuit-break the task.
4. **Dual-Layer Thread Context Handoff**: \`AppThread\` stores the full user-facing turn ledger; \`ProviderThread\` tracks per-provider native session IDs, resume cursors, and \`last_synced_turn_seq\`. Switching Codex (turns 1-3) -> Claude Code (turns 4-5) -> Codex (turn 6) replays only missing turns 4-5 into the original Codex session.

## Commands

### Workspaces, Bots, Workers & Item Ledger
\`\`\`bash
${cli} repo list --json
${cli} worktree ps [--since 7d] [--bot <bot_id>] --json
${cli} bot list --json
${cli} bot chats [--bot <bot_id>] --json
${cli} bot work list [--bot <bot_id>] --json
${cli} bot item list [--bot <bot_id>] [--all|--status active|needs_you|working|done] --json
${cli} bot item show <uid> [--bot <bot_id>] --json
${cli} bot item add --title "<title>" --done-means "<criteria>" [--description "<details>"] [--bot <bot_id>] --json
${cli} bot item comment <uid> --text "<note>" [--bot <bot_id>] --json
${cli} bot item set <uid> --status <working|waiting|needs_you|done|canceled> [--note "<why>"] [--ask "<question>"] [--options "A,B"] [--bot <bot_id>] --json
${cli} bot item done <uid> [--bot <bot_id>] --json
${cli} orchestration worker-start --bot <bot_id> --title "<title>" --spec "<spec>" [--repo <repo_id>] [--item <uid>] --json
${cli} orchestration worker-list [--bot <bot_id>] --json
\`\`\`

### Runs
\`\`\`bash
${cli} run create --objective "<goal>" [--session <session_id>] [--bot <bot_id>] [--handle <handle>] --json
${cli} run list [--session <session_id>] --json
${cli} run show --run <run_id> --json
${cli} run takeover --run <run_id> --handle <new_handle> [--bot <bot_id>] --json
\`\`\`

### Task DAG & Fenced Dispatch
\`\`\`bash
${cli} task create --run <run_id> --title "<title>" --spec "<spec>" [--deps "task_a,task_b"] [--provider codex|claude-code|gemini-cli] --json
${cli} task list --run <run_id> [--ready] [--status <status>] --json
${cli} dispatch --run <run_id> --task <task_id> --provider <provider> --to <worker_handle> [--worktree <path>] [--thread <app_thread_id>] --json
${cli} dispatch fail --dispatch <dispatch_id> --error "<reason>" --json
\`\`\`

### Persistent Actor Mailbox & Blocking Ask/Reply
\`\`\`bash
${cli} send --run <run_id> --from <handle> [--to <handle>] --type <status|worker_done|heartbeat|escalation|handoff|question|decision_gate> --subject "<subject>" [--body "<body>"] [--task-id <id>] [--dispatch-id <id>] [--dispatch-capability <token>] [--outcome succeeded|failed] [--files-modified "a.ts,b.ts"] --json
${cli} check --run <run_id> [--ack <delivery_id>] [--generation <n>] [--peek] [--wait] [--timeout-ms 30000] --json
${cli} approval request --run <run_id> --dispatch-id <id> --dispatch-capability <token> --request-id <stable-id> --command <doc.block.edit|packet.spec.freeze> --args '<json>' [--wait] [--timeout-ms 120000] --json
${cli} approval status --run <run_id> --dispatch-id <id> --dispatch-capability <token> --id <approval_id> --json
${cli} ask --run <run_id> --dispatch-id <id> --from <handle> (--question "<q>" | --resume <msg_id>) [--options "opt1,opt2"] [--wait] [--timeout-ms 600000] --json
${cli} reply --id <msg_id> --from <handle> --body "<answer>" [--generation <n>] --json
\`\`\`

### Dual-Layer Context Handoff (AppThread <-> ProviderThread)
\`\`\`bash
${cli} handoff append --thread <app_thread_id> --role <user|assistant|system> --content "<text>" [--provider <provider>] [--bot <bot_id>] [--dispatch <dispatch_id>] --json
${cli} handoff plan --thread <app_thread_id> --provider <target_provider> --json
${cli} handoff commit --thread <app_thread_id> --provider <provider> --native-session <native_id> --through <turn_seq> [--ttl-ms 300000] --json
${cli} handoff spans --thread <app_thread_id> --json
\`\`\`

## Rules
- Never guess flags; re-run \`${cli} skills get orchestration\`.
- Always pass \`--task-id\`, \`--dispatch-id\`, and \`--dispatch-capability\` on \`worker_done\` and \`heartbeat\`.
- Always acknowledge a coordinator delivery with \`check --ack <delivery_id>\` after processing every message in the batch.
- Resume timed-out questions with \`ask --resume <msg_id>\` instead of duplicating the question.
`;
}
