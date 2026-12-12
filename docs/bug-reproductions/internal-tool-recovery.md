# Internal tool timeouts and review recovery

Windows investigation on 2026-12-12, based on main at eb3eebd. This is a partial engineering validation. Neither arithmetic site passed delivery.

## Reproduction and diagnosis

Use a SQLite backup of the desktop state in an isolated data directory. Preserve the original change folder, review history, native sessions and journal. Compare the native turn context with the journal for the same session and post. Count host prompts separately from Codex approval reviews and from negative business receipts.

The original V3 turn used Codex 0.177.1, gpt-6.2-sol, workspace-write, on-request and auto_review. The child approval reviewer was read-only. The host saw auto mode but had no persistent project grant. It independently asked for permission 18 times. Four prompts were answered. Fourteen expired before dispatch, including seven specification operations, two wakes, three messages and two inspections. Ground waited 90,008 ms and one wake waited 90,018 ms. The first review returned five blockers after 107,717 ms. Displayed model names alone cannot identify a provider.

Codex stdio crosses the authenticated loopback MCP bridge. Pi uses the extension tool-call route. The native API path bypasses persistent CLI acquisition. The host checks project identity, permission, arguments and stage before dispatch. The UI answers outstanding prompts. HTTP streaming keepalive must survive completion of the request body. A dropped MCP response gets one lookup against the original request and body in the live bridge. An unknown receipt requires status reconciliation. The in-memory cache does not survive restart.

## Checks and outcomes

- V3 used the original project directory and isolated copies of the state database. The test driver registered existing edits with the workflow service. R2 added two blockers. A Chief recovery turn produced further edits. Its seven-item revision request expired because the validator rejected matching change and workflow IDs together. The driver checked that receipt and the R2 state, applied the corrected authorization check and registered those proposals through the service. R3 reviewed the same SHA-256 digest beginning 2e84feb14756. Critic and architect explicitly approved seven IDs. PM and QA returned subsets with prose, which failed strict validation. The council lacked vendor independence. R3 was partial and all seven remain open. No state was copied into the daily database.
- In the fresh T3 project one original request reached two review rounds without a host prompt. Ground took 152 ms, Worker calls 81,648 and 46,020 ms, and revision registration 7 and 6 ms in the journal. Two initial and three new blockers remained open. Chief requested a decision. No follow-up was sent. This run preceded the final pending-reply and recovery-path changes.
- A separate live synchronous Bot wait expired after 300,023 ms. The runtime now rereads the stored turn and can attach a single asynchronous requester to the pending operation. Controlled state tests cover this handoff. A loopback proxy dropped the MCP response after a file write. The receipt returned the original JSON-RPC result with one write. Restart preserved the prior review and findings. Unattended continuation across restart remains unverified.
- Brownfield used a separate Harnessless clone. Repository probing and trace inspection hit approval deadlines. A draft candidate failed on Windows because Git interpreted a long revision expression as a path. The word timeout in the path also caused an incorrect diagnostic. On the same object, git show exited 128 and git cat-file blob read 3,374 bytes. A watchdog retry lacked the composer mode and inherited full access. This invalidates the original run for sandbox acceptance. After correction, a single test-driven recovery of the failed thread used workspace-write with auto_review and recorded draft-documents-written. The full Brownfield flow has not passed.
- No Pi executable was detected. The live runs used gpt-6-luna for the participating Bots. An auxiliary labeling attempt used an unavailable fallback during investigation. The fallback was removed. No live Pi or native API parity claim is made.

## Remaining gates

Use a supported second vendor for independent review and retain the existing T3 human sign-off. Verify the current digest before reviewing, require explicit votes for prior blockers and check the annotation gate. Keep the freeze, task handoff, TestPilot, required suites, independent QA and delivery checks in force. The earlier rounds, an approved subset or a successful Worker do not constitute release evidence.

Validation included lint, typecheck, build, 49 targeted tests and a real isolated Electron session at 1440 × 900. Chat, Flow, Files, Tasks and Inbox were captured without observed console errors. Native transcripts, screenshots and request identifiers stay local.
