import type {OrchestrationStore} from '../../orchestration/store.ts';
import type {ProviderKey, OrchTaskRecord} from '../../orchestration/types.ts';
import type {
  QualityTaskBinding,
  QualityExecution,
} from '../../../shared/quality-acceptance.ts';
import type {RequirementSpecWorkflow} from '../../../shared/spec-workflow.ts';
import {readAcceptancePlan} from './acceptance-plan.ts';
import type {RunAcceptance} from './run-acceptance.ts';

type ReviewInput = NonNullable<
  Awaited<ReturnType<RunAcceptance['reviewInput']>>
>;

export async function executeAcceptancePipeline(input: {
  workflow: RequirementSpecWorkflow;
  sessionId: string;
  title: string;
  retryRunId?: string;
  orch: OrchestrationStore;
  acceptance: RunAcceptance;
  qaProvider: ProviderKey;
  reviewProvider: ProviderKey;
  review: (
    data: ReviewInput,
    executions: readonly QualityExecution[],
  ) => Promise<string | import('./review-batches.ts').BatchReply[]>;
  signal?: AbortSignal;
}) {
  const {workflow, sessionId, orch, acceptance, signal} = input;
  const plan = readAcceptancePlan(
    workflow.acceptancePlan,
    workflow.requirements.map(r => r.reqId),
  );
  const workflowId = workflow.id;
  const revision = await acceptance.baseline(sessionId, workflowId);
  const runId =
    input.retryRunId ?? orch.createRun({sessionId, objective: input.title}).id;
  if (orch.getRun(runId)?.sessionId !== sessionId)
    throw Error('Unknown acceptance run in this session.');
  const existing = input.retryRunId ? orch.listTasks(runId) : [];
  const tasks: OrchTaskRecord[] = [];
  function stage(
    stage: QualityTaskBinding['stage'],
    title: string,
    deps: string[],
    suite?: string,
  ) {
    const candidate = existing[tasks.length];
    if (
      input.retryRunId &&
      (!candidate ||
        candidate.quality?.stage !== stage ||
        candidate.quality.workflowId !== workflowId ||
        candidate.quality.candidateThreadId ||
        candidate.quality.suite !== suite ||
        candidate.deps.length !== deps.length ||
        deps.some(d => !candidate.deps.includes(d)))
    ) {
      throw Error(
        'The retry must match the original acceptance workflow and dependency graph.',
      );
    }
    const task =
      candidate ??
      orch.createTask({
        runId,
        title,
        spec: title,
        deps,
        quality: {stage, workflowId, suite},
      });
    tasks.push(task);
    return task.id;
  }
  const coding = stage('coding', 'Implementation baseline · ' + revision, []);
  const modules = new Map<string, string>();
  for (const [key, suite] of plan.suites) {
    if (suite.level === 'unit' && !key.startsWith('@integration/'))
      modules.set(key, stage('module', 'Module QA · ' + key, [coding], key));
  }
  const integrations = new Map<string, string>();
  for (const group of plan.policy.groups) {
    const deps = [
      ...group.tasks.map(k => modules.get(k)!),
      ...group.dependsOn.map(g => integrations.get(g)!),
    ];
    integrations.set(
      group.id,
      stage(
        'integration',
        'Integration QA · ' + group.id,
        deps,
        '@integration/' + group.id,
      ),
    );
  }
  const objective = [...modules.values(), ...integrations.values()];
  const review = stage(
    'review',
    'Independent review · ' + workflow.changeId,
    objective.length ? objective : [coding],
  );
  const system = stage('system', 'System acceptance · ' + workflow.changeId, [
    ...objective,
    review,
  ]);
  if (existing.length > tasks.length)
    throw Error('Unexpected tasks in this acceptance run.');
  const executions: QualityExecution[] = [];
  for (const task of tasks) {
    signal?.throwIfAborted();
    if (task.deps.some(id => orch.getTask(id)?.status !== 'completed'))
      continue;
    const binding = task.quality!;
    if (task.status === 'completed') {
      await acceptance.prepareRetry(sessionId, task.id);
      if (orch.getTask(task.id)?.status === 'completed') {
        const latest = acceptance.latest(task.id);
        if (latest) executions.push(latest);
        continue;
      }
    }
    const isReview = binding.stage === 'review';
    const assigneeHandle = isReview
      ? 'bot:independent-critic'
      : 'bot:qa-visual-verifier';
    const {dispatch, dispatchCapability} = orch.dispatchTask({
      runId,
      taskId: task.id,
      providerKey: isReview ? input.reviewProvider : input.qaProvider,
      assigneeHandle,
      immediateStart: true,
      retryFailed: true,
    });
    let succeeded = false;
    try {
      if (binding.stage === 'coding') {
        succeeded = true;
        continue;
      }
      let evidence;
      if (isReview) {
        const data = await acceptance.reviewInput(task.id);
        if (!data) throw Error('No candidate for independent review.');
        const startedAt = new Date().toISOString();
        const response = await input.review(data, executions);
        evidence = await acceptance.recordReview(
          task.id,
          dispatch.id,
          data,
          response,
          startedAt,
        );
      } else evidence = await acceptance.execute(task.id, dispatch.id, signal);
      if (evidence) executions.push(evidence);
      succeeded = evidence?.decision === 'PASS';
    } finally {
      orch.sendMessage({
        runId,
        fromHandle: assigneeHandle,
        type: 'worker_done',
        subject: task.title,
        dispatchCapability,
        payload: {
          taskId: task.id,
          dispatchId: dispatch.id,
          outcome: succeeded ? 'succeeded' : 'failed',
        },
      });
    }
  }
  const card = await acceptance.card(sessionId, system);
  const stages = card.stages ?? [];
  const blocked = stages.filter(s => s.evidenceId && s.decision !== 'PASS');
  const rework = blocked.flatMap(s =>
    s.findings
      .filter(f => !f.verification)
      .map(issue => ({
        ...issue,
        stage: s.stage,
        taskId: s.taskId,
        evidenceId: s.evidenceId,
      })),
  );
  return {
    ok: card.status === 'REVIEW_REQUIRED' || card.status === 'APPROVED',
    runId,
    taskId: system,
    status: card.status,
    decision: blocked[0]?.decision ?? card.evidence?.decision ?? 'NOT_RUN',
    reason: blocked.map(s => s.reason).join(' · ') || card.evidence?.reason,
    evidenceId: card.evidence?.id ?? null,
    rework,
    suites: stages.map(s => ({
      stage: s.stage,
      key: s.suite,
      decision: s.decision,
      evidenceId: s.evidenceId,
      verified: s.findings.filter(f => f.verification).map(f => f.id),
    })),
  };
}
