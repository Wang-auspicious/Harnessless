# Bot model changes

The Bot settings route is the default for new work. A person can change it in Bot settings during an active turn. The change applies to subsequent executions. The in-flight request retains the route it started with.

A Bot may propose a different CLI or model for `bot_message`, `bot_wake`, `thread_spawn`, or `thread_steer`. The host compares the proposed route with the effective route and asks the person to confirm in Chat and Inbox before applying a change. The request identifies the target, the old and new route, the reason, and whether the change is saved as a default. Rejection, expiry, cancellation, and stale settings leave the preceding route intact. The Bot can continue by sending the operation again with its default route.

`bot_message` authorizes one delivery. Explicit thread routes apply to the named thread while the Bot settings on which the person approved them still match. `bot_wake` explicitly asks before saving a new default. Benchmark runs retain their mandatory model lock.

Dispatch cards show a model from a confirmed execution receipt. A proposed, queued, or failed-to-start call has no executed model. A native CLI that reports a different model for an explicit selection fails the turn with a diagnostic.

Chat keeps a live approval and its answer when a journal request started before that event returns afterward.

Acceptance covers approval and rejection before execution, a person editing settings while approval is pending, a stale or mismatched model from Codex, and the Chat and Inbox states in isolated Electron.
