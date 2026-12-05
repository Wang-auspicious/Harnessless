import {sha256Text} from '../core/canonical-json.ts';
import type {ISandboxProcessRunner} from './sandbox/contracts.ts';
import type {
  IntegrationTestEvidence,
  TestExecutionEvidence,
  TestPlan,
  TestRunReport,
} from '../../shared/testing-types.ts';
import type {ChangeRecord, GraphNode} from '../../shared/types.ts';
import {unexecutedTestReport} from './testing/executor.ts';
import {
  runCandidateTestSuite,
  type TestPilotCandidate,
} from './testpilot-candidate.ts';

export function graphTaskKeys(nodes: readonly GraphNode[]) {
  const phases = new Map(
    nodes
      .filter(node => node.kind === 'phase_container')
      .map(node => [node.id, node.code]),
  );
  return new Map(
    nodes
      .filter(node => node.containerNodeId)
      .map(node => [`${phases.get(node.containerNodeId!)}/${node.code}`, node]),
  );
}

export function integrationRepairTarget(
  nodes: readonly GraphNode[],
  blocked: GraphNode,
  feedback: string,
) {
  const key = /^repair_source\s+(\S+)\s+\S/.exec(feedback)?.[1];
  const group = blocked.testing?.integration;
  if (!key || !group?.tasks.includes(key)) return null;
  const keyed = graphTaskKeys(nodes);
  const source = keyed.get(key);
  const gate = keyed.get(`${key}.qa`);
  if (
    !source ||
    !gate ||
    source.containerNodeId !== blocked.containerNodeId ||
    source.attemptCount >= source.maxAttempts
  )
    return null;
  const affected = new Set([key]);
  const revalidate = new Set([gate]);
  const queue = [key];
  while (queue.length) {
    const changed = queue.shift()!;
    for (const node of nodes) {
      const module = node.testing?.module;
      if (
        !module ||
        affected.has(module.key) ||
        !module.dependencies.includes(changed)
      )
        continue;
      affected.add(module.key);
      queue.push(module.key);
      if (node.status === 'certified') revalidate.add(node);
    }
  }
  return {source, revalidate};
}

export function integrationProtectedScopes(
  nodes: readonly GraphNode[],
  writerId: string,
): readonly string[] {
  const groups = nodes.flatMap(node =>
    node.testing?.role === 'integration' ? node.testing.integration!.tasks : [],
  );
  if (!groups.length) return [];
  const keyed = graphTaskKeys(nodes);
  return groups.flatMap(key => {
    const owner = keyed.get(key);
    return owner && owner.id !== writerId ? owner.fileScope : [];
  });
}

function currentEvidence(
  change: ChangeRecord,
  reports: readonly TestExecutionEvidence[],
  epoch: number,
  baselineId: string | null,
) {
  const specDigest = sha256Text(change.specMarkdown);
  return new Map(
    reports
      .filter(
        report =>
          report.executionEpoch === epoch &&
          (report.baseline?.id ?? null) === baselineId &&
          report.specDigest === specDigest,
      )
      .map(report => [report.nodeId, report]),
  );
}

export async function assembleModule(input: {
  readonly candidate: TestPilotCandidate;
  readonly change: ChangeRecord;
  readonly node: GraphNode;
  readonly nodes: readonly GraphNode[];
  readonly reports: readonly TestExecutionEvidence[];
  readonly epoch: number;
  readonly baselineId: string | null;
}) {
  const {candidate, change, node, nodes, reports, epoch, baselineId} = input;
  const keyed = graphTaskKeys(nodes);
  const latest = currentEvidence(change, reports, epoch, baselineId);
  const inputs = new Map<string, {tree: string; scope: readonly string[]}>();
  const read = (key: string) => {
    if (inputs.has(key)) return;
    const localGate = keyed.get(`${key}.qa`);
    const kind = localGate?.testing?.suite.double?.kind;
    const formal = kind === 'stub' || kind === 'mock';
    const gate = formal
      ? nodes.find(
          item =>
            item.testing?.role === 'integration' &&
            item.testing.integration!.tasks.includes(key),
        )
      : localGate;
    const report = gate && latest.get(gate.id);
    if (
      gate?.status !== 'certified' ||
      !report?.passed ||
      !report.tree ||
      (formal && !report.integration?.snapshotRef)
    )
      throw new Error(
        `No verified real module input for ${key}; use an approved local test double or integrate its real group first.`,
      );
    inputs.set(key, {tree: report.tree, scope: gate.fileScope});
    gate.testing!.module?.dependencies.forEach(read);
  };
  node.testing!.module!.dependencies.forEach(read);
  const identity = await candidate.assembleIntegration({
    worktree: change.worktreePath,
    baseCommit: change.baseCommitSha,
    inputs: [...inputs.values()],
    stagedScope: node.fileScope,
  });
  return {
    identity,
    scope: [
      ...node.fileScope,
      ...[...inputs.values()].flatMap(part => part.scope),
    ],
  };
}

export async function executeIntegration(input: {
  readonly candidate: TestPilotCandidate;
  readonly runner: ISandboxProcessRunner;
  readonly change: ChangeRecord;
  readonly node: GraphNode;
  readonly nodes: readonly GraphNode[];
  readonly reports: readonly TestExecutionEvidence[];
  readonly epoch: number;
  readonly baselineId: string | null;
  readonly blockedCommandPatterns: readonly string[];
  readonly signal: AbortSignal;
  readonly assertCurrent: () => void;
}): Promise<{
  report: TestRunReport;
  tree: string | null;
  baseCommit: string;
  suiteDigest: string | null;
  integration: IntegrationTestEvidence;
}> {
  const {
    candidate,
    runner,
    change,
    node,
    nodes,
    reports,
    epoch,
    signal,
    baselineId,
    blockedCommandPatterns,
  } = input;
  const group = node.testing!.integration!;
  const started = Date.now();
  const keyed = graphTaskKeys(nodes);
  const gates = new Map(
    nodes.flatMap(item =>
      item.testing?.role === 'integration'
        ? [[item.testing.integration!.id, item] as const]
        : [],
    ),
  );
  const latest = currentEvidence(change, reports, epoch, baselineId);
  const sources: Array<
    IntegrationTestEvidence['sources'][number] & {
      readonly scope: readonly string[];
    }
  > = [];
  const regressions: Array<IntegrationTestEvidence['regressions'][number]> = [];
  const result = {
    groupId: group.id,
    phase: group.phase,
    level: group.level,
    strategy: group.strategy,
    scope: node.fileScope,
    sources,
    regressions,
  };
  let tree: string | null = null;
  let suiteDigest: string | null = null;
  let primary: TestRunReport | undefined;
  let failure: {key: string; report: TestRunReport} | undefined;
  let snapshotRef: string | undefined;
  let stagingTree: string | undefined;
  const baseCommit = change.baseCommitSha;
  const resolveSource = (key: string, gate: GraphNode | undefined) => {
    const report = gate && latest.get(gate.id);
    if (
      gate?.status !== 'certified' ||
      !report?.passed ||
      !report.tree ||
      (gate.testing?.role === 'integration' && !report.integration?.snapshotRef)
    )
      throw new Error(`No current verified input for ${key}.`);
    return {key, tree: report.tree, reportId: report.id};
  };
  try {
    for (const key of group.tasks) {
      const gate = keyed.get(`${key}.qa`);
      sources.push({...resolveSource(key, gate), scope: gate!.fileScope});
    }
    for (const groupId of group.dependsOn) {
      const gate = gates.get(groupId);
      sources.push({
        ...resolveSource(`@integration/${groupId}`, gate),
        scope: gate!.fileScope,
      });
    }
    const identity = await candidate.assembleIntegration({
      worktree: change.worktreePath,
      baseCommit,
      inputs: sources,
      stagedScope: group.suite.files,
    });
    tree = identity.tree;
    stagingTree = identity.stagingTree;

    const run = async (plan: TestPlan) => {
      signal.throwIfAborted();
      let digest: string | null = null;
      const checked = await candidate.verifyIntegration(
        change.worktreePath,
        identity,
        async checkout => {
          digest = await candidate.suiteDigest(checkout, plan.files);
          if (!digest)
            return unexecutedTestReport(
              plan,
              'Required integration test files lack a tracked Git identity.',
            );
          return runCandidateTestSuite({
            runner,
            cwd: checkout,
            plan,
            blockedCommandPatterns,
            signal,
          });
        },
      );
      const report: TestRunReport = checked.inputsChanged
        ? {
            ...checked.result,
            passed: false,
            decision: 'REVIEW_REQUIRED',
            defect: {
              category: 'INTEGRATION_CONFLICT',
              route: 'review',
              summary: 'A test modified the composition being verified.',
            },
          }
        : checked.result;
      return {report, suiteDigest: digest};
    };
    ({report: primary, suiteDigest} = await run(group.suite));
    if (!primary.passed)
      failure = {key: `@integration/${group.id}`, report: primary};
    const related = new Map<string, TestPlan>();
    const collect = (target: typeof group) => {
      for (const dependency of target.dependsOn) {
        const key = `@integration/${dependency}`;
        if (related.has(key)) continue;
        const child = gates.get(dependency)!.testing!.integration!;
        related.set(key, child.suite);
        collect(child);
      }
      for (const task of target.tasks) {
        const suite = keyed.get(`${task}.qa`)!.testing!.suite;
        if (!suite.double || suite.double.kind === 'driver')
          related.set(task, suite);
      }
    };
    collect(group);
    for (const [key, plan] of related) {
      const {
        report: {artifacts: _artifacts, ...report},
        suiteDigest,
      } = await run({...plan, level: 'regression'});
      regressions.push({key, report, suiteDigest});
      if (!failure && !report.passed) failure = {key, report};
    }
    if (!failure) {
      input.assertCurrent();
      snapshotRef = await candidate.admitIntegration(
        change.worktreePath,
        identity,
        node.fileScope,
        `refs/harnessless/testpilot/${change.id}/${epoch}/${group.id}/${node.attemptCount + 1}`,
        input.assertCurrent,
      );
    }
  } catch (error) {
    const summary = error instanceof Error ? error.message : String(error);
    const report: TestRunReport = {
      ...unexecutedTestReport(group.suite, summary),
      decision: 'REVIEW_REQUIRED',
      defect: {category: 'INTEGRATION_CONFLICT', route: 'review', summary},
    };
    failure = {key: `@integration/${group.id}`, report};
  }
  const root = primary ?? failure!.report;
  return {
    report: failure
      ? {
          ...root,
          passed: false,
          decision: failure.report.decision,
          defect: failure.report.defect,
          log: failure.report.log,
        }
      : root,
    tree,
    baseCommit,
    suiteDigest,
    integration: {
      ...result,
      sources: sources.map(({scope: _scope, ...source}) => source),
      failedSuite: failure?.key,
      snapshotRef,
      stagingTree,
      durationMs: Date.now() - started,
    },
  };
}
