# Bot execution routing

This change addresses the saved-route and downstream dispatch failures reported against 32bce9a.

- Show the persisted CLI and model even when local discovery cannot use them. Let the user select a ready CLI and its native default, and surface save and launch failures.
- Use the target Bot manifest for delegated turns. Keep conversation route overrides local to the conversation that selected them.
- Use the official DeepSeek model IDs and preserve the historical Flash selection through a provider-specific alias. Keep OpenCode Go IDs separate.
- Verify the CLI route and persisted configuration with the existing Bot tests and an isolated Electron instance. Verify DeepSeek request compatibility and tool history through the existing API adapter.
- The live Bot acceptance pool currently excludes the DeepSeek official API. Propose adding `deepseek-flash` and `deepseek-v4-pro` for explicitly approved, isolated provider acceptance runs. Production selection and the existing benchmark model lock are separate concerns.

## Execution contract

The Bot manifest is the source of the saved route. The API route contains a provider ID, a key ID, the wire model ID, and the thinking setting. The gateway resolves the key from the existing provider record when a turn starts. This leaves the existing gateway SQLite credential migration as separate work.

A project conversation can select its own connection. A Bot task resolves the target Bot route when dispatched. Retries of failed tasks reuse the orchestration task ID and create a new dispatch with a fresh capability. The previous dispatch keeps its error and is fenced from completing the new attempt.

The DeepSeek route can generate Chief decisions through the existing Chief tool harness. Its Worker uses the Native API adapter with workspace-confined read and directory tools. Native CLI workers supply editing, shell commands, and scoped engineering verification. API Worker tool receipts carry the actual file tool outcome.

## Acceptance evidence

On Windows, the official DeepSeek catalog returned HTTP 200 with `deepseek-flash` and `deepseek-v4-pro`. A completion using `deepseek-v4.1-flash` returned HTTP 400 and named the two accepted IDs (request `9bcf5973-fe6f-4695-be96-919d5fca3305`). Both valid models returned streaming JSON with Thinking off. With Thinking on, both completed two sequential file reads and returned the sum 42 through the repository's Native API adapter.

Both models also returned non-streaming plain text and completed two streaming file reads with Thinking off.

In an isolated copy of the Arithmetic project state, PM task `task_f403703110db` produced a Pi-not-on-PATH failure in dispatch `dsp_6c0ea2ab2957`. After saving the Codex route, retry dispatch `dsp_77326b03502b` completed on `codex · gpt-6-luna` and returned `{"ok":true}`. The first dispatch kept its failed status and diagnostic.

The Electron CDP probe verified the unavailable Pi option, the single available Codex option, native default persistence after restart, and configured DeepSeek Pro persistence after restart. The Bot manifest stored the key reference.

The Arithmetic workspace's Chat, Flow, Files, Tasks, and Inbox were captured with no renderer console errors in light mode at 1440×900 and dark mode at 1280×720. Trial dispatches ran against isolated state copies. The original Arithmetic workspace has a clean Git status.

The parallel `worker-start` probe returned structured results for PM (`dsp_8238f018476c`) and Architecture (`dsp_f8ce38e59a11`), both on `codex · gpt-6-luna`. Chief-originated trials produced zero dispatches. The first Chief reply reported that it could not find the tool, and the trial requesting the host JSON protocol ended in a Codex request timeout.
