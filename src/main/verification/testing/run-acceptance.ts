import {BrowserArtifacts, MAX_TEST_ARTIFACTS} from './executor.ts';
import type {EntryPreview} from './node-acceptance.ts';
import {verifyDocumentedStart} from '../../spec-workflow/static-entry-verification.ts';
import type {SessionPlanTaskItem} from '../../../shared/session-plan-types.ts';
import {dependencySource} from '../../bots/frozen-recovery.ts';
import {
  diagnoseAssertion,
  hasDiagnosis,
  type DiagnoseAssertion,
} from './assertion-diagnosis.ts';
import {projectSessionPlan} from '../../session/session-plan-projection.ts';
import {nodeExecutable} from '../sandbox/node-host.ts';
import {findChromiumBinary} from '../sandbox/chromium.ts';
import {authorizeVerificationRetry} from '../../orchestration/verification-budget.ts';
import {authorizeCodingRetry} from '../../orchestration/coding-budget.ts';
import type {RecoveryRequest} from '../../../shared/quality-acceptance.ts';
import {release} from 'node:os';
import {
  verificationBudget,
  classifyVerification,
  settleVerification,
  verificationFailure,
} from '../../orchestration/verification-budget.ts';
import {
  requireTrace,
  traceInputs,
  traceTable,
} from '../../spec-workflow/requirement-trace.ts';
import {reviewDocuments} from '../../spec-workflow/change-package-documents.ts';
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
import {
  codingBudget,
  frozenDispatch,
} from '../../orchestration/coding-budget.ts';
import {randomUUID} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {join} from 'node:path';
import type {FrozenExecution} from '../../spec-workflow/frozen-execution.ts';
import {
  bootstrapTestFile,
  frozenTestFiles,
  initialPackageMatches,
  nodeTestFiles,
  protectedTestPath,
  taskDependencies,
} from '../../spec-workflow/initial-verification.ts';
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
  extendsSuite,
  runCandidateTestSuite,
  suiteDigest,
} from '../testpilot-candidate.ts';
import {ForgeError} from '../../../shared/errors.ts';
import type {VerifiedEngineeringEdit} from '../../../shared/workspace-suite-types.ts';
import type {
  QualityAcceptanceCard,
  QualityFinding,
  QualityCriterion,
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

function missingCaseFile(
  evidence: QualityExecution,
  issue: QualityFinding,
  criterion: QualityCriterion,
  suites: ReturnType<typeof readAcceptancePlan>['suites'],
) {
  if (
    evidence.charge !== 'acceptance' ||
    evidence.decision !== 'FAIL' ||
    issue.kind !== 'verification' ||
    issue.owner !== 'qa-visual-verifier' ||
    issue.verification ||
    issue.test ||
    !issue.suite ||
    !criterion.required ||
    criterion.id !== issue.criterionId
  )
    return;
  const suite = suites.get(issue.suite);
  const entry = evidence.reports.find(r => r.key === issue.suite);
  const title = suite?.acceptanceCases[criterion.id];
  const file = suite?.files[0];
  if (
    !entry ||
    !suite ||
    !title ||
    !file ||
    suite.files.length !== 1 ||
    !bootstrapTestFile(file) ||
    !entry.testDigest ||
    evidence.testDigests?.[entry.key] !== entry.testDigest
  )
    return;
  const {report} = entry;
  if (
    report.framework !== suite.framework ||
    report.decision !== 'FAIL' ||
    report.passed ||
    report.timedOut ||
    report.exitCode !== 0 ||
    !report.cases.length ||
    report.defect?.category !== 'COVERAGE_GAP' ||
    report.defect.route !== 'testing' ||
    report.acceptance[criterion.id] !== 'not_run' ||
    !report.cases.every(
      c => c.status === 'passed' && c.file === file && c.name !== redact(title),
    )
  )
    return;
  const gaps = testFindings(evidence.id, [entry], [], suites, new Map(), []);
  if (gaps.some(g => g.id === issue.id && g.criterionId === criterion.id))
    return file;
}

export function repairLane(
  evidence: QualityExecution,
  issue: QualityFinding,
  criterion: QualityCriterion,
  scope: readonly string[],
  suites: ReturnType<typeof readAcceptancePlan>['suites'],
) {
  if (
    issue.verification ||
    !criterion.required ||
    criterion.id !== issue.criterionId ||
    !evidence.findings?.some(f => f.id === issue.id && !f.verification) ||
    evidence.decision === 'PASS'
  )
    return;
  const mapped = [...suites].filter(
    ([key, s]) =>
      (!issue.suite || key === issue.suite) &&
      Object.hasOwn(s.acceptanceCases, criterion.id),
  );
  if (!mapped.length) return;
  const missing = missingCaseFile(evidence, issue, criterion, suites);
  if (
    missing &&
    scope.includes(missing) &&
    scope.every(file => file === missing || !file.startsWith('tests/'))
  )
    return 'acceptance' as const;
  const failure =
    issue.test &&
    evidence.reports.find(
      r =>
        r.key === issue.suite &&
        r.report.acceptance[criterion.id] === 'failed' &&
        r.report.cases.some(
          c =>
            c.file === issue.test!.file &&
            c.name === issue.test!.name &&
            c.status === 'failed',
        ),
    )?.report;
  const independent =
    (evidence.decision === 'REVIEW_REQUIRED' &&
      (evidence.charge === 'formal' || evidence.charge === 'recheck') &&
      !!issue.openedRevision) ||
    (!!issue.diagnosisId &&
      failure?.decision === 'REVIEW_REQUIRED' &&
      (evidence.decision === 'REVIEW_REQUIRED' ||
        evidence.decision === 'FAIL') &&
      (evidence.charge === 'business' || evidence.charge === 'acceptance'));
  if (
    (independent &&
      issue.kind === 'implementation' &&
      issue.owner === 'core-builder') ||
    (evidence.charge === 'business' &&
      failure?.defect?.category === 'SOURCE_BUG')
  )
    return 'business' as const;
  if (
    ((independent &&
      issue.kind === 'verification' &&
      issue.owner === 'qa-visual-verifier') ||
      (evidence.charge === 'acceptance' &&
        failure?.defect?.category === 'TEST_BUG')) &&
    mapped.some(([, s]) =>
      s.files.some(
        f => scope.includes(f) && (!issue.test || f === issue.test.file),
      ),
    )
  )
    return 'acceptance' as const;
}

export class RunAcceptance {
  private readonly git: TaskGitCandidate;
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
      (workflow.userInput &&
        (workflow.userInput.sessionId !== session.id ||
          workflow.repoId !== session.repoId)) ||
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
        ...(workflow.userInput
          ? {
              source: workflow.userInput.digest,
              obligations: workflow.freezeManifest.effectiveDigest,
            }
          : {}),
        frozenAt: workflow.freezeManifest.frozenAt,
        plan: workflow.acceptancePlan,
        files: workflow.freezeManifest.files.filter(
          file => !/\/(?:tasks|evidence)\.md$/.test(file.relPath),
        ),
      }),
    };
  }

  async previewNode(
    sessionId: string,
    owner: SessionPlanTaskItem,
    signal?: AbortSignal,
  ) {
    const {workflowId, bindingId, fileScope, linkedThreadId, integratedTree} =
      owner;
    if (
      process.env.HARNESSLESS_ALLOW_TRUSTED_TESTPILOT !== '1' ||
      !workflowId ||
      !bindingId ||
      !fileScope ||
      !linkedThreadId ||
      !integratedTree
    )
      return;
    const resolve = () => {
      const session = this.store.v4.getSessionOrThrow(sessionId);
      const workflow = this.specs.getWorkflow(workflowId);
      const repo = session.repoId && this.store.getRepository(session.repoId);
      if (
        !repo ||
        session.sessionKind !== 'workspace' ||
        workflow.status !== 'handed_off' ||
        workflow.userInput?.sessionId !== sessionId ||
        workflow.repoId !== session.repoId ||
        !workflow.integrity?.ok ||
        rootKey(workflow.workspacePath) !== rootKey(session.workspacePath) ||
        rootKey(repo.localPath) !== rootKey(workflow.workspacePath)
      )
        return;
      const execution = boundTaskExecution(this.store, sessionId, {
        workflowId,
        taskId: bindingId,
        code: owner.id,
        frozenAt: workflow.freezeManifest?.frozenAt,
      });
      const cp = execution?.receipt;
      if (
        !cp ||
        execution.status !== 'ready' ||
        execution.id !== linkedThreadId ||
        cp.tree !== integratedTree ||
        !nodeTestFiles(cp.taskTest ?? '').length
      )
        return;
      const plan = frozenExecution(
        workflow,
        bindingId,
        fileScope,
        repo.verifyCommand,
      );
      const start = plan.entry?.scripts?.start;
      if (
        !plan.entry ||
        plan.entry.http ||
        !start ||
        !/^node (?:[\w-]+\/)*[\w-]+\.[cm]?js$/.test(start) ||
        !fileScope.includes(start.slice(5)) ||
        !plan.card.includes('npm start') ||
        plan.taskTest !== cp.taskTest ||
        plan.entry.command !== cp.command ||
        plan.fingerprint !== JSON.parse(cp.raw).fingerprint ||
        !plan.rows.some(
          t =>
            t.verifyCommand?.startsWith('npx playwright test ') &&
            taskDependencies(t, plan.rows).has(owner.id),
        )
      )
        return;
      return {root: repo.localPath, cp, start, entry: plan.entry};
    };
    const current = resolve();
    if (!current) return;
    const {root, cp, start, entry} = current;
    const key =
      'node-entry:' +
      sha256Canonical([sessionId, linkedThreadId, cp.eventId, cp.raw]);
    const load = () => this.store.getMeta<EntryPreview>(key);
    const saved = load();
    if (saved) return saved;
    const checked = await this.git.verifyTree(
      root,
      this.worktreesRoot,
      cp.commitSha,
      cp.tree,
      async cwd => {
        const manifest = join(cwd, 'package.json');
        if (
          !lstatSync(manifest).isFile() ||
          !initialPackageMatches(readFileSync(manifest, 'utf8'), entry)
        )
          return conflict('The frozen startup command changed.');
        return verifyDocumentedStart(this.runner, cwd, start.slice(5), {
          signal,
        });
      },
    );
    const result = checked.result;
    if (
      checked.inputsChanged ||
      result.exitCode !== 0 ||
      result.timedOut ||
      signal?.aborted ||
      resolve()?.cp.raw !== cp.raw
    )
      return conflict(
        '未取得同一集成候选的启动页实测，检查启动命令、页面资源及浏览器。',
      );
    const proof = JSON.parse(result.stdout);
    const images = new BrowserArtifacts();
    images.screenshot('startup-1280.png', proof.png);
    if (
      images.error ||
      !images.files.length ||
      proof.start !== start ||
      proof.status !== 200 ||
      typeof proof.browser !== 'string'
    )
      return conflict('启动页取证不完整。');
    return this.store.atomic(() => {
      const prior = load();
      if (prior) return prior;
      const receipt = {
        command: start,
        status: proof.status,
        browser: proof.browser,
        images: images.files,
      };
      this.store.setMeta(key, receipt);
      return receipt;
    });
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
          extension:
            cp.systemRepair?.lane === 'acceptance' &&
            wf.userInput &&
            typeof cp.systemRepair.evidenceId === 'string' &&
            typeof cp.systemRepair.issueId === 'string'
              ? {base: cp.base as string, files: frozen.task.scope!}
              : undefined,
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
        !bootstrapTestFile(file)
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
      production.some(protectedTestPath)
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
    if (binding.stage !== 'coding') {
      const budget = verificationBudget(this.orch.db, task.id);
      if (budget?.reason)
        return conflict('Verification budget: ' + JSON.stringify(budget));
      if (budget || !this.orch.getLatestDispatchForTask(task.id))
        return group?.maxAttempts ?? 3;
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

  async execute(
    taskId: string,
    dispatchId: string,
    signal?: AbortSignal,
    diagnose?: DiagnoseAssertion,
  ) {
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
    const environment = this.environment(plan);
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
    const overflow = new Set<string>();
    let revision = '';
    let tree = '';
    let decision: QualityExecution['decision'] = 'BLOCKED';
    let reason = '';
    try {
      const identity = await this.identity(
        workflow.workspacePath,
        session.id,
        binding,
      );
      ({revision, tree} = identity);
      if (binding.stage === 'system') {
        const currentReview = task.deps.some(dep => {
          if (this.orch.getTaskQuality(dep)?.stage !== 'review') return false;
          const review = this.attempts(dep)[0];
          return (
            review?.decision === 'PASS' &&
            review.revision === revision &&
            review.tree === tree &&
            review.specDigest === specDigest &&
            review.environment === environment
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
            const digest = await suiteDigest(this.git, checkout, suite.files);
            if (!digest)
              return conflict(
                `Test suite ${key} must contain tracked regular files.`,
              );
            const previousDigest = testDigests.get(key);
            if (
              previousDigest &&
              previousDigest !== digest &&
              !(
                identity.extension &&
                previous &&
                previous.revision === identity.extension.base &&
                previous.reports.some(
                  r => r.key === key && r.testDigest === previousDigest,
                ) &&
                (await extendsSuite(
                  this.git,
                  checkout,
                  previous.revision,
                  revision,
                  suite.files,
                  identity.extension.files,
                ))
              )
            )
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
              const index =
                files.length < MAX_TEST_ARTIFACTS
                  ? files.length
                  : artifact.mediaType === 'image/png'
                    ? files.findIndex(f => f.mediaType === 'application/zip')
                    : -1;
              if (index < 0) {
                if (artifact.mediaType === 'image/png') overflow.add(key);
                continue;
              }
              files[index] = {
                index,
                name: redact(artifact.name),
                mediaType: artifact.mediaType,
                sha256: artifact.sha256,
                suite: key,
                criteria: Object.keys(suite.acceptanceCases),
              };
              bytes[index] = Buffer.from(artifact.base64, 'base64');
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
        environment !== this.environment(plan) ||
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
            reason:
              'Candidate, tool environment or frozen plan changed during execution.',
            environment,
            charge: 'context',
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
      for (const key of overflow)
        missingScreens.set(
          key,
          'Missing visual evidence. The execution exceeded the 16-file screenshot limit.',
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
        if (
          (decision === 'REVIEW_REQUIRED' || decision === 'FAIL') &&
          diagnose &&
          current.integrated &&
          workflow.userInput &&
          !binding.candidateThreadId
        ) {
          const issue = await diagnoseAssertion(
            this.store,
            this.git,
            diagnose,
            current.integrated.executor,
            {
              sessionId: session.id,
              workflowId: workflow.id,
              revision,
              tree,
              specDigest,
              evidenceId: id,
            },
            workflow,
            plan,
            pending,
            reports,
          );
          if (issue) {
            const now = await this.identity(
              workflow.workspacePath,
              session.id,
              binding,
            );
            if (
              now.revision !== revision ||
              now.tree !== tree ||
              this.environment(plan) !== environment ||
              this.admit(task, binding).specDigest !== specDigest
            )
              return conflict('Candidate changed during failure diagnosis.');
            findings = findings.map(f => (f.id === issue.id ? issue : f));
            reason = issue.summary;
          }
        }
      } else {
        if (binding.stage === 'system' && workflow.userInput)
          requireTrace(workflow, reviewDocuments(workflow), 'tasks_and_test', {
            id,
            revision,
            tree,
            reports,
          });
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
        environment,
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
    const environment = this.environment(plan);
    const measurements = new Map<string, TableMeasurement>();
    for (const dep of task.deps) {
      const proof = this.latest(dep);
      if (
        proof?.revision !== revision ||
        proof.tree !== tree ||
        proof.environment !== environment ||
        proof.specDigest !== specDigest
      )
        continue;
      for (const result of proof.measurements ?? [])
        measurements.set(result.criterionId, result);
    }
    return {
      environment,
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
        environment: input.environment,
        charge: !matches
          ? 'context'
          : !valid
            ? 'protocol'
            : input.openFindings.length
              ? 'recheck'
              : 'formal',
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
    report: Omit<QualityExecution, 'finishedAt'>,
    files: readonly Buffer[],
  ) {
    const evidence: QualityExecution = {
      ...report,
      charge: report.charge ?? classifyVerification(report),
      finishedAt: new Date().toISOString(),
    };
    this.store.atomic(() => {
      const active = this.orch.getLatestDispatchForTask(evidence.taskId);
      if (
        active?.id !== evidence.dispatchId ||
        active.status !== 'dispatched' ||
        active.capabilityRevokedAt
      )
        return conflict('Inactive verification dispatch.');
      settleVerification(
        this.store.db,
        evidence.taskId,
        evidence.dispatchId,
        evidence.charge!,
        evidence,
      );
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

  recordInterruption(taskId: string, dispatchId: string, error: unknown) {
    const latest = this.orch.getLatestDispatchForTask(taskId);
    if (latest?.id !== dispatchId || latest.status !== 'dispatched') return;
    const reason = redact(
      error instanceof Error ? error.message : String(error),
    );
    const category =
      /Missing or incompatible independent model or session receipt/.test(
        reason,
      )
        ? 'protocol'
        : verificationFailure(reason);
    settleVerification(
      this.store.db,
      taskId,
      dispatchId,
      category,
      undefined,
      reason,
    );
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

  private pendingNodes(
    sessionId: string,
    workflow: ReturnType<SpecWorkflowService['getWorkflow']>,
  ) {
    const source = workflow.userInput;
    if (!source || !workflow.freezeManifest?.sourceDigest) return [];
    const expected = workflow.taskBindings ?? [];
    if (
      !expected.length ||
      expected.length !== workflow.handedOffTaskIds.length
    )
      return ['handoff'];
    const plan = projectSessionPlan(this.store, sessionId, {
      workspacePath: workflow.workspacePath,
      channelId: source.channelId,
    });
    const nodes = plan.phases.flatMap(p => p.tasks);
    return expected
      .filter(
        binding =>
          plan.changeId !== workflow.changeId ||
          binding.frozenAt !== workflow.freezeManifest?.frozenAt ||
          !workflow.handedOffTaskIds.includes(binding.taskId) ||
          !nodes.some(
            t =>
              !t.parentId &&
              t.workflowId === workflow.id &&
              t.id === binding.code &&
              t.bindingId === binding.taskId &&
              t.integratedTree &&
              t.acceptance?.state === 'passed',
          ),
      )
      .map(b => b.code);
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
          budget: verificationBudget(this.store.db, item.id),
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
          spec.specDigest !== evidence.specDigest ||
          evidence.environment !== this.environment(plan)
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
    const pendingNodes =
      status === 'REVIEW_REQUIRED' || status === 'APPROVED'
        ? this.pendingNodes(sessionId, workflow)
        : [];
    if (pendingNodes.length)
      status = status === 'APPROVED' ? 'STALE' : 'BLOCKED';
    let requirementTrace: string | undefined;
    if (workflow.userInput && workflow.integrity?.ok) {
      const current =
        status === 'APPROVED' ||
        status === 'REVIEW_REQUIRED' ||
        status === 'RETURNED';
      const trace = traceInputs(
        workflow,
        reviewDocuments(workflow),
        'tasks_and_test',
        current && evidence?.decision === 'PASS' ? evidence : undefined,
      );
      requirementTrace = traceTable(workflow, trace);
      if (
        trace.issues.length ||
        trace.digest !== workflow.freezeManifest?.effectiveDigest
      )
        status = 'STALE';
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
      ...(pendingNodes.length && status === 'BLOCKED' ? {pendingNodes} : {}),
      requirementTrace,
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

  directedRepairs(sessionId: string, workflowId: string) {
    const targets = this.store.db
      .prepare(
        `SELECT v.task,v.dispatch,v.evidence FROM orch_verification_budget v
       JOIN orch_tasks t ON t.id=v.task AND t.status='failed'
       JOIN orch_runs r ON r.id=t.run_id AND r.session_id=v.session AND r.status='active'
       JOIN orch_dispatches d ON d.id=v.dispatch AND d.task_id=t.id AND d.status='failed'
       WHERE v.session=? AND v.workflow=? AND v.charge IN ('formal','recheck','business','acceptance')
       AND v.evidence IS NOT NULL AND NOT EXISTS(SELECT 1 FROM orch_dispatches newer WHERE newer.task_id=t.id AND newer.attempt_number>d.attempt_number)`,
      )
      .all(sessionId, workflowId);
    return targets.flatMap(target => {
      const task = this.orch.getTask(String(target.task));
      const binding = task?.quality;
      const evidence = task && this.latest(task.id);
      if (
        !task ||
        !binding ||
        binding.workflowId !== workflowId ||
        binding.candidateThreadId ||
        binding.stage === 'coding' ||
        evidence?.id !== target.evidence ||
        !evidence ||
        evidence.dispatchId !== target.dispatch ||
        evidence.decision === 'PASS'
      )
        return [];
      const {plan, session, workflow, specDigest} = this.admit(task, binding);
      const repo = this.store.getRepository(session.repoId);
      const manifest = workflow.freezeManifest;
      if (
        !repo ||
        !manifest ||
        workflow.status !== 'handed_off' ||
        workflow.repoId !== repo.id ||
        workflow.userInput?.sessionId !== sessionId ||
        !manifest.sourceDigest ||
        specDigest !== evidence.specDigest ||
        evidence.environment !== this.environment(plan)
      )
        return [];
      return (evidence.findings ?? []).flatMap(issue => {
        const criterion = plan.criteria.find(
          c => c.id === issue.criterionId && c.required,
        );
        if (!criterion) return [];
        const missing = missingCaseFile(
          evidence,
          issue,
          criterion,
          plan.suites,
        );
        // Browser checks may cover an upstream criterion on a downstream card.
        const owners = workflow.taskBindings?.filter(b => {
          if (b.frozenAt !== manifest.frozenAt) return false;
          if (!missing) return b.code === criterion.taskId;
          const row = frozenDispatch(
            this.store.db,
            sessionId,
            repo.id,
            workflowId,
            b.taskId,
          );
          if (!row) return false;
          const scope: unknown = JSON.parse(String(row.scope_json));
          return Array.isArray(scope) && scope.includes(missing);
        });
        const origin = owners?.length === 1 ? owners[0] : undefined;
        if (
          !origin ||
          (issue.diagnosisId &&
            !hasDiagnosis(
              this.store,
              sessionId,
              workflowId,
              evidence,
              issue,
            )) ||
          issue.verification ||
          !workflow.handedOffTaskIds.includes(origin.taskId)
        )
          return [];
        const executor = boundTaskExecution(this.store, sessionId, {
          ...origin,
          workflowId,
        });
        if (!executor?.receipt) return [];
        const row = frozenDispatch(
          this.store.db,
          sessionId,
          repo.id,
          workflowId,
          origin.taskId,
        );
        if (row?.id !== executor.id) return [];
        const frozen = frozenExecution(
          workflow,
          origin.taskId,
          JSON.parse(String(row.scope_json)),
          repo.verifyCommand,
        );
        if (
          !frozen.entry ||
          frozen.fingerprint !== row.fingerprint ||
          (missing &&
            !frozen.testCases.some(
              s =>
                s.key === issue.suite &&
                s.files.includes(missing) &&
                Object.hasOwn(s.acceptanceCases, criterion.id),
            )) ||
          frozen.task.owner !== 'core-builder' ||
          !frozen.task.reqIds.includes(criterion.requirementId)
        )
          return [];
        const state = integrationState(
          this.store,
          repo.id,
          sessionId,
          frozen,
          repo.verifyCommandRevision ?? 0,
          repo.verifyCommand,
        );
        const head = state.latest;
        if (
          !head ||
          head.commit !== evidence.revision ||
          head.tree !== evidence.tree ||
          !state.checkpoints.some(
            c =>
              c.taskId === origin.taskId &&
              c.commit === executor.receipt!.commitSha,
          ) ||
          state.checkpoints.filter(c => c.taskId === origin.taskId).length >= 3
        )
          return [];
        const last = boundTaskExecution(this.store, sessionId, head);
        if (
          last?.receipt?.commitSha !== head.commit ||
          last.receipt.tree !== head.tree
        )
          return [];
        const lane = repairLane(
          evidence,
          issue,
          criterion,
          frozen.task.scope!,
          plan.suites,
        );
        if (
          !lane ||
          (lane === 'business' && !frozen.task.scope!.some(dependencySource))
        )
          return [];
        return [
          {
            threadId: executor.id,
            code: origin.code,
            taskId: origin.taskId,
            commit: head.commit,
            tree: head.tree,
            previousCommit: executor.receipt.commitSha,
            stageTaskId: task.id,
            evidenceId: evidence.id,
            issueId: issue.id,
            criterionId: criterion.id,
            lane,
            reason: issue.summary.slice(0, 1000),
          },
        ];
      });
    });
  }

  recoveryRequests(sessionId: string): RecoveryRequest[] {
    return this.pendingRecoveries({sessionId});
  }

  pendingRecoveries(
    scope: {sessionId: string} | {all: true},
  ): RecoveryRequest[] {
    const db = this.store.db;
    const pending = db
      .prepare(
        `SELECT r.session_id,d.id,d.task_id,d.run_id,coalesce(d.completed_at,d.created_at) created,
          d.last_failure,v.detail,v.charge,b.project,b.owner,b.failure,b.card,
          c.id thread_id,coalesce(b.workflow,v.workflow) workflow
        FROM orch_dispatches d JOIN orch_runs r ON r.id=d.run_id JOIN orch_tasks t ON t.id=d.task_id AND t.run_id=r.id
        JOIN v4_master_sessions s ON s.id=r.session_id AND s.session_kind='workspace'
        LEFT JOIN orch_coding_budget b ON b.dispatch=d.id AND b.task=t.id
        LEFT JOIN orch_verification_budget v ON v.dispatch=d.id AND v.task=t.id AND v.session=r.session_id
        LEFT JOIN chief_threads c ON c.orca_task_id=t.id AND c.dispatch_id=d.id AND c.session_id=r.session_id AND c.source_session_id=c.session_id AND c.repo_id=b.project AND c.bot_id=b.owner
        WHERE (? OR r.session_id=?) AND r.status='active' AND t.status IN ('failed','ready') AND d.status='failed'
        AND NOT EXISTS (SELECT 1 FROM v4_removed_conversations removed WHERE removed.session_id=s.id)
        AND ((b.project=s.repo_id AND c.id IS NOT NULL AND b.grant_reason IS NULL) OR (v.charge IS NOT NULL AND v.grant_reason IS NULL))
        AND d.id=(SELECT id FROM orch_dispatches WHERE task_id=t.id ORDER BY attempt_number DESC LIMIT 1)`,
      )
      .all(
        Number('all' in scope),
        'sessionId' in scope ? scope.sessionId : null,
      );
    const results: RecoveryRequest[] = [];
    for (const row of pending) {
      const taskId = String(row.task_id);
      const dispatchId = String(row.id);
      const budget = row.project
        ? codingBudget(db, taskId)
        : verificationBudget(db, taskId);
      if (
        !budget?.reason ||
        ![
          'RECOVERY_LIMIT',
          'FORMAL_LIMIT',
          'REVISION_LIMIT',
          'MANUAL_DIAGNOSIS',
          'NO_PROGRESS',
        ].includes(budget.reason)
      )
        continue;
      const sessionId = String(row.session_id);
      const session = this.store.v4.getSession(sessionId);
      if (!session?.repoId || !session.workspacePath) continue;
      const task = this.orch.getTask(taskId);
      if (!task?.quality || task.quality.workflowId !== row.workflow) continue;
      try {
        const {workflow} = this.admit(task, task.quality);
        const evidence = this.latest(taskId);
        const counts: Record<string, number> = {};
        let failure =
          row.detail || row.last_failure || row.failure || row.charge;
        if (row.project) {
          const bound = workflow.taskBindings?.find(
            item =>
              item.taskId === row.card &&
              item.frozenAt === workflow.freezeManifest?.frozenAt,
          );
          const repo = this.store.getRepository(session.repoId);
          if (!bound || !repo || workflow.status !== 'handed_off') continue;
          const dispatch = frozenDispatch(
            db,
            session.id,
            repo.id,
            workflow.id,
            bound.taskId,
          );
          if (
            !dispatch ||
            dispatch.id !== row.thread_id ||
            dispatch.dispatch !== dispatchId ||
            dispatch.task !== taskId ||
            dispatch.fingerprint !==
              frozenExecution(
                workflow,
                bound.taskId,
                JSON.parse(String(dispatch.scope_json)),
                repo.verifyCommand,
              ).fingerprint
          )
            continue;
          const event = db
            .prepare(
              "SELECT json_extract(data_json,'$.error') fault FROM chief_thread_events WHERE thread_id=? AND kind='worker-failed' AND json_extract(data_json,'$.dispatchId')=? ORDER BY id DESC LIMIT 1",
            )
            .get(row.thread_id!, dispatchId);
          failure = event?.fault || failure;
          for (const item of db
            .prepare(
              "SELECT COALESCE(failure,'candidate') category,COUNT(*) n FROM orch_coding_budget WHERE task=? GROUP BY failure",
            )
            .all(taskId))
            counts[String(item.category)] = Number(item.n);
        } else if ('used' in budget) {
          Object.assign(counts, budget.used);
          if (evidence?.dispatchId === dispatchId) failure = evidence.reason;
        }
        results.push({
          createdAt: String(row.created),
          sessionId,
          repoId: session.repoId,
          workflowId: workflow.id,
          taskId,
          runId: task.runId,
          dispatchId,
          threadId: row.thread_id ? String(row.thread_id) : null,
          project: session.workspacePath,
          title: task.title,
          limit: budget.reason,
          lane:
            budget.reason === 'RECOVERY_LIMIT'
              ? String(row.charge)
              : budget.lane,
          counts,
          candidates: budget.candidates,
          failure: redact(String(failure ?? budget.reason)).slice(0, 550),
          remaining: Math.min(budget.remaining.task, budget.remaining.workflow),
        });
      } catch {
        continue;
      }
    }
    return results;
  }
  recoveryDecision(
    sessionId: string,
    stopped: ReadonlySet<string>,
    kind: string,
    question: string,
  ) {
    if (kind !== 'authorization') return;
    const requests = this.recoveryRequests(sessionId).filter(
      r => r.threadId && stopped.has(r.dispatchId),
    );
    return requests.find(
      r =>
        (requests.length === 1 && question.includes(r.limit)) ||
        (question.includes(r.threadId!) &&
          /重试|恢复|续派|追加|retry|resume/i.test(question)),
    );
  }

  grantRecovery(
    input: Pick<
      RecoveryRequest,
      | 'sessionId'
      | 'repoId'
      | 'taskId'
      | 'workflowId'
      | 'threadId'
      | 'dispatchId'
      | 'runId'
    >,
  ) {
    return this.store.atomic(() => {
      const request = this.recoveryRequests(input.sessionId).find(
        r =>
          r.repoId === input.repoId &&
          r.runId === input.runId &&
          r.taskId === input.taskId &&
          r.workflowId === input.workflowId &&
          r.threadId === input.threadId &&
          r.dispatchId === input.dispatchId,
      );
      if (!request)
        return conflict('当前任务、授权范围或失败派工已变化，请刷新。');
      const apply = request.threadId
        ? authorizeCodingRetry
        : authorizeVerificationRetry;
      if (
        !apply(
          this.store.db,
          input.sessionId,
          input.taskId,
          input.dispatchId,
          'human: ' + request.limit + ' / ' + request.lane,
        )
      )
        return conflict('本次授权已失效。');
      return request;
    });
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

  canRecover(
    taskId: string,
    dispatchId: string,
    charge: 'protocol' | 'infrastructure',
  ) {
    const state = verificationBudget(this.store.db, taskId);
    return (
      state?.latest === dispatchId &&
      state.reason === 'ACTIVE_DISPATCH' &&
      state.remaining.task > 0 &&
      state.remaining.workflow > 0 &&
      state.used[charge] === 1
    );
  }

  async reusableRejection(sessionId: string, taskId: string) {
    const task = this.orch.getTask(taskId);
    const binding = this.orch.getTaskQuality(taskId);
    const evidence = this.latest(taskId);
    if (
      task?.status !== 'failed' ||
      !binding ||
      binding.stage === 'coding' ||
      this.orch.getRun(task.runId)?.sessionId !== sessionId ||
      !evidence?.charge ||
      !['formal', 'recheck', 'business', 'acceptance'].includes(
        evidence.charge,
      ) ||
      evidence.dispatchId !== this.orch.getLatestDispatchForTask(taskId)?.id
    )
      return;
    const {workflow, specDigest, plan} = this.admit(task, binding);
    const candidate = await this.identity(
      workflow.workspacePath,
      sessionId,
      binding,
    );
    if (
      candidate.revision === evidence.revision &&
      candidate.tree === evidence.tree &&
      evidence.specDigest === specDigest &&
      evidence.environment === this.environment(plan) &&
      evidence.decision !== 'PASS'
    )
      return evidence;
  }

  private environment(plan: ReturnType<typeof readAcceptancePlan>) {
    const frameworks = new Set([...plan.suites.values()].map(s => s.framework));
    const binary = (path: string | null) => {
      if (!path) return null;
      try {
        const file = statSync(path, {bigint: true});
        return [
          realpathSync(path),
          String(file.ino),
          String(file.size),
          String(file.mtimeNs),
          String(file.ctimeNs),
        ];
      } catch {
        return null;
      }
    };
    const tools: Record<string, unknown> = {
      platform: release(),
      host: process.versions.electron ?? 'cli',
      trusted: process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'] === '1',
      locale: [process.env.LANG ?? null, process.env.LC_ALL ?? null],
    };
    if ([...frameworks].some(f => f !== 'pytest'))
      tools.node = binary(this.runner.resolveExecutable(nodeExecutable()));
    if (frameworks.has('pytest'))
      tools.python = binary(
        this.runner.resolveExecutable(
          process.env['HARNESSLESS_TESTPILOT_PYTHON'] || 'python',
        ),
      );
    if (frameworks.has('playwright')) {
      tools.lock = process.env['HARNESSLESS_TESTPILOT_NPM_PIN'] ?? null;
      tools.browserPath = process.env.PLAYWRIGHT_BROWSERS_PATH ?? null;
      try {
        tools.chromium = binary(findChromiumBinary());
      } catch {
        tools.chromium = null;
      }
    }
    return (
      process.platform +
      '/' +
      process.arch +
      ' Node ' +
      process.versions.node +
      ' / ' +
      sha256Canonical(tools)
    );
  }

  async prepareRetry(sessionId: string, taskId: string) {
    const task = this.orch.getTask(taskId);
    const binding = this.orch.getTaskQuality(taskId);
    if (task?.status !== 'completed' || !binding || binding.stage === 'coding')
      return;
    const evidence = this.attempts(taskId)[0];
    if (!evidence) return;
    const {workflow, specDigest, plan} = this.admit(task, binding);
    const candidate = await this.identity(
      workflow.workspacePath,
      sessionId,
      binding,
    );
    if (
      (candidate.revision !== evidence.revision ||
        candidate.tree !== evidence.tree ||
        specDigest !== evidence.specDigest ||
        evidence.environment !== this.environment(plan)) &&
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
      if (action === 'approve') {
        const currentWorkflow = this.specs.getWorkflow(card.workflowId);
        if (this.pendingNodes(sessionId, currentWorkflow).length)
          return conflict(
            'Complete independent node checks on the current frozen candidate first.',
          );
        this.specs.recordRequiredAcceptance(card.workflowId, card.evidence!);
      }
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
