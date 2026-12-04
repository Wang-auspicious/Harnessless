import type {GraphNode} from '../../../shared/types.ts';
import type {TestExecutionEvidence} from '../../../shared/testing-types.ts';

export function publicTestEvidence(report: TestExecutionEvidence) {
  return {
    ...report,
    artifacts: report.artifacts?.map(
      ({base64: _base64, ...metadata}, index) => ({...metadata, index}),
    ),
  };
}

export function summarizeTesting(
  nodes: readonly GraphNode[],
  reports: readonly TestExecutionEvidence[],
  executionEpoch: number,
  acceptanceIds: readonly string[],
) {
  const gates = nodes.filter(
    node => node.testing && node.testing.role !== 'generation',
  );
  const latest = new Map(
    reports
      .filter(r => r.executionEpoch === executionEpoch)
      .map(r => [r.nodeId, r]),
  );
  const traceability = [...new Set(acceptanceIds)].map(id => {
    const planned = gates.filter(gate => gate.acceptanceRefs?.includes(id));
    const runs = planned.flatMap(gate => {
      const report = latest.get(gate.id);
      return report
        ? [
            {
              nodeId: gate.id,
              reportId: report.id,
              case: gate.testing!.suite.acceptanceCases[id],
              result: report.acceptance[id],
              current: gate.status === 'certified' && report.passed,
            },
          ]
        : [];
    });
    const status =
      planned.length === 0
        ? 'manual_review'
        : runs.length === planned.length &&
            runs.every(run => run.current && run.result === 'passed')
          ? 'verified'
          : runs.length
            ? 'unverified'
            : 'planned';
    return {
      acceptanceId: id,
      requirementIds: [
        ...new Set(
          nodes
            .filter(node => node.acceptanceRefs?.includes(id))
            .flatMap(node => node.requirementRefs ?? []),
        ),
      ],
      status,
      runs,
    };
  });
  const current = gates.flatMap(gate => {
    const report = latest.get(gate.id);
    return report && gate.status === 'certified' && report.passed
      ? [report]
      : [];
  });
  const verified = traceability.filter(
    entry => entry.status === 'verified',
  ).length;
  const requirements = new Set(
    nodes.flatMap(node => node.requirementRefs ?? []),
  );
  const verifiedRequirements = [...requirements].filter(id => {
    const criteria = traceability.filter(entry =>
      entry.requirementIds.includes(id),
    );
    return (
      criteria.length > 0 &&
      criteria.every(entry => entry.status === 'verified')
    );
  });
  const latestCases = [...latest.values()].flatMap(report => report.cases);
  return {
    traceability,
    integrations: gates.flatMap(gate => {
      if (gate.testing?.role !== 'integration') return [];
      const report = latest.get(gate.id);
      const admitted =
        gate.status === 'certified' &&
        Boolean(report?.passed && report.integration?.snapshotRef);
      return [
        {
          plan: gate.testing.integration,
          nodeId: gate.id,
          status: gate.status,
          reportId: report?.id ?? null,
          admitted,
          snapshot: admitted ? report?.tree : null,
        },
      ];
    }),
    handoff: {
      testedSourceRevisions: [
        ...new Set(
          current
            .filter(report => report.level === 'regression')
            .map(report => report.tree)
            .filter((tree): tree is string => Boolean(tree)),
        ),
      ],
      evidenceRefs: current.map(report => report.id),
    },
    metrics: {
      requiredGates: gates.length,
      passedGates: current.length,
      mappedAcceptanceCriteria: traceability.filter(
        entry => entry.status !== 'manual_review',
      ).length,
      verifiedAcceptanceCriteria: verified,
      acceptanceCriteria: traceability.length,
      requirements: requirements.size,
      verifiedRequirements: verifiedRequirements.length,
      testPassRate: latestCases.length
        ? latestCases.filter(test => test.status === 'passed').length /
          latestCases.length
        : null,
      unresolvedTestDefects: [...latest.values()].filter(
        report => report.defect,
      ).length,
      regressionRuns: current.filter(report => report.level === 'regression')
        .length,
      acceptanceVerificationRate: traceability.length
        ? verified / traceability.length
        : null,
    },
  };
}
