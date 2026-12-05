import {sha256Canonical, sha256Text} from '../../core/canonical-json.ts';
import {ForgeError} from '../../../shared/errors.ts';
import type {
  HamaArtifactRecord,
  MissionRecord,
} from '../../../shared/v3-types.ts';
import type {ForgeStore} from '../../persistence/database.ts';
import {CONSISTENCY_POLICY, type ConsistencyReport} from './contracts.ts';

export const PLANNING_DOCUMENTS = [
  'requirement',
  'spec',
  'task',
  'test',
] as const;
export const documentKind = (name: string) => 'engineering_doc_' + name;

export function qaRetryDesignId(
  report?: ConsistencyReport,
): string | undefined {
  if (
    report?.phase === 'pre_coding' &&
    report.decision === 'BLOCKED' &&
    report.structural === 'NOT_RUN' &&
    (report.planningFailure === 'qa_lead' ||
      // Reports persisted before planningFailure contained this diagnostic.
      report.limits[0]?.startsWith(
        'qa_lead could not produce a valid model result.',
      )) &&
    !report.documents.some(doc => doc.kind === documentKind('task'))
  ) {
    return report.documents.find(doc => doc.kind === documentKind('spec'))?.id;
  }
}

export function artifactRef(artifact: HamaArtifactRecord) {
  const {id, revision, hash, kind} = artifact;
  return {id, revision, hash, kind};
}

export function planFingerprint(
  store: ForgeStore,
  mission: MissionRecord,
): string {
  const baseline = mission.activeBaselineId
    ? store.hama.getBaseline(mission.activeBaselineId)
    : store.hama.getBaselineByMission(mission.id);
  return sha256Canonical({
    policy: CONSISTENCY_POLICY,
    mode: mission.executionMode,
    preset: mission.preset,
    baseline: baseline && [
      baseline.id,
      baseline.revision,
      baseline.sha256,
      sha256Canonical(baseline.prd),
    ],
    config: mission.configOverrides,
    documents: PLANNING_DOCUMENTS.map(name => {
      const doc = store.hama.latestArtifact(mission.id, documentKind(name));
      return doc && [artifactRef(doc), sha256Canonical(doc.data)];
    }),
    changes: store.listChangesForMission(mission.id).map(change => ({
      id: change.id,
      repoId: change.repoId,
      base: change.baseCommitSha,
      mode: change.executionMode,
      verify: change.verifyCommand,
      spec: sha256Text(change.specMarkdown),
      team: change.team,
      dependencies: change.dependsOnChangeIds,
      acceptance: change.acceptanceCriteria.map(
        ({certified: _certified, ...item}) => item,
      ),
      nodes: store
        .listGraphNodes(change.id)
        .map(node => ({
          id: node.id,
          kind: node.kind,
          title: node.title,
          code: node.code,
          scope: node.fileScope,
          phase: node.containerNodeId,
          test: node.testing,
          requirements: node.requirementRefs,
          acceptance: node.acceptanceRefs,
          description: node.description,
          command: node.gateCommand,
          adapter: node.assignedAdapterId,
          model: node.assignedModel,
          role: node.assignedRole,
          input: node.inputContract,
          output: node.outputContract,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      edges: store
        .listGraphEdges(change.id)
        .sort((a, b) => a.id.localeCompare(b.id)),
    })),
  });
}

export function assertPlanAdmitted(store: ForgeStore, missionId: string): void {
  const mission = store.missions.getMission(missionId);
  const report = store.hama.latestArtifact<ConsistencyReport>(
    missionId,
    'engineering_consistency',
    'pre_coding',
  );
  const approval = store.hama.latestArtifact<{reportId: string}>(
    missionId,
    'engineering_admission',
  );
  if (
    !mission ||
    !report ||
    report.data.decision !== 'PASS' ||
    approval?.data.reportId !== report.id ||
    sha256Canonical(report.data) !== report.hash ||
    report.data.fingerprint !== planFingerprint(store, mission)
  ) {
    throw new ForgeError(
      'CONFLICT',
      'Coding requires a current, approved Pre-Coding Consistency Gate result.',
      409,
    );
  }
}
