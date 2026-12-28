import type {RequirementSpecWorkflow} from '../../../shared/spec-workflow.ts';
import {sha256Canonical} from '../../core/canonical-json.ts';
import {readTableCheck} from './table-check.ts';
import {ForgeError} from '../../../shared/errors.ts';
import {
  asRecord,
  optString,
  reqEnum,
  reqString,
} from '../../../shared/validation.ts';
import {
  acceptanceKinds,
  type QualityCriterion,
  type QualityTaskBinding,
} from '../../../shared/quality-acceptance.ts';
import {readJointTestPolicy, readTestPolicy} from './qa-lead.ts';
import type {IntegrationGroupSpec} from '../../../shared/testing-types.ts';

export function acceptanceSpecDigest(workflow: RequirementSpecWorkflow) {
  if (!workflow.freezeManifest) return;
  return sha256Canonical({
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
  });
}

function orderIntegrationGroups(groups: readonly IntegrationGroupSpec[]) {
  const byId = new Map(groups.map(group => [group.id, group]));
  const ordered = new Map<string, IntegrationGroupSpec>();
  const visiting = new Set<string>();
  const visit = (id: string) => {
    if (ordered.has(id)) return;
    const group = byId.get(id);
    if (!group) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Bottom-up integration: unknown dependency group ${id}`,
        400,
      );
    }
    if (visiting.has(id)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Bottom-up integration: cycle involving ${id}`,
        400,
      );
    }
    visiting.add(id);
    group.dependsOn.forEach(visit);
    visiting.delete(id);
    ordered.set(id, group);
  };
  groups.forEach(group => visit(group.id));
  return [...ordered.values()];
}

export function readQualityBinding(value: unknown): QualityTaskBinding {
  const input = asRecord(value, 'quality');
  const stage = reqEnum(input, 'stage', [
    'coding',
    'module',
    'integration',
    'review',
    'system',
  ] as const);
  const candidateThreadId = optString(input, 'candidateThreadId', '', 160);
  return {
    workflowId: reqString(input, 'workflowId', 120),
    stage,
    ...(candidateThreadId ? {candidateThreadId} : {}),
    ...(stage === 'module' || stage === 'integration'
      ? {suite: reqString(input, 'suite', 120)}
      : {}),
  };
}

export function invalidCaseBinding(
  criterion: {readonly kind?: unknown} | undefined,
  framework: unknown,
) {
  if (!criterion) return 'unknown_criterion';
  if (criterion.kind === 'human_visual') return 'manual_criterion';
  if (criterion.kind === 'ui' && framework !== 'playwright')
    return 'ui_requires_playwright';
}

export function readAcceptancePlan(
  value: unknown,
  requirements: readonly string[],
) {
  const input = asRecord(value, 'acceptancePlan');
  const fail = (message: string): never => {
    throw new ForgeError('VALIDATION_ERROR', message, 400);
  };
  if (
    !Array.isArray(input.criteria) ||
    !input.criteria.length ||
    input.criteria.length > 100
  )
    return fail('Provide 1–100 acceptance criteria.');
  const ids = new Set<string>();
  const criteria = input.criteria.map((value): QualityCriterion => {
    const item = asRecord(value, 'criterion');
    const id = reqString(item, 'id', 64);
    const requirementId = reqString(item, 'requirementId', 80);
    if (
      !/^AC-[A-Za-z0-9][\w.-]*$/.test(id) ||
      id.toUpperCase() === 'AC-ID' ||
      ids.has(id) ||
      !requirements.includes(requirementId)
    )
      return fail(
        `Invalid criterion or requirement reference: ${id} (${requirementId}).`,
      );
    if (typeof item.required !== 'boolean')
      return fail(`${id} must declare required.`);
    ids.add(id);
    const refs = item.sourceIds;
    if (
      refs !== undefined &&
      (!Array.isArray(refs) ||
        !refs.length ||
        refs.length > 512 ||
        new Set(refs).size !== refs.length ||
        refs.some(
          v =>
            typeof v !== 'string' ||
            !/^(S[1-9]\d*\.[1-9]\d*|U[1-9]\d*\.[1-9]\d*\.[1-9]\d*)$/.test(v),
        ))
    )
      return fail(id + ' has invalid sourceIds.');
    const tableCheck =
      item.tableCheck === undefined
        ? undefined
        : readTableCheck(item.tableCheck);
    if (tableCheck && (!item.required || item.kind === 'human_visual'))
      return fail('Table checks require a mandatory objective criterion.');
    return {
      id,
      requirementId,
      ...(typeof item.taskId === 'string' ? {taskId: item.taskId} : {}),
      ...(Array.isArray(refs) ? {sourceIds: refs as string[]} : {}),
      condition: reqString(item, 'condition', 1000),
      kind: reqEnum(item, 'kind', acceptanceKinds),
      required: item.required,
      ...(tableCheck ? {tableCheck} : {}),
    };
  });
  const policyText = JSON.stringify(input.policy) ?? '';
  const policy = readJointTestPolicy(policyText);
  const groups = orderIntegrationGroups(policy.groups);
  const suites = readTestPolicy(policyText);
  if (!suites.size || [...suites.values()].some(suite => suite.double))
    return fail(
      'Acceptance requires real suites without declared test doubles.',
    );
  for (const group of groups) {
    if (group.tasks.some(key => policy.tasks.get(key)?.level !== 'unit'))
      return fail(
        `Integration group ${group.id} requires a unit suite for each module.`,
      );
  }
  for (const requirement of requirements) {
    if (
      !criteria.some(
        item => item.requirementId === requirement && item.required,
      )
    )
      return fail(`${requirement} has no required acceptance criterion.`);
  }
  for (const [key, suite] of suites) {
    for (const id of Object.keys(suite.acceptanceCases)) {
      const criterion = criteria.find(item => item.id === id);
      if (invalidCaseBinding(criterion, suite.framework))
        return fail(`${key} maps an invalid criterion: ${id}.`);
    }
  }
  for (const criterion of criteria) {
    if (
      criterion.required &&
      criterion.kind !== 'human_visual' &&
      ![...suites.values()].some(suite =>
        Object.hasOwn(suite.acceptanceCases, criterion.id),
      )
    )
      return fail(`${criterion.id} has no executable case mapping.`);
  }
  const visualNotApplicable =
    typeof input.visualNotApplicable === 'string'
      ? input.visualNotApplicable.trim().slice(0, 500)
      : '';
  return {criteria, policy: {...policy, groups}, suites, visualNotApplicable};
}
