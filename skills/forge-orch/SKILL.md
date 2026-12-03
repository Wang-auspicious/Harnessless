---
name: forge-orch
description: >-
  Structured multi-agent CLI orchestration for Harnessless: runs, task DAGs,
  fenced dispatches, persistent SQLite actor mailbox, blocking ask/reply, and
  dual-layer AppThread/ProviderThread delta context handoff.
---

# Harnessless Multi-Agent Orchestration (CLI + Skill Discovery Stub)

This file is a thin discovery stub so command flags never drift from the runtime.
Load the version-matched CLI reference directly from the executable before running commands:

```bash
forge-orch skills get orchestration
```

If running from the repository checkout without a global bin link, invoke:

```bash
node dist/cli/forge-orch.mjs skills get orchestration
```

Always pass `--json` for machine-parsed agent calls and compose fan-out with standard shell pipes.
