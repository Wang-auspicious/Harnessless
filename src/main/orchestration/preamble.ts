export interface DispatchPreambleParams {
  readonly runId: string;
  readonly taskId: string;
  readonly dispatchId: string;
  readonly dispatchCapability: string;
  readonly taskSpec: string;
  readonly coordinatorHandle: string;
  readonly workerHandle: string;
  readonly cliCommand?: string;
  readonly handoffDelta?: string;
}

const HEARTBEAT_INTERVAL_MIN = 5;

export function buildDispatchPreamble(params: DispatchPreambleParams): string {
  const cli = params.cliCommand?.trim() || 'harnessless';
  const cap = params.dispatchCapability;
  const handoffSection = params.handoffDelta?.trim()
    ? `\n\n=== INCREMENTAL CONTEXT HANDOFF ===\n${params.handoffDelta.trim()}`
    : '';

  return [
    'You are a dispatched worker operating inside Harnessless multi-agent orchestration.',
    `Run ID: ${params.runId}`,
    `Coordinator handle: ${params.coordinatorHandle}`,
    `Worker handle: ${params.workerHandle}`,
    `Task ID: ${params.taskId}`,
    `Dispatch ID: ${params.dispatchId}`,
    '',
    'Communicate with the coordinator and teammates strictly through the CLI commands below.',
    '',
    '=== ORCHESTRATION CLI ===',
    '',
    '# 1. Report terminal completion ONCE (mandatory).',
    '# Include BOTH --task-id, --dispatch-id, and --dispatch-capability so stale retries are fenced.',
    `${cli} send --run ${params.runId} --from ${params.workerHandle} \\`,
    '  --type worker_done --subject "<short outcome>" \\',
    '  --body "<3-sentence summary: what changed, what was verified, what remains>" \\',
    `  --task-id ${params.taskId} --dispatch-id ${params.dispatchId} \\`,
    `  --dispatch-capability ${cap} --outcome succeeded \\`,
    '  --files-modified "path/a,path/b" --json',
    '',
    `# 2. Send a heartbeat every ${HEARTBEAT_INTERVAL_MIN} minutes while actively working.`,
    `${cli} send --run ${params.runId} --from ${params.workerHandle} \\`,
    '  --type heartbeat --subject "alive" \\',
    `  --task-id ${params.taskId} --dispatch-id ${params.dispatchId} \\`,
    `  --dispatch-capability ${cap} --json`,
    '',
    '# 3. Ask the coordinator or a teammate a blocking question and wait in-place.',
    '# Never spawn an interactive TUI prompt. On timeout, resume with --resume <message_id>.',
    `${cli} ask --run ${params.runId} --dispatch-id ${params.dispatchId} \\`,
    `  --from ${params.workerHandle} --question "<specific question>" \\`,
    '  --wait --timeout-ms 600000 --json',
    '',
    '# 4. Request approval for a canonical documentation edit or specification freeze.',
    `${cli} approval request --run ${params.runId} --dispatch-id ${params.dispatchId} --dispatch-capability ${cap}`,
    '  Add --request-id <stable-id> --command doc.block.edit --args <JSON with blockId and markdown>.',
    '  Add --wait to pause for the reply, or --wait --timeout-ms <ms> to stop waiting at a deadline.',
    '  Continue the protected operation only after approved. The runtime applies the requested command once.',
    '',
    '# 5. Escalate a blocker before completion:',
    `${cli} send --run ${params.runId} --from ${params.workerHandle} \\`,
    '  --type escalation --subject "Blocked: <reason>" --body "<details>" \\',
    `  --task-id ${params.taskId} --dispatch-id ${params.dispatchId} --json`,
    '',
    '# 6. Inspect your full CLI reference at any time:',
    `${cli} skills get orchestration`,
    handoffSection,
    '',
    '=== TASK ===',
    params.taskSpec.trim(),
  ].join('\n');
}
