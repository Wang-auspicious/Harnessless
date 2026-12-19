import {
  boundTaskExecution,
  frozenExecution,
  integrationState,
} from '../../spec-workflow/frozen-execution.ts';
import {
  checkBatchReview,
  reviewParts,
  type BatchReply,
} from './review-batches.ts';
import {codingBudget} from '../../orchestration/coding-budget.ts';
import {randomUUID} from 'node:crypto';
import {lstatSync, realpathSync} from 'node:fs';
import {join} from 'node:path';
import type {FrozenExecution} from '../../spec-workflow/frozen-execution.ts';
import {frozenTestFiles} from '../../spec-workflow/initial-verification.ts';
import {sha256Canonical} from '../../core/canonical-json.ts';
import {TaskGitCandidate} from '../../git/task-git-candidate.ts';
import {scopesOverlap} from '../../core/glob-scope.ts';
import type {OrchestrationStore} from '../../orchestration/store.ts';
import type {OrchTaskRecord} from '../../orchestration/types.ts';
import type {ForgeStore} from '../../persistence/database.ts';
import type {SpecWorkflowService} from '../../spec-workflow/spec-workflow-service.ts';
import {readProjectDoc} from '../../spec-workflow/project-docs-workspace.ts';
import {checkDocAnnotationGate} from '../../spec-workflow/doc-review-annotations.ts';
import type {ISandboxProcessRunner} from '../sandbox/contracts.ts';
import {
  runCandidateTestSuite,
  TestPilotCandidate,
} from '../testpilot-candidate.ts';
import {ForgeError} from '../../../shared/errors.ts';
import type {VerifiedEngineeringEdit} from '../../../shared/workspace-suite-types.ts';
import type {
  QualityAcceptanceCard,
  QualityExecution,
  QualityHumanDecision,
  QualityTaskBinding,
  TableMeasurement,
} from '../../../shared/quality-acceptance.ts';
import {
  testFindings,
  screenshotGaps,
  redactEvidence as redact,
} from './quality-findings.ts';
import {measureTables} from './table-check.ts';
import {readAcceptancePlan} from './acceptance-plan.ts';

const conflict = (message: string): never => {
  throw new ForgeError('CONFLICT', message, 409);
};

const rootKey = (path: string) => {
  const resolved = realpathSync(path);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

export class RunAcceptance {
  private readonly git: TaskGitCandidate;
  private readonly testPilot: TestPilotCandidate;
  private readonly store: ForgeStore;
  private readonly orch: OrchestrationStore;
  private readonly specs: SpecWorkflowService;
  private readonly runner: ISandboxProcessRunner;
  private readonly worktreesRoot: string;

  constructor(
    store: ForgeStore,
    orch: OrchestrationStore,
    specs: SpecWorkflowService,
    runner: ISandboxProcessRunner,
    worktreesRoot: string,
  ) {
    this.store = store;
    this.orch = orch;
    this.specs = specs;
    this.runner = runner;
    this.worktreesRoot = worktreesRoot;
    this.git = new TaskGitCandidate(runner);
    this.testPilot = new TestPilotCandidate(runner);
  }

  private plan(task: OrchTaskRecord, binding: QualityTaskBinding) {
    const run = this.orch.getRun(task.runId);
    const session = run?.sessionId
      ? this.store.v4.getSession(run.sessionId)
      : null;
    const workflow = this.specs.getWorkflow(binding.workflowId);
    if (
      !session ||
      session.sessionKind !== 'workspace' ||
      !session.workspacePath ||
      rootKey(session.workspacePath) !== rootKey(workflow.workspacePath)
    )
      return conflict(
        'The Run and frozen QA plan must belong to the same workspace.',
      );
    const plan = readAcceptancePlan(
      workflow.acceptancePlan,
      workflow.requirements.map(item => item.reqId),
    );
    return {workflow, plan, session};
  }

  admit(task: OrchTaskRecord, binding: QualityTaskBinding) {
    const context = this.plan(task, binding);
    const {workflow, plan} = context;
    if (!workflow.freezeManifest || !workflow.integrity?.ok)
      return conflict('G0 requires an intact frozen acceptance plan.');
    const dependencies = task.deps.map(id => this.orch.getTaskQuality(id));
    if (dependencies.some(dep => dep?.stage === 'system'))
      return conflict('System acceptance is the terminal delivery task.');
    const matching = dependencies.filter(
      dep => dep?.workflowId === binding.workflowId,
    );
    const suite = binding.suite && plan.suites.get(binding.suite);
    if (
      binding.stage === 'module' &&
      (!suite || suite.level !== 'unit' || !task.deps.length)
    )
      return conflict(
        'G1 requires an approved unit suite and an implementation dependency.',
      );
    if (binding.stage === 'integration') {
      const group = plan.policy.groups.find(
        item => `@integration/${item.id}` === binding.suite,
      );
      if (
        !group ||
        !group.tasks.every(key =>
          matching.some(dep => dep?.stage === 'module' && dep.suite === key),
        ) ||
        !group.dependsOn.every(id =>
          matching.some(
            dep =>
              dep?.stage === 'integration' &&
              dep.suite === `@integration/${id}`,
          ),
        )
      )
        return conflict(
          'G2 requires all module and upstream integration gate dependencies.',
        );
    }
    if (binding.stage === 'system') {
      const intermediate = [...plan.suites].filter(
        ([key, suite]) =>
          suite.level === 'unit' || key.startsWith('@integration/'),
      );
      if (
        !matching.some(dep => dep?.stage === 'review') ||
        !intermediate.every(([key]) => matching.some(dep => dep?.suite === key))
      )
        return conflict(
          'G3 requires independent code review and all planned module and integration gates.',
        );
    }
    return {
      ...context,
      specDigest: sha256Canonical({
        version: 1,
        frozenAt: workflow.freezeManifest.frozenAt,
        plan: workflow.acceptancePlan,
        files: workflow.freezeManifest.files.filter(
          file => !/\/(?:tasks|evidence)\.md$/.test(file.relPath),
        ),
      }),
    };
  }

  async baseline(sessionId: string, workflowId: string) {
    const workflow = this.specs.getWorkflow(workflowId);
    const session = this.store.v4.getSession(sessionId);
    if (
      !workflow.freezeManifest ||
      !workflow.integrity?.ok ||
      session?.sessionKind !== 'workspace' ||
      !session.workspacePath ||
      rootKey(session.workspacePath) !== rootKey(workflow.workspacePath)
    )
      return conflict('An intact frozen plan in this workspace is required.');
    return (
      await this.identity(workflow.workspacePath, sessionId, {
        workflowId,
        stage: 'coding',
      })
    ).revision;
  }

  private async identity(
    root: string,
    sessionId: string,
    binding: QualityTaskBinding,
  ) {
    if (rootKey(await this.git.root(root)) !== rootKey(root))
      return conflict(
        'Register the candidate Git root as the project workspace.',
      );
    if (binding.candidateThreadId) {
      const thread = this.store.db
        .prepare('SELECT session_id, status FROM chief_threads WHERE id=?')
        .get(binding.candidateThreadId);
      const row = this.store.db
        .prepare(
          "SELECT json_extract(data_json, '$.artifact') AS artifact FROM chief_thread_events WHERE thread_id=? AND kind='worker-end' AND json_type(data_json, '$.artifact')='object' ORDER BY id DESC LIMIT 1",
        )
        .get(binding.candidateThreadId);
      const candidate =
        typeof row?.artifact === 'string'
          ? (JSON.parse(row.artifact) as VerifiedEngineeringEdit)
          : this.store.v4.getScopedEditArtifact(binding.candidateThreadId);
      if (
        thread?.session_id !== sessionId ||
        thread?.status === 'running' ||
        !candidate?.treeSha ||
        candidate.verification.exitCode !== 0
      )
        return conflict(
          'A verified candidate from this project thread is required.',
        );
      const revision = candidate.commitSha;
      const tree = (
        await this.git.git(root, ['rev-parse', `${revision}^{tree}`])
      ).trim();
      if (tree !== candidate.treeSha)
        return conflict('The recorded candidate tree is unavailable.');
      return {revision, tree};
    }
    const revision = (await this.git.git(root, ['rev-parse', 'HEAD'])).trim();
    const tree = (
      await this.git.git(root, ['rev-parse', `${revision}^{tree}`])
    ).trim();
    const dirty = await this.git.git(root, [
      'status',
      '--porcelain=v1',
      '--untracked-files=all',
    ]);
    const wf = this.specs.getWorkflow(binding.workflowId);
    const manifest = wf.freezeManifest;
    const session = this.store.v4.getSession(sessionId);
    if (manifest && session?.repoId && wf.taskBindings?.length) {
      const last = this.store.db
        .prepare(
          `SELECT t.id,t.worktree_path,t.scope_json,c.data_json,d.status,d.task_id,t.orca_task_id FROM chief_thread_events c JOIN chief_threads t ON t.id=c.thread_id LEFT JOIN orch_dispatches d ON d.id=t.dispatch_id
        WHERE c.kind='frozen-integration' AND t.repo_id=? AND t.session_id=? AND json_extract(c.data_json,'$.workflowId')=? AND json_extract(c.data_json,'$.frozenAt')=? ORDER BY c.id DESC LIMIT 1`,
        )
        .get(session.repoId, sessionId, wf.id, manifest.frozenAt);
      if (last) {
        const repo = this.store.getRepository(session.repoId);
        if (
          !repo ||
          rootKey(root) !== rootKey(repo.localPath) ||
          !wf.integrity?.ok ||
          last.status !== 'completed' ||
          last.task_id !== last.orca_task_id ||
          typeof last.worktree_path !== 'string'
        )
          return conflict('Missing completed frozen dispatch');
        const cp = JSON.parse(String(last.data_json));
        const frozen = frozenExecution(
          wf,
          cp.taskId,
          JSON.parse(String(last.scope_json)),
          repo.verifyCommand,
        );
        const state = integrationState(
          this.store,
          repo.id,
          sessionId,
          frozen,
          repo.verifyCommandRevision ?? 0,
          repo.verifyCommand,
        );
        const bound = boundTaskExecution(this.store, sessionId, {
          workflowId: wf.id,
          code: frozen.task.id,
          taskId: frozen.taskId,
          frozenAt: frozen.frozenAt,
        });
        const path = last.worktree_path;
        const allowed = new Set(manifest.files.map(f => '?? ' + f.relPath));
        if (
          !bound?.receipt ||
          bound.id !== last.id ||
          bound.receipt.raw !== last.data_json ||
          state.latest?.commit !== cp.commit ||
          !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(cp.commit) ||
          state.checkpoints.some(item => item.origin !== revision) ||
          dirty.split(/\r?\n/).some(line => line && !allowed.has(line)) ||
          rootKey(await this.git.commonDirectory(path)) !==
            rootKey(await this.git.commonDirectory(root)) ||
          (await this.git.git(path, ['rev-parse', 'HEAD'])).trim() !==
            cp.commit ||
          (
            await this.git.git(path, [
              'status',
              '--porcelain=v1',
              '--untracked-files=all',
            ])
          ).trim() ||
          (
            await this.git.git(root, ['rev-parse', cp.commit + '^{tree}'])
          ).trim() !== cp.tree
        )
          return conflict('Frozen integration receipt, base or tree changed');
        await this.git.git(root, [
          'merge-base',
          '--is-ancestor',
          revision,
          cp.commit,
        ]);
        return {
          revision: bound.receipt.commitSha,
          tree: bound.receipt.tree,
          integrated: {
            executor: bound.receipt.executor,
            command: bound.receipt.command,
            taskTest: bound.receipt.taskTest,
            output: redact(bound.receipt.output ?? ''),
            event: bound.receipt.eventId,
          },
        };
      }
    }
    if (dirty)
      return conflict('Candidate has staged, unstaged or untracked changes.');
    return {revision, tree};
  }

  admitCodingScope(
    task: OrchTaskRecord,
    binding: QualityTaskBinding,
    scope: readonly string[],
    bootstrap?: {
      frozen: FrozenExecution;
      worktree: string;
      prior: ReadonlySet<string>;
    },
  ) {
    const {plan, workflow} = this.admit(task, binding);
    const tests = [...plan.suites.values()].flatMap(suite => suite.files);
    const frozen = bootstrap?.frozen;
    const taskTests =
      frozen?.taskTest &&
      frozen.workflowId === workflow.id &&
      frozen.frozenAt === workflow.freezeManifest?.frozenAt &&
      frozen.task.owner === 'core-builder' &&
      frozen.taskTest === (frozen.initial?.command ?? frozen.task.verifyCommand)
        ? frozenTestFiles(frozen.taskTest)
        : [];
    const production = scope.filter(file => {
      if (
        !bootstrap ||
        !taskTests.includes(file) ||
        !tests.includes(file) ||
        !frozen?.task.scope?.includes(file) ||
        !/^tests\/[\w-]+\.(?:test|spec)\.[cm]?js$/.test(file)
      )
        return true;
      const owners = frozen.rows.filter(
        row => bootstrap.prior.has(row.id) && row.scope?.includes(file),
      );
      const extension = owners.length > 0;
      if (
        extension &&
        !owners.every(row =>
          frozenTestFiles(row.verifyCommand ?? '').includes(file),
        )
      )
        return true;
      if (
        !frozen.initial &&
        !frozen.task.deps.every(id => bootstrap.prior.has(id))
      )
        return true;
      return [workflow.workspacePath, bootstrap.worktree].some(
        root =>
          !root ||
          lstatSync(join(root, 'tests'), {
            throwIfNoEntry: false,
          })?.isSymbolicLink() ||
          (extension
            ? root === bootstrap.worktree &&
              !lstatSync(join(root, file), {throwIfNoEntry: false})?.isFile()
            : !!lstatSync(join(root, file), {throwIfNoEntry: false})),
      );
    });
    if (
      binding.stage !== 'coding' ||
      !production.length ||
      scopesOverlap(production, tests) ||
      production.some(path =>
        /(?:^|\/)(?:tests?|__tests__|e2e|(?:vitest|vite|jest|playwright)\.config\.[^/]+|pytest\.ini|conftest\.py|setup\.cfg|\.coveragerc)(?:\/|$)/i.test(
          path,
        ),
      )
    )
      return conflict(
        'Coding tasks require a production file scope outside independent tests and their configuration.',
      );
  }

  admitDispatch(task: OrchTaskRecord, binding: QualityTaskBinding) {
    const {plan} = this.admit(task, binding);
    const group = plan.policy.groups.find(
      item => `@integration/${item.id}` === binding.suite,
    );
    if (binding.stage === 'coding' && !group) {
      const budget = codingBudget(this.orch.db, task.id);
      if (budget?.reason)
        return conflict('Frozen coding budget: ' + JSON.stringify(budget));
      if (budget) return;
    }
    // A completed coding dispatch can only reopen via the separately bounded failed-checkpoint repair.
    if (binding.stage === 'coding' && task.status === 'completed') return;
    const latestPass = this.attempts(task.id).find(
      item => item.decision === 'PASS',
    );
    const accepted =
      latestPass && this.orch.getDispatch(latestPass.dispatchId)?.attemptNumber;
    const last =
      this.orch.getLatestDispatchForTask(task.id)?.attemptNumber ?? 0;
    if (
      last - Math.max(accepted || 0, this.orch.lastBreakerReset(task.id)) >=
      (group?.maxAttempts ?? 3)
    )
      return conflict(
        'The retry budget has been reached. Review the retained failure evidence before starting a new attempt.',
      );
  }

  private previousEvidence(
    sessionId: string,
    binding: QualityTaskBinding,
    specDigest: string,
  ): QualityExecution | undefined {
    const row = this.store.db
      .prepare(
        `
      SELECT a.report_json FROM orch_quality_attempts a
      JOIN orch_tasks t ON t.id=a.task_id JOIN orch_runs r ON r.id=t.run_id
      JOIN orch_task_quality q ON q.task_id=t.id
      WHERE r.session_id=? AND json_extract(q.binding_json,'$.workflowId')=?
      AND json_extract(q.binding_json,'$.stage')=?
      AND json_extract(q.binding_json,'$.suite') IS ?
      AND json_extract(q.binding_json,'$.candidateThreadId') IS ?
      AND json_extract(a.report_json,'$.specDigest')=?
      ORDER BY a.rowid DESC LIMIT 1`,
      )
      .get(
        sessionId,
        binding.workflowId,
        binding.stage,
        binding.suite ?? null,
        binding.candidateThreadId ?? null,
        specDigest,
      );
    return row
      ? (JSON.parse(String(row.report_json)) as QualityExecution)
      : undefined;
  }

  async execute(taskId: string, dispatchId: string, signal?: AbortSignal) {
    const task = this.orch.getTask(taskId);
    const binding = this.orch.getTaskQuality(taskId);
    if (
      !task ||
      !binding ||
      binding.stage === 'coding' ||
      binding.stage === 'review'
    )
      return null;
    const {workflow, specDigest, plan, session} = this.admit(task, binding);
    const startedAt = new Date().toISOString();
    const previous = this.previousEvidence(session.id, binding, specDigest);
    const testDigests = new Map(Object.entries(previous?.testDigests ?? {}));
    for (const prior of previous?.reports ?? [])
      testDigests.set(prior.key, prior.testDigest);
    let findings =
      previous?.findings?.filter(issue => !issue.verification) ?? [];
    const id = `qa-${randomUUID()}`;
    let measurements: QualityExecution['measurements'] = [];
    const reports: Array<QualityExecution['reports'][number]> = [];
    const files: Array<QualityExecution['files'][number]> = [];
    const bytes: Buffer[] = [];
    let revision = '';
    let tree = '';
    let decision: QualityExecution['decision'] = 'BLOCKED';
    let reason = '';
    try {
      ({revision, tree} = await this.identity(
        workflow.workspacePath,
        session.id,
        binding,
      ));
      if (binding.stage === 'system') {
        const currentReview = task.deps.some(dep => {
          if (this.orch.getTaskQuality(dep)?.stage !== 'review') return false;
          const review = this.attempts(dep)[0];
          return (
            review?.decision === 'PASS' &&
            review.revision === revision &&
            review.tree === tree &&
            review.specDigest === specDigest
          );
        });
        if (!currentReview)
          return conflict(
            'Independent code review must pass for the exact candidate and plan.',
          );
      }
      const group = plan.policy.groups.find(
        item => `@integration/${item.id}` === binding.suite,
      );
      const keys =
        binding.stage === 'system'
          ? [...plan.suites.keys()]
          : [binding.suite!, ...(group?.tasks ?? [])];
      const checked = await this.git.verifyTree(
        workflow.workspacePath,
        this.worktreesRoot,
        revision,
        tree,
        async checkout => {
          measurements = measureTables(
            checkout,
            plan.criteria.flatMap(c =>
              c.tableCheck &&
              keys.some(key =>
                Object.hasOwn(plan.suites.get(key)!.acceptanceCases, c.id),
              )
                ? [{criterionId: c.id, check: c.tableCheck}]
                : [],
            ),
          );
          for (const key of keys) {
            signal?.throwIfAborted();
            const suite = plan.suites.get(key);
            if (!suite) return conflict(`Missing regression suite ${key}.`);
            const digest = await this.testPilot.suiteDigest(
              checkout,
              suite.files,
            );
            if (!digest)
              return conflict(
                `Test suite ${key} must contain tracked regular files.`,
              );
            const previousDigest = testDigests.get(key);
            if (previousDigest && previousDigest !== digest)
              return conflict(
                `Independent test files changed for ${key}. Review and freeze the revised plan before retrying.`,
              );
            testDigests.set(key, digest);
            const {artifacts, ...report} = await runCandidateTestSuite({
              runner: this.runner,
              cwd: checkout,
              plan: suite,
              signal,
              blockedCommandPatterns: [],
            });
            const safeReport = {
              ...report,
              log: redact(report.log),
              cases: report.cases.map(item => ({
                ...item,
                name: redact(item.name),
              })),
              defect: report.defect && {
                ...report.defect,
                summary: redact(report.defect.summary),
              },
              browserDiagnostics: report.browserDiagnostics && {
                consoleErrors:
                  report.browserDiagnostics.consoleErrors.map(redact),
                networkErrors:
                  report.browserDiagnostics.networkErrors.map(redact),
              },
            };
            reports.push({key, testDigest: digest, report: safeReport});
            for (const artifact of artifacts ?? []) {
              if (files.length >= 16) break;
              files.push({
                index: files.length,
                name: redact(artifact.name),
                mediaType: artifact.mediaType,
                sha256: artifact.sha256,
                suite: key,
                criteria: Object.keys(suite.acceptanceCases),
              });
              bytes.push(Buffer.from(artifact.base64, 'base64'));
            }
          }
        },
      );
      const current = await this.identity(
        workflow.workspacePath,
        session.id,
        binding,
      );
      if (
        checked.inputsChanged ||
        current.revision !== revision ||
        current.tree !== tree ||
        this.admit(task, binding).specDigest !== specDigest
      )
        return this.save(
          {
            id,
            taskId,
            dispatchId,
            revision,
            tree,
            specDigest,
            startedAt,
            decision: 'BLOCKED',
            findings,
            testDigests: Object.fromEntries(testDigests),
            reason: 'Candidate or frozen plan changed during execution.',
            reports,
            files,
          },
          bytes,
        );
      const missingScreens = screenshotGaps(
        binding.stage === 'system'
          ? keys.filter(key => plan.suites.get(key)?.framework === 'playwright')
          : [],
        files,
      );
      findings = testFindings(
        id,
        reports,
        findings,
        plan.suites,
        missingScreens,
        measurements,
      );
      const pending = findings.filter(item => !item.verification);
      const failures = reports.filter(({report}) => !report.passed);
      if (failures.length || pending.length) {
        const states = failures.map(({report}) => report.decision);
        decision =
          states.some(s => s === 'BLOCKED' || s === 'SKIPPED') ||
          missingScreens.size ||
          measurements.some(m => m.decision === 'BLOCKED')
            ? 'BLOCKED'
            : states.includes('NOT_RUN')
              ? 'NOT_RUN'
              : states.includes('FAIL') ||
                  measurements.some(m => m.decision === 'FAIL')
                ? 'FAIL'
                : 'REVIEW_REQUIRED';
        reason =
          pending.length === 1
            ? pending[0]!.summary
            : `${pending.length} unresolved checks in ${new Set(pending.map(f => f.suite)).size} suites.`;
      } else {
        decision = 'PASS';
        reason = 'Required suites and mapped objective criteria passed.';
      }
    } catch (error) {
      reason = redact(error instanceof Error ? error.message : String(error));
    }
    return this.save(
      {
        id,
        taskId,
        dispatchId,
        revision,
        tree,
        specDigest,
        startedAt,
        decision,
        reason,
        findings,
        measurements,
        testDigests: Object.fromEntries(testDigests),
        reports,
        files,
      },
      bytes,
    );
  }

  async reviewInput(taskId: string) {
    const task = this.orch.getTask(taskId);
    const binding = this.orch.getTaskQuality(taskId);
    if (!task || binding?.stage !== 'review') return null;
    const {workflow, session, specDigest, plan} = this.admit(task, binding);
    const {revision, tree, integrated} = await this.identity(
      workflow.workspacePath,
      session.id,
      binding,
    );
    const base = workflow.grounding.probes.testsAndVcs.headSha;
    if (!base || !/^[\da-f]{7,64}$/i.test(base))
      return conflict('The frozen spec has no reviewable Git baseline.');
    const baseline = (
      await this.git.git(workflow.workspacePath, [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${base}^{commit}`,
      ])
    ).trim();
    const parts = await reviewParts(
      args => this.git.git(workflow.workspacePath, args),
      baseline,
      revision,
    );
    const visual = integrated
      ? this.store.getMeta<{
          receipt: unknown;
          images: unknown;
          finalCases: unknown;
        }>('visual-files:' + integrated.executor.workerId + ':' + tree)
      : undefined;
    const previous = this.previousEvidence(session.id, binding, specDigest);
    const openFindings = previous?.findings?.filter(f => !f.verification) ?? [];
    const repairs: Record<string, string> = {};
    let remaining = 30_000;
    for (const from of new Set(openFindings.map(f => f.openedRevision))) {
      if (!from || !/^[a-f0-9]{40,64}$/i.test(from) || from === revision)
        continue;
      const changes = await this.git.git(workflow.workspacePath, [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--unified=0',
        from,
        revision,
        '--',
      ]);
      remaining -= changes.length;
      if (remaining < 0 || /output truncated/i.test(changes))
        return conflict('Repair diff exceeds the independent review limit.');
      repairs[from] = redact(changes);
    }
    const measurements = new Map<string, TableMeasurement>();
    for (const dep of task.deps) {
      const proof = this.latest(dep);
      if (
        proof?.revision !== revision ||
        proof.tree !== tree ||
        proof.specDigest !== specDigest
      )
        continue;
      for (const result of proof.measurements ?? [])
        measurements.set(result.criterionId, result);
    }
    return {
      measurements: [...measurements.values()],
      previousEvidenceId: previous?.id,
      openFindings,
      repairs,
      revision,
      tree,
      specDigest,
      diff: parts[0]!,
      parts,
      integrated,
      visual,
      criteria: plan.criteria,
    };
  }

  async recordReview(
    taskId: string,
    dispatchId: string,
    input: NonNullable<Awaited<ReturnType<RunAcceptance['reviewInput']>>>,
    response: string | BatchReply[],
    startedAt: string,
  ) {
    const current = await this.reviewInput(taskId);
    const id = `qa-${randomUUID()}`;
    const matches =
      current?.revision === input.revision &&
      current.tree === input.tree &&
      current.specDigest === input.specDigest &&
      current.previousEvidenceId === input.previousEvidenceId &&
      sha256Canonical(current) === sha256Canonical(input);
    const {approved, valid, findings} = checkBatchReview(
      id,
      current ?? input,
      matches ? response : '',
    );
    const open = findings.filter(f => !f.verification);
    return this.save(
      {
        id,
        findings,
        taskId,
        dispatchId,
        revision: input.revision,
        tree: input.tree,
        specDigest: input.specDigest,
        startedAt,
        decision: approved ? 'PASS' : 'REVIEW_REQUIRED',
        reason: approved
          ? 'Independent reviewer approved the candidate diff.'
          : !matches
            ? 'Candidate, plan or previous review changed while reviewing.'
            : !valid
              ? 'Review response or resolution evidence could not be verified.'
              : open.length
                ? `${open.length} independent review findings remain open.`
                : 'Independent review requires follow-up.',
        reports: [],
        files: [],
      },
      [],
    );
  }

  private save(
    report: Omit<QualityExecution, 'finishedAt' | 'environment'>,
    files: readonly Buffer[],
  ) {
    const evidence: QualityExecution = {
      ...report,
      finishedAt: new Date().toISOString(),
      environment: `${process.platform}/${process.arch} Node ${process.versions.node}`,
    };
    this.store.atomic(() => {
      this.store.db
        .prepare('INSERT INTO orch_quality_attempts VALUES (?, ?, ?, ?, ?)')
        .run(
          evidence.id,
          evidence.taskId,
          evidence.dispatchId,
          evidence.decision,
          JSON.stringify(evidence),
        );
      const insert = this.store.db.prepare(
        'INSERT INTO orch_quality_files VALUES (?, ?, ?)',
      );
      files.forEach((bytes, index) => insert.run(evidence.id, index, bytes));
    });
    return evidence;
  }

  private attempts(taskId: string): QualityExecution[] {
    return this.store.db
      .prepare(
        'SELECT report_json FROM orch_quality_attempts WHERE task_id=? ORDER BY rowid DESC',
      )
      .all(taskId)
      .map(row => JSON.parse(String(row.report_json)) as QualityExecution);
  }

  latest(taskId: string): QualityExecution | undefined {
    const row = this.store.db
      .prepare(
        'SELECT report_json FROM orch_quality_attempts WHERE task_id=? ORDER BY rowid DESC LIMIT 1',
      )
      .get(taskId);
    return row
      ? (JSON.parse(String(row.report_json)) as QualityExecution)
      : undefined;
  }

  async card(
    sessionId: string,
    taskId: string,
  ): Promise<QualityAcceptanceCard> {
    const task = this.orch.getTask(taskId);
    const binding = this.orch.getTaskQuality(taskId);
    if (
      !task ||
      binding?.stage !== 'system' ||
      this.orch.getRun(task.runId)?.sessionId !== sessionId
    )
      throw new ForgeError(
        'NOT_FOUND',
        'No acceptance task in this project.',
        404,
      );
    const {workflow, plan} = this.plan(task, binding);
    const attempts = this.attempts(taskId);
    const stages = this.orch.listTasks(task.runId).flatMap(item => {
      const q = item.quality;
      if (!q || q.workflowId !== binding.workflowId || q.stage === 'coding')
        return [];
      const entry = this.latest(item.id);
      return [
        {
          taskId: item.id,
          stage: q.stage,
          suite: q.suite,
          decision: entry?.decision ?? ('NOT_RUN' as const),
          reason: entry?.reason,
          evidenceId: entry?.id,
          findings: (entry?.findings ?? []).map(f => {
            const criterion = plan.criteria.find(c => c.id === f.criterionId);
            if (!criterion) return f;
            const suites = [...plan.suites]
              .filter(([, suite]) =>
                Object.hasOwn(suite.acceptanceCases, criterion.id),
              )
              .map(([key]) => key);
            return {
              ...f,
              requirementId: criterion.requirementId,
              affectedSuites: f.suite ? [f.suite] : suites,
            };
          }),
        },
      ];
    });
    const history = attempts.flatMap(item => {
      const row = this.store.db
        .prepare(
          'SELECT decision_json FROM orch_quality_decisions WHERE evidence_id=?',
        )
        .get(item.id);
      return row
        ? [JSON.parse(String(row.decision_json)) as QualityHumanDecision]
        : [];
    });
    const evidence = attempts[0] ?? null;
    let status: QualityAcceptanceCard['status'] =
      evidence?.decision === 'REVIEW_REQUIRED'
        ? evidence.reports.some(item =>
            item.report.cases.some(test => test.status === 'failed'),
          )
          ? 'FAIL'
          : 'BLOCKED'
        : (evidence?.decision ?? 'NOT_RUN');
    if (
      !evidence &&
      stages.some(stage => stage.evidenceId && stage.decision !== 'PASS')
    )
      status = 'BLOCKED';
    if (evidence?.decision === 'PASS') {
      try {
        const spec = this.admit(task, binding);
        const candidate = await this.identity(
          workflow.workspacePath,
          sessionId,
          binding,
        );
        status =
          candidate.revision !== evidence.revision ||
          candidate.tree !== evidence.tree ||
          spec.specDigest !== evidence.specDigest
            ? 'STALE'
            : 'REVIEW_REQUIRED';
      } catch {
        status = 'STALE';
      }
      if (status === 'REVIEW_REQUIRED') {
        const decision = history.find(item => item.evidenceId === evidence.id);
        if (decision)
          status = decision.action === 'approve' ? 'APPROVED' : 'RETURNED';
        else if (task.status !== 'completed') status = 'BLOCKED';
      }
    }
    const worker =
      evidence &&
      this.store.db
        .prepare('SELECT id FROM chief_threads WHERE dispatch_id=?')
        .get(evidence.dispatchId);
    return {
      workflowId: binding.workflowId,
      project: workflow.projectName,
      changeId: workflow.changeId,
      taskId,
      runId: task.runId,
      stages,
      criteria: plan.criteria,
      visualNotApplicable: plan.visualNotApplicable,
      status,
      evidence,
      history,
      threadId: worker ? String(worker.id) : null,
      attempts: attempts.map(({id, decision, revision, finishedAt}) => ({
        id,
        decision,
        revision,
        finishedAt,
      })),
    };
  }

  async list(sessionId: string) {
    const tasks = this.store.db
      .prepare(
        `SELECT t.id FROM orch_tasks t JOIN orch_runs r ON t.run_id=r.id
      JOIN orch_task_quality q ON q.task_id=t.id WHERE r.session_id=? AND json_extract(q.binding_json, '$.stage')='system' ORDER BY t.rowid DESC LIMIT 20`,
      )
      .all(sessionId);
    return Promise.all(
      tasks.map(task => this.card(sessionId, String(task.id))),
    );
  }

  async prepareRetry(sessionId: string, taskId: string) {
    const task = this.orch.getTask(taskId);
    const binding = this.orch.getTaskQuality(taskId);
    if (task?.status !== 'completed' || !binding || binding.stage === 'coding')
      return;
    const evidence = this.attempts(taskId)[0];
    if (!evidence) return;
    const {workflow, specDigest} = this.admit(task, binding);
    const candidate = await this.identity(
      workflow.workspacePath,
      sessionId,
      binding,
    );
    if (
      (candidate.revision !== evidence.revision ||
        candidate.tree !== evidence.tree ||
        specDigest !== evidence.specDigest) &&
      evidence.dispatchId === this.orch.getLatestDispatchForTask(taskId)?.id
    )
      this.store.db
        .prepare(
          "UPDATE orch_tasks SET status='failed' WHERE id=? AND status='completed'",
        )
        .run(taskId);
  }

  async decide(
    sessionId: string,
    taskId: string,
    evidenceId: string,
    action: QualityHumanDecision['action'],
    note: string,
  ) {
    const card = await this.card(sessionId, taskId);
    if (
      card.status !== 'REVIEW_REQUIRED' ||
      card.evidence?.decision !== 'PASS' ||
      card.evidence?.id !== evidenceId ||
      (action === 'return' && !note.trim())
    )
      return conflict(
        'The current objective evidence and a valid human decision are required.',
      );
    if (action === 'approve') {
      const session = this.store.v4.getSession(sessionId);
      if (session?.workspacePath) {
        const docGate = checkDocAnnotationGate(session.workspacePath);
        if (!docGate.ok) {
          return conflict(
            `验收审批被拦截：项目文档仍有 ${docGate.openVetoCount + docGate.openBlockingCount} 条阻塞级批注未完成全员决议（${docGate.blockingIds.join(', ')}）。`,
          );
        }
      }
    }
    const decision: QualityHumanDecision = {
      action,
      note,
      evidenceId,
      at: new Date().toISOString(),
    };
    this.store.atomic(() => {
      const current = this.orch.getLatestDispatchForTask(taskId);
      if (
        current?.id !== card.evidence?.dispatchId ||
        this.orch.getTask(taskId)?.status !== 'completed'
      )
        return conflict('The acceptance attempt was superseded.');
      if (action === 'approve')
        this.specs.recordRequiredAcceptance(card.workflowId, card.evidence!);
      const inserted = this.store.db
        .prepare('INSERT OR IGNORE INTO orch_quality_decisions VALUES (?, ?)')
        .run(evidenceId, JSON.stringify(decision));
      if (!inserted.changes)
        return conflict('This evidence has already been reviewed.');
      if (action === 'return')
        this.store.db
          .prepare(
            "UPDATE orch_tasks SET status='failed' WHERE id=? AND status='completed'",
          )
          .run(taskId);
    });
    if (action === 'return')
      this.orch.sendMessage({
        runId: card.runId,
        fromHandle: 'human',
        type: 'decision_gate',
        subject: '验收退回修改',
        body: note,
        payload: {taskId, evidenceId, action},
      });
    return decision;
  }

  readDocument(
    sessionId: string,
    taskId: string,
    file: 'test.md' | 'evidence.md',
  ) {
    const task = this.orch.getTask(taskId);
    const binding = this.orch.getTaskQuality(taskId);
    if (
      !task ||
      binding?.stage !== 'system' ||
      this.orch.getRun(task.runId)?.sessionId !== sessionId
    )
      throw new ForgeError(
        'NOT_FOUND',
        'No acceptance task in this project.',
        404,
      );
    const {workflow} = this.plan(task, binding);
    const document = readProjectDoc(
      workflow.workspacePath,
      `docs/changes/${workflow.changeId}/${file}`,
    ).content;
    if (file === 'test.md') return document;
    const attempts = this.attempts(taskId);
    const rows = attempts.map(
      item =>
        `| ${item.id} | ${item.revision || '—'} | ${item.decision} | ${item.finishedAt} | ${item.files.length} |`,
    );
    return [
      document,
      '## TestPilot execution index',
      '',
      '| Evidence | Candidate | Outcome | Finished | Files |',
      '| --- | --- | --- | --- | --- |',
      ...rows,
    ].join('\n');
  }

  readFile(sessionId: string, evidenceId: string, index: number) {
    const row = this.store.db
      .prepare(
        `SELECT a.report_json, f.bytes FROM orch_quality_files f
      JOIN orch_quality_attempts a ON a.id=f.evidence_id JOIN orch_tasks t ON t.id=a.task_id
      JOIN orch_runs r ON r.id=t.run_id WHERE r.session_id=? AND f.evidence_id=? AND f.file_index=?`,
      )
      .get(sessionId, evidenceId, index);
    if (!row)
      throw new ForgeError(
        'NOT_FOUND',
        'Evidence file not found in this project.',
        404,
      );
    const {files} = JSON.parse(String(row.report_json)) as QualityExecution;
    return {file: files[index]!, bytes: row.bytes as Uint8Array};
  }

  readReport(sessionId: string, evidenceId: string): QualityExecution {
    const row = this.store.db
      .prepare(
        `SELECT a.report_json FROM orch_quality_attempts a
      JOIN orch_tasks t ON t.id=a.task_id JOIN orch_runs r ON r.id=t.run_id
      WHERE r.session_id=? AND a.id=?`,
      )
      .get(sessionId, evidenceId);
    if (!row)
      throw new ForgeError(
        'NOT_FOUND',
        'Evidence report not found in this project.',
        404,
      );
    return JSON.parse(String(row.report_json)) as QualityExecution;
  }
}
