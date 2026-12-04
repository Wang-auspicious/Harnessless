import {sha256Canonical, sha256Text} from '../../core/canonical-json.ts';
import {scopesOverlap} from '../../core/glob-scope.ts';
import type {ChangeRecord, GraphNode} from '../../../shared/types.ts';
import type {
  ApprovedRequirementsBaseline,
  MissionRecord,
  ValidationReport,
} from '../../../shared/v3-types.ts';
import type {ForgeStore} from '../../persistence/database.ts';
import type {QaPlanningRecord} from '../../verification/testing/qa-lead-agent.ts';
import {documentKind, PLANNING_DOCUMENTS} from './admission.ts';
import type {ConsistencyFinding} from './contracts.ts';
import type {EngineeringDesign} from './design.ts';
import {graphPlan, type EngineeringDocument} from './documents.ts';

export function checkStructure(input: {
  store: ForgeStore;
  mission: MissionRecord;
  baseline: ApprovedRequirementsBaseline;
  changes: readonly ChangeRecord[];
  validation: ValidationReport;
  feasible: boolean;
}): ConsistencyFinding[] {
  const {store, mission, baseline, changes} = input;
  const findings: ConsistencyFinding[] = [];
  const add = (
    description: string,
    owner: ConsistencyFinding['owner'],
    evidenceRefs: string[],
    severity: ConsistencyFinding['severity'] = 'blocking',
  ) =>
    findings.push({
      id: 'STRUCT-' + (findings.length + 1),
      category: 'structure',
      severity,
      owner,
      description,
      evidenceRefs,
      action: 'Revise the responsible planning artifact and recompile.',
      confidence: 'high',
    });
  for (const issue of input.validation.issues) {
    add(
      issue.message,
      issue.category === 'spec_coverage' ? 'pm' : 'dev_lead',
      [issue.changeCode, issue.nodeCode, issue.requirementId].filter(
        (key): key is string => Boolean(key),
      ),
      issue.level === 'error' ? 'blocking' : issue.level,
    );
  }
  if (!input.feasible) add('Compiled graph is infeasible.', 'pm', ['graph']);
  const docs = new Map(
    PLANNING_DOCUMENTS.map(name => [
      name,
      store.hama.latestArtifact<EngineeringDocument>(
        mission.id,
        documentKind(name),
      ),
    ]),
  );
  for (const [name, artifact] of docs) {
    if (!artifact) {
      add('Missing ' + name + '.md', 'pm', [name]);
      continue;
    }
    if (
      artifact.hash !== sha256Canonical(artifact.data) ||
      artifact.data.contentSha256 !== sha256Text(artifact.data.markdown)
    ) {
      add('Invalid artifact or Markdown digest for ' + name, 'pm', [
        artifact.id,
      ]);
    }
    for (const ref of artifact.data.upstream) {
      try {
        const prior = store.hama.readArtifactRef(mission.id, ref);
        if (
          sha256Canonical(prior.data) !== ref.hash ||
          store.hama.latestArtifact(mission.id, prior.kind, prior.subject)
            ?.id !== ref.id
        ) {
          add('Stale or invalid upstream artifact ' + ref.id, 'pm', [
            artifact.id,
            ref.id,
          ]);
        }
      } catch {
        add('Unknown upstream artifact or version ' + ref.id, 'pm', [
          artifact.id,
          ref.id,
        ]);
      }
    }
  }
  const docBaseline = docs.get('requirement')?.data.structured as
    ApprovedRequirementsBaseline | undefined;
  const {sha256: baselineHash, ...baselineContent} = baseline;
  if (
    baseline.mode !== mission.executionMode ||
    baseline.missionId !== mission.id ||
    baselineHash !== sha256Canonical(baselineContent)
  ) {
    add(
      'Invalid requirements baseline seal or execution mode.',
      'requirements',
      [baseline.id],
    );
  }
  const design = docs.get('spec')?.data.structured as
    readonly EngineeringDesign[] | undefined;
  if (
    docBaseline?.id !== baseline.id ||
    docBaseline?.sha256 !== baseline.sha256 ||
    sha256Canonical(docBaseline?.prd ?? null) !== sha256Canonical(baseline.prd)
  ) {
    add(
      'Requirements document does not match the active baseline.',
      'requirements',
      [baseline.id],
    );
  }
  const reqs = new Map(baseline.prd.requirements.map(req => [req.id, req]));
  const scopes = new Map(
    baseline.prd.requirements.map(req => [req.scopeKey, req]),
  );
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    const req = reqs.get(id);
    if (!req || visited.has(id)) return;
    if (visiting.has(id)) {
      add('Cyclic requirement dependency.', 'requirements', [...visiting, id]);
      return;
    }
    visiting.add(id);
    for (const dependency of req.dependencies)
      visit(
        reqs.get(dependency)?.id ?? scopes.get(dependency)?.id ?? dependency,
      );
    visiting.delete(id);
    visited.add(id);
  };
  for (const req of reqs.values()) {
    visit(req.id);
    for (const dep of req.dependencies) {
      if (!reqs.has(dep) && !scopes.has(dep))
        add('Unknown requirement dependency ' + dep, 'requirements', [req.id]);
    }
    if (
      req.priority === 'must' &&
      !design?.some(d =>
        d.elements.some(e => e.requirementIds.includes(req.id)),
      )
    ) {
      add('Required requirement lacks a design mapping.', 'software_design', [
        req.id,
      ]);
    }
  }
  const acIds = new Map(
    [...reqs.values()].flatMap(req =>
      req.acceptance.map(ac => [ac.id, req.id] as const),
    ),
  );
  const verifiedPlan = new Set<string>();
  const docTaskIds = new Set(
    (
      docs.get('task')?.data.structured as
        readonly {tasks: readonly {id: string}[]}[] | undefined
    )?.flatMap(c => c.tasks.map(t => t.id)),
  );
  const docTestIds = new Set(
    (
      docs.get('test')?.data.structured as
        readonly {tasks: readonly {id: string}[]}[] | undefined
    )?.flatMap(c => c.tasks.map(t => t.id)),
  );
  const graph = graphPlan(store, changes);
  for (const [name, testing] of [
    ['task', false],
    ['test', true],
  ] as const) {
    const doc = docs.get(name);
    if (!doc) continue;
    const rows = doc.data.structured as readonly (ReturnType<
      typeof graphPlan
    >[number] & {
      policy?: QaPlanningRecord;
    })[];
    const normalized = rows.map(
      ({tasks, changeId, repoId, base, verify, changeDependencies}) => ({
        changeId,
        repoId,
        base,
        verify,
        changeDependencies,
        tasks: tasks.map(task => {
          const {
            designId: _designId,
            testTasks: _testTasks,
            ...node
          } = task as typeof task & {
            designId?: string;
            testTasks?: readonly string[];
          };
          return node;
        }),
      }),
    );
    const expected = graph.map(({tasks, ...c}) => ({
      ...c,
      tasks: tasks.filter(task => Boolean(task.testing) === testing),
    }));
    if (sha256Canonical(normalized) !== sha256Canonical(expected)) {
      add(
        name +
          '.md does not match the executable task details or dependency edges.',
        testing ? 'qa_lead' : 'pm',
        [doc.id, 'graph'],
      );
    }
  }
  for (const change of changes) {
    const nodes = store.listGraphNodes(change.id);
    const edges = store.listGraphEdges(change.id);
    const repositoryDesign = design?.find(d => d.repoId === change.repoId);
    const qa = store.hama.latestArtifact<QaPlanningRecord>(
      mission.id,
      'engineering_qa',
      change.repoId,
    );
    if (!qa) add('No validated QA planning result.', 'qa_lead', [change.id]);
    for (const manual of qa?.data.manualVerification ?? []) {
      if (!acIds.has(manual.acceptanceId))
        add('Unknown manual AC reference.', 'qa_lead', [manual.acceptanceId]);
      verifiedPlan.add(manual.acceptanceId);
    }
    if (
      docs.get('spec')?.data.sourceRevisions[change.repoId] !==
      change.baseCommitSha
    ) {
      add('Change and design use different Git base revisions.', 'dev_lead', [
        change.id,
        change.repoId,
      ]);
    }
    const development = new Map<string, GraphNode>();
    const tasks = nodes.filter(
      node => node.kind === 'task' || node.kind === 'ghost',
    );
    for (const node of tasks) {
      const phase = nodes
        .find(n => n.id === node.containerNodeId)
        ?.title.split(':')[0];
      if (!node.testing) development.set(phase + '/' + node.code, node);
      const identities = node.testing ? docTestIds : docTaskIds;
      if (!identities.delete(node.id))
        add(
          'Graph task missing from the matching document.',
          node.testing ? 'qa_lead' : 'pm',
          [node.id],
        );
      for (const ref of node.requirementRefs ?? []) {
        if (!reqs.has(ref))
          add('Unknown requirement reference ' + ref, 'pm', [node.id]);
      }
      for (const id of node.acceptanceRefs ?? []) {
        const owner = acIds.get(id);
        if (
          !owner ||
          (!node.testing?.integration && !node.requirementRefs?.includes(owner))
        ) {
          add('Unknown or mismatched acceptance reference ' + id, 'qa_lead', [
            node.id,
          ]);
        }
      }
      if (
        node.testing &&
        node.testing.role !== 'generation' &&
        !node.testing.suite.double
      ) {
        for (const id of Object.keys(node.testing.suite.acceptanceCases)) {
          if (!acIds.has(id) || !node.acceptanceRefs?.includes(id)) {
            add(
              'Suite acceptance is absent or has an invalid reference ' + id,
              'qa_lead',
              [node.id],
            );
          } else {
            verifiedPlan.add(id);
          }
        }
      }
      if (
        !node.testing &&
        !node.requirementRefs?.length &&
        !node.planningRationale
      ) {
        add(
          'Development task lacks a requirement or maintenance rationale.',
          'pm',
          [node.id],
        );
      }
    }
    for (const element of repositoryDesign?.elements ?? []) {
      const task = development.get(element.taskKey);
      if (
        !task ||
        task.outputContract !== element.contract ||
        sha256Canonical(task.fileScope) !== sha256Canonical(element.files)
      ) {
        add(
          'Design mapping is missing or does not match the execution graph.',
          'dev_lead',
          [element.id],
        );
      }
    }
    for (const node of tasks) {
      if (node.testing?.role !== 'gate') continue;
      const phase = nodes
        .find(n => n.id === node.containerNodeId)
        ?.title.split(':')[0];
      const dev = development.get(phase + '/' + node.testing.developerCode);
      const generated = tasks.find(
        n =>
          n.containerNodeId === node.containerNodeId &&
          n.testing?.role === 'generation' &&
          n.testing.developerCode === node.testing!.developerCode,
      );
      if (
        !dev ||
        !generated ||
        ![dev, generated].every(source =>
          edges.some(
            e =>
              e.kind !== 'fail' &&
              e.sourceNodeId === source.id &&
              e.targetNodeId === node.id,
          ),
        )
      ) {
        add(
          'Task test gate must depend on both development and independent test generation.',
          'qa_lead',
          [node.id],
        );
      }
    }
    for (const test of tasks.filter(n => n.testing?.role === 'generation')) {
      // Developer and test ownership must remain disjoint. Broad legacy scope rules
      // are enforced by the staging layer, so only exact file ownership is blocked here.
      const conflicting = [...development.values()].find(task =>
        task.fileScope.some(
          file => !file.includes('*') && scopesOverlap([file], test.fileScope),
        ),
      );
      if (conflicting)
        add(
          'Development and independent testing claim the same file.',
          'dev_lead',
          [conflicting.id, test.id],
        );
    }
  }
  for (const id of [...docTaskIds, ...docTestIds])
    add('Document refers to a task missing from the graph.', 'pm', [id]);
  if (mission.executionMode === 'live') {
    for (const req of reqs.values()) {
      for (const ac of req.acceptance) {
        if (req.priority === 'must' && !verifiedPlan.has(ac.id)) {
          add(
            'Required acceptance criterion has no automatic or manual verification plan.',
            'qa_lead',
            [req.id, ac.id],
          );
        }
      }
    }
  }
  return findings;
}
