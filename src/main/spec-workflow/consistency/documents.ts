import {sha256Canonical, sha256Text} from '../../core/canonical-json.ts';
import {renderPrdMarkdown} from '../requirements/markdown.ts';
import type {ChangeRecord, GraphNode} from '../../../shared/types.ts';
import type {
  ArtifactRef,
  ApprovedRequirementsBaseline,
  HamaArtifactRecord,
  MissionRecord,
} from '../../../shared/v3-types.ts';
import type {ForgeStore} from '../../persistence/database.ts';
import {publicTestEvidence} from '../../verification/testing/summary.ts';
import type {TestExecutionEvidence} from '../../../shared/testing-types.ts';
import type {QaPlanningRecord} from '../../verification/testing/qa-lead-agent.ts';
import {artifactRef, documentKind} from './admission.ts';
import type {ConsistencyReport} from './contracts.ts';
import type {EngineeringDesign} from './design.ts';

export const DOCUMENTS = [
  'requirement',
  'spec',
  'task',
  'test',
  'test-report',
  'traceability',
  'consistency-report',
  'change-impact-report',
] as const;
export type DocumentName = (typeof DOCUMENTS)[number];

export interface EngineeringDocument {
  name: DocumentName;
  approval: 'approved' | 'proposed' | 'recorded';
  upstream: readonly ArtifactRef[];
  sourceRevisions: Readonly<Record<string, string | null>>;
  structured: unknown;
  markdown: string;
  contentSha256: string;
}

const cell = (value: unknown) =>
  String(value ?? 'Unavailable')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, '<br>');
const table = (headers: string[], rows: readonly unknown[][]) =>
  [
    '| ' + headers.join(' | ') + ' |',
    '| ' + headers.map(() => '---').join(' | ') + ' |',
    ...rows.map(row => '| ' + row.map(cell).join(' | ') + ' |'),
  ].join('\n');
const list = (items: readonly string[]) =>
  items.length ? items.map(item => '- ' + item).join('\n') : '- None recorded';
const joined = (ids: readonly string[] | undefined) => ids?.join(', ') || '—';
const heading = (title: string, body: string) => '## ' + title + '\n\n' + body;

export function renderDesign(design: EngineeringDesign): string {
  return [
    heading('Repository ' + design.repoId, 'Origin: ' + design.origin),
    heading('Architecture', design.architecture),
    heading('Technology', design.stack),
    heading('Data model', design.dataModel),
    heading('Workflows', design.workflows),
    heading('Error handling', design.errorHandling),
    heading('Non-functional design', design.nonFunctionalDesign),
    table(
      [
        'Design ID',
        'Module',
        'Responsibility',
        'Interface and output',
        'FR/NFR',
        'Task dependencies',
        'File scope',
        'Source contracts',
      ],
      design.elements.map(item => [
        item.id,
        item.module,
        item.responsibility,
        item.contract,
        joined(item.requirementIds),
        joined(item.dependencies),
        joined(item.files),
        item.sourceContracts?.length
          ? JSON.stringify(item.sourceContracts)
          : '—',
      ]),
    ),
  ].join('\n\n');
}

export function writeDocument(
  store: ForgeStore,
  missionId: string,
  name: DocumentName,
  approval: EngineeringDocument['approval'],
  upstream: readonly ArtifactRef[],
  sourceRevisions: EngineeringDocument['sourceRevisions'],
  structured: unknown,
  markdown: string,
): HamaArtifactRecord<EngineeringDocument> {
  const kind = documentKind(name);
  const data: EngineeringDocument = {
    name,
    approval,
    upstream,
    sourceRevisions,
    structured,
    markdown,
    contentSha256: sha256Text(markdown),
  };
  const previous = store.hama.latestArtifact<EngineeringDocument>(
    missionId,
    kind,
  );
  return previous?.hash === sha256Canonical(data)
    ? previous
    : store.hama.writeArtifact(missionId, kind, data);
}

export function exportMarkdown(
  record: HamaArtifactRecord<EngineeringDocument>,
): string {
  const {data} = record;
  return [
    '---',
    'mission: ' + record.missionId,
    'artifact: ' + record.id,
    'type: ' + data.name,
    'revision: ' + record.revision,
    'generated: ' + record.createdAt,
    'approval: ' + data.approval,
    'payload_sha256: ' + record.hash,
    'markdown_body_sha256: ' + data.contentSha256,
    'structured_sha256: ' + sha256Canonical(data.structured),
    'upstream: ' + JSON.stringify(data.upstream),
    'source_revisions: ' + JSON.stringify(data.sourceRevisions),
    '---',
    '',
    data.markdown,
    '',
  ].join('\n');
}

export function writeRequirements(
  store: ForgeStore,
  mission: MissionRecord,
  baseline: ApprovedRequirementsBaseline,
) {
  return writeDocument(
    store,
    mission.id,
    'requirement',
    'approved',
    [baseline.approvedPrd],
    {},
    baseline,
    renderPrdMarkdown(baseline.prd, baseline),
  );
}

export function graphPlan(store: ForgeStore, changes: readonly ChangeRecord[]) {
  return changes.map(change => {
    const nodes = store.listGraphNodes(change.id);
    const edges = store.listGraphEdges(change.id);
    const scoped = nodes.filter(n => n.kind === 'task' || n.kind === 'ghost');
    const phase = (node: GraphNode) =>
      nodes.find(n => n.id === node.containerNodeId)?.title.split(':')[0] ?? '';
    return {
      changeId: change.id,
      repoId: change.repoId,
      base: change.baseCommitSha,
      verify: change.verifyCommand,
      changeDependencies: change.dependsOnChangeIds ?? [],
      tasks: scoped.map(node => ({
        id: node.id,
        code: node.code,
        phase: phase(node),
        title: node.title,
        description: node.description,
        requirementIds: node.requirementRefs ?? [],
        acceptanceIds: node.acceptanceRefs ?? [],
        files: node.fileScope,
        input: node.inputContract,
        output: node.outputContract,
        rationale: node.planningRationale,
        predecessors: edges
          .filter(e => e.targetNodeId === node.id && e.kind !== 'fail')
          .map(e => e.sourceNodeId),
        testing: node.testing,
        maxAttempts: node.maxAttempts,
      })),
    };
  });
}

export function writePlans(
  store: ForgeStore,
  mission: MissionRecord,
  changes: readonly ChangeRecord[],
  sources: EngineeringDocument['sourceRevisions'],
) {
  const graph = graphPlan(store, changes);
  const spec = store.hama.latestArtifact<EngineeringDocument>(
    mission.id,
    documentKind('spec'),
  );
  const designs = spec?.data.structured as
    readonly EngineeringDesign[] | undefined;
  const upstream = spec ? [artifactRef(spec)] : [];
  const tasks = graph.map(({tasks, ...change}) => ({
    ...change,
    tasks: tasks
      .filter(task => !task.testing)
      .map(task => ({
        ...task,
        designId: designs
          ?.find(d => d.repoId === change.repoId)
          ?.elements.find(el => el.taskKey === task.phase + '/' + task.code)
          ?.id,
        testTasks: tasks
          .filter(
            candidate =>
              candidate.testing?.developerCode === task.code ||
              candidate.testing?.integration?.tasks.includes(
                task.phase + '/' + task.code,
              ),
          )
          .map(test => test.id),
      })),
  }));
  const taskDoc = writeDocument(
    store,
    mission.id,
    'task',
    'proposed',
    upstream,
    sources,
    tasks,
    [
      '# Development plan',
      ...tasks.map(change =>
        heading(
          change.repoId + ' / ' + change.changeId,
          'Repository self-check: ' +
            (change.verify ?? 'Unavailable') +
            '\n\nChange dependencies: ' +
            joined(change.changeDependencies) +
            '\n\nTasks with satisfied dependencies may run concurrently when write scopes do not overlap.\n\n' +
            table(
              [
                'ID',
                'Task',
                'Design',
                'FR/NFR',
                'AC',
                'Predecessors',
                'Write scope',
                'Test tasks',
              ],
              change.tasks.map(task => [
                task.id,
                task.title,
                task.designId,
                joined(task.requirementIds),
                joined(task.acceptanceIds),
                joined(task.predecessors),
                joined(task.files),
                joined(task.testTasks),
              ]),
            ) +
            '\n\n' +
            change.tasks
              .map(
                task =>
                  '### ' +
                  task.id +
                  '\n\n' +
                  task.description +
                  '\n\nInput: ' +
                  (task.input ?? 'Unavailable') +
                  '\n\nCompletion and output: ' +
                  (task.output ?? 'Unavailable'),
              )
              .join('\n\n'),
        ),
      ),
    ].join('\n\n'),
  );

  const testing = graph.map(({tasks, ...change}) => {
    const qa = store.hama.latestArtifact<QaPlanningRecord>(
      mission.id,
      'engineering_qa',
      change.repoId,
    );
    return {
      ...change,
      policy: qa?.data,
      policyRef: qa ? artifactRef(qa) : null,
      tasks: tasks.filter(task => task.testing),
    };
  });
  const testDoc = writeDocument(
    store,
    mission.id,
    'test',
    'proposed',
    [
      artifactRef(taskDoc),
      ...testing.flatMap(plan => (plan.policyRef ? [plan.policyRef] : [])),
    ],
    sources,
    testing,
    [
      '# Test plan',
      'Task gates precede dependent development. Formal Bottom-Up integration uses real dependencies. Project regression precedes certification.',
      ...testing.map(change =>
        heading(
          change.repoId + ' / ' + change.changeId,
          [
            'Planning mode: ' + (change.policy?.origin ?? 'Unavailable'),
            change.policy?.strategy ?? 'Strategy unavailable.',
            'Environment: ' + (change.policy?.environment ?? 'Unavailable'),
            'Manual verification:\n' +
              list(
                change.policy?.manualVerification.map(
                  item => item.acceptanceId + ' — ' + item.procedure,
                ) ?? [],
              ),
            table(
              [
                'Test ID',
                'Development',
                'FR/NFR',
                'AC and cases',
                'Gate / framework',
                'Files',
                'Timing and dependencies',
                'Attempts',
              ],
              change.tasks.map(task => [
                task.id,
                task.testing?.developerCode,
                joined(task.requirementIds),
                JSON.stringify(task.testing?.suite.acceptanceCases),
                task.testing?.role +
                  ' / ' +
                  task.testing?.suite.framework +
                  ' / ' +
                  task.testing?.suite.level,
                joined(task.testing?.suite.files),
                (task.testing?.suite.afterCoding ? 'After coding. ' : '') +
                  joined(task.predecessors),
                task.maxAttempts,
              ]),
            ),
            ...change.tasks
              .filter(
                task =>
                  task.testing?.role === 'generation' ||
                  task.testing?.role === 'integration',
              )
              .map(task => {
                const suite = task.testing!.suite;
                return (
                  '### ' +
                  task.id +
                  '\n\n' +
                  [
                    suite.scenario,
                    suite.expectedBehavior,
                    'Line / branch coverage: ' +
                      (suite.minLineCoverage ?? 'N/A') +
                      ' / ' +
                      (suite.minBranchCoverage ?? 'N/A'),
                    suite.double
                      ? 'Test double: ' + JSON.stringify(suite.double)
                      : '',
                    task.testing?.integration
                      ? 'Bottom-Up group: ' +
                        JSON.stringify(task.testing.integration)
                      : '',
                  ]
                    .filter(Boolean)
                    .join('\n\n')
                );
              }),
          ].join('\n\n'),
        ),
      ),
    ].join('\n\n'),
  );
  return [taskDoc, testDoc];
}

export function renderConsistency(report: ConsistencyReport): string {
  return [
    '# Consistency report',
    'Check: ' +
      report.phase +
      '\n\nDecision: ' +
      report.decision +
      '\n\nPolicy: ' +
      report.policy +
      '\n\nChecked: ' +
      report.checkedAt +
      '\n\nStructural: ' +
      report.structural +
      '\n\nSemantic: ' +
      report.semantic +
      '\n\nExecution mode: ' +
      report.executionMode +
      '\n\nPlan fingerprint: ' +
      report.fingerprint,
    heading(
      'Inputs',
      list(
        report.documents.map(
          ref => ref.id + ' r' + ref.revision + ' ' + ref.hash,
        ),
      ),
    ),
    heading(
      'Findings',
      table(
        [
          'ID',
          'Category',
          'Severity',
          'Finding',
          'Evidence',
          'Owner',
          'Action',
          'Confidence',
        ],
        report.findings.map(item => [
          item.id,
          item.category,
          item.severity,
          item.description,
          joined(item.evidenceRefs),
          item.owner,
          item.action,
          item.confidence,
        ]),
      ),
    ),
    heading('Revision feedback', report.revisionFeedback ?? 'None recorded'),
    heading('Scope and limits', list(report.limits)),
  ].join('\n\n');
}

export function evidenceIsCurrent(
  report: TestExecutionEvidence,
  change: ChangeRecord,
  node: GraphNode | undefined,
  mission: MissionRecord,
  baseline: ApprovedRequirementsBaseline | null,
): boolean {
  return (
    mission.executionMode === 'live' &&
    report.executionMode === 'live' &&
    report.missionId === mission.id &&
    report.changeId === change.id &&
    report.repoId === change.repoId &&
    report.executionEpoch ===
      (change.executionEpoch ?? mission.executionEpoch) &&
    (report.sourceBaselineCommit ?? report.baseCommit) ===
      change.baseCommitSha &&
    Boolean(report.tree && report.suiteDigest) &&
    Boolean(
      baseline &&
      report.baseline?.id === baseline.id &&
      report.baseline.revision === baseline.revision &&
      report.baseline.sha256 === baseline.sha256,
    ) &&
    report.specDigest === sha256Text(change.specMarkdown) &&
    Boolean(
      node?.testing &&
      report.policyDigest ===
        sha256Canonical(node.testing.integration ?? node.testing.suite),
    )
  );
}

export function updateExecutionDocuments(
  store: ForgeStore,
  missionId: string,
): void {
  const mission = store.missions.getMission(missionId);
  if (!mission || !store.hama.getRun(missionId)) return;
  const baseline = mission.activeBaselineId
    ? store.hama.getBaseline(mission.activeBaselineId)
    : store.hama.getBaselineByMission(mission.id);
  if (!baseline) return;
  const changes = store.listChangesForMission(missionId);
  const spec = store.hama.latestArtifact<EngineeringDocument>(
    missionId,
    documentKind('spec'),
  );
  const plan = store.hama.latestArtifact<EngineeringDocument>(
    missionId,
    documentKind('test'),
  );
  const tasks = store.hama.latestArtifact<EngineeringDocument>(
    missionId,
    documentKind('task'),
  );
  const designs = spec?.data.structured as
    readonly EngineeringDesign[] | undefined;
  const sources = Object.fromEntries(
    changes.map(c => [c.repoId, c.baseCommitSha]),
  );
  const execution = changes.map(change => {
    const nodes = store.listGraphNodes(change.id);
    const reports = store.listTestExecutions(change.id).map(report => ({
      ...publicTestEvidence(report),
      current: evidenceIsCurrent(
        report,
        change,
        nodes.find(n => n.id === report.nodeId),
        mission,
        baseline,
      ),
    }));
    return {
      change,
      nodes,
      reports,
      checkpoints: store.listCheckpoints(change.id),
    };
  });
  const summaries = execution.map(({change, nodes, reports}) => ({
    changeId: change.id,
    status: change.status,
    gates: nodes
      .filter(n => n.testing && n.testing.role !== 'generation')
      .map(node => ({
        id: node.id,
        role: node.testing!.role,
        status: node.status,
        latest: reports.filter(r => r.nodeId === node.id).at(-1)?.id ?? null,
      })),
    reports: reports.map(({log: _log, ...report}) => report),
  }));
  const reportDoc = writeDocument(
    store,
    missionId,
    'test-report',
    'recorded',
    plan ? [artifactRef(plan)] : [],
    sources,
    summaries,
    [
      '# Test execution report',
      'Execution mode: ' + mission.executionMode,
      ...summaries.map(summary =>
        heading(
          summary.changeId,
          [
            'Change state: ' + summary.status,
            table(
              ['Gate', 'Level', 'Node state', 'Latest report'],
              summary.gates.map(g => [
                g.id,
                g.role,
                g.status,
                g.latest ?? 'NOT_RUN',
              ]),
            ),
            ...summary.reports.map(run => {
              const count = (status: string) =>
                run.cases.filter(test => test.status === status).length;
              return (
                '### ' +
                run.id +
                '\n\n' +
                [
                  'Result: ' +
                    run.decision +
                    (run.current ? '' : ' (evidence stale or incomplete)') +
                    ' · ' +
                    run.createdAt +
                    ' · ' +
                    run.durationMs +
                    ' ms',
                  'Framework and environment: ' +
                    run.framework +
                    ' / ' +
                    run.level +
                    ' · ' +
                    JSON.stringify(run.environment),
                  'Source tree: ' +
                    (run.tree ?? 'Unavailable') +
                    ' · Suite digest: ' +
                    (run.suiteDigest ?? 'Unavailable'),
                  'Cases passed / failed / skipped: ' +
                    [count('passed'), count('failed'), count('skipped')].join(
                      ' / ',
                    ) +
                    ' · Acceptance criteria not run: ' +
                    Object.values(run.acceptance).filter(
                      result => result === 'not_run',
                    ).length,
                  'Line / branch coverage: ' +
                    (run.coverage.lines ?? 'Unavailable') +
                    ' / ' +
                    (run.coverage.branches ?? 'Unavailable'),
                  'Acceptance results: ' + JSON.stringify(run.acceptance),
                  run.defect
                    ? 'Defect and rework route: ' + JSON.stringify(run.defect)
                    : '',
                  run.integration
                    ? 'Integration and regression: ' +
                      JSON.stringify(run.integration)
                    : '',
                  ...(run.artifacts ?? []).map(
                    a =>
                      'Evidence: ' +
                      a.name +
                      ' · ' +
                      a.sha256 +
                      ' · /api/changes/' +
                      run.changeId +
                      '/testing/' +
                      run.id +
                      '/artifacts/' +
                      a.index,
                  ),
                ]
                  .filter(Boolean)
                  .join('\n\n')
              );
            }),
          ].join('\n\n'),
        ),
      ),
    ].join('\n\n'),
  );

  const matrix = baseline.prd.requirements.flatMap(req =>
    req.acceptance.map(ac => {
      const refs = execution.flatMap(
        ({change, nodes, reports, checkpoints}) => {
          const dev = nodes.filter(
            n =>
              !n.testing &&
              n.requirementRefs?.includes(req.id) &&
              (n.kind === 'task' || n.kind === 'ghost'),
          );
          const tests = nodes.filter(
            n =>
              n.testing &&
              n.testing.role !== 'generation' &&
              n.acceptanceRefs?.includes(ac.id),
          );
          if (!dev.length && !tests.length) return [];
          return [
            {
              development: dev.map(n => n.id),
              designs:
                designs
                  ?.find(d => d.repoId === change.repoId)
                  ?.elements.filter(e => e.requirementIds.includes(req.id))
                  .map(e => e.id) ?? [],
              implemented: dev.some(n => n.status === 'certified'),
              source: [
                ...new Set(
                  checkpoints
                    .filter(cp => dev.some(n => n.id === cp.nodeId))
                    .map(cp => cp.gitCommitSha),
                ),
              ],
              tests: tests.map(node => {
                const run = reports.filter(r => r.nodeId === node.id).at(-1);
                const testCase = node.testing!.suite.acceptanceCases[ac.id];
                return {
                  id: node.id,
                  testCase,
                  evidence: run?.id,
                  source: run?.tree,
                  status: !run
                    ? 'planned'
                    : !run.current
                      ? 'stale'
                      : run.passed &&
                          node.status === 'certified' &&
                          run.acceptance[ac.id] === 'passed'
                        ? 'verified'
                        : 'tested',
                };
              }),
            },
          ];
        },
      );
      const verifications = refs.flatMap(ref => ref.tests);
      const manual =
        (plan?.data.structured as ReturnType<typeof graphPlan> | undefined) &&
        (plan?.data.structured as readonly {policy?: QaPlanningRecord}[]).some(
          row =>
            row.policy?.manualVerification.some(
              entry => entry.acceptanceId === ac.id,
            ),
        );
      const status = manual
        ? 'manual_review'
        : !refs.length
          ? 'missing_mapping'
          : verifications.length &&
              verifications.every(test => test.status === 'verified')
            ? 'verified'
            : verifications.some(test => test.status === 'stale')
              ? 'stale'
              : verifications.some(
                    test =>
                      test.status === 'tested' || test.status === 'verified',
                  )
                ? 'tested'
                : refs.some(ref => ref.implemented)
                  ? 'implemented'
                  : verifications.length
                    ? 'planned'
                    : 'missing_test_mapping';
      return {requirement: req.id, acceptance: ac.id, refs, status};
    }),
  );
  writeDocument(
    store,
    missionId,
    'traceability',
    'recorded',
    [
      ...[spec, tasks, plan].flatMap(doc => (doc ? [artifactRef(doc)] : [])),
      artifactRef(reportDoc),
    ],
    sources,
    matrix,
    '# Traceability\n\n' +
      table(
        [
          'Requirement',
          'AC',
          'Design',
          'Development',
          'Source revision',
          'Test task and case',
          'Evidence',
          'Status',
        ],
        matrix.map(item => [
          item.requirement,
          item.acceptance,
          joined(item.refs.flatMap(r => r.designs)),
          joined(item.refs.flatMap(r => r.development)),
          joined(
            item.refs.flatMap(r => [
              ...r.source,
              ...r.tests.flatMap(t => (t.source ? [t.source] : [])),
            ]),
          ),
          joined(
            item.refs.flatMap(r => r.tests.map(t => t.id + ' / ' + t.testCase)),
          ),
          joined(
            item.refs.flatMap(r =>
              r.tests.flatMap(t => (t.evidence ? [t.evidence] : [])),
            ),
          ),
          item.status,
        ]),
      ),
  );
}
