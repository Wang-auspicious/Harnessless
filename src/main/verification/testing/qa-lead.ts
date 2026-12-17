import {ForgeError} from '../../../shared/errors.ts';
import type {
  TestFramework,
  TestLevel,
  TestPlan,
  IntegrationGroupSpec,
} from '../../../shared/testing-types.ts';

const frameworks = new Set<TestFramework>([
  'node',
  'pytest',
  'vitest',
  'jest',
  'playwright',
]);
const levels = new Set<TestLevel>([
  'unit',
  'integration',
  'system',
  'acceptance',
  'regression',
]);
const testPath =
  /^(?:tests|test|__tests__|e2e)\/(?:[\w-]+\/)*[\w][\w.-]*\.(?:py|[cm]?[jt]sx?)$/;
const suiteName = /^[\w.-]+\/[\w.-]+$/;
export function suiteIssues(tasks: Record<string, unknown>) {
  const issues: string[] = [];
  for (const [key, suite] of Object.entries(tasks).slice(0, 40)) {
    if (!suiteName.test(key))
      issues.push(key + ': use Module/Name without spaces');
    if (!suite || typeof suite !== 'object' || Array.isArray(suite)) continue;
    const {framework, files, level} = suite as Record<string, unknown>;
    if (!frameworks.has(framework as TestFramework))
      issues.push(key + ': framework must be ' + [...frameworks].join('/'));
    if (!levels.has(level as TestLevel))
      issues.push(key + ': level must be ' + [...levels].join('/'));
    if (
      !Array.isArray(files) ||
      !files.length ||
      files.some(f => typeof f !== 'string' || !testPath.test(f))
    )
      issues.push(
        key +
          ': invalid or duplicate test path, use dedicated test files under tests/, test/, __tests__/ or e2e/',
      );
  }
  return issues;
}
export const TEST_POLICY_PATH = '.testpilot-qa.json';

export function readTestPolicy(text: string): ReadonlyMap<string, TestPlan> {
  const {tasks, groups} = readJointTestPolicy(text);
  return new Map([
    ...tasks,
    ...groups.map(group => [`@integration/${group.id}`, group.suite] as const),
  ]);
}

export function readJointTestPolicy(text: string): {
  tasks: ReadonlyMap<string, TestPlan>;
  groups: readonly IntegrationGroupSpec[];
} {
  const fail = (message: string): never => {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `${TEST_POLICY_PATH}: ${message}`,
      400,
    );
  };
  if (text.length > 65_536) fail('policy exceeds 64 KiB');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail('invalid JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return fail('expected a task-to-suite object');
  const document = value as Record<string, unknown>;
  const versioned = Object.hasOwn(document, 'schemaVersion');
  const taskMap = versioned ? document['tasks'] : document;
  const groupsValue = versioned ? document['integrationGroups'] : [];
  if (
    versioned &&
    (document['schemaVersion'] !== 2 ||
      (document['strategy'] !== undefined &&
        document['strategy'] !== 'bottom_up'))
  )
    return fail('expected schemaVersion 2 and bottom_up integration');
  if (
    !taskMap ||
    typeof taskMap !== 'object' ||
    Array.isArray(taskMap) ||
    !Array.isArray(groupsValue) ||
    groupsValue.length > 24
  )
    return fail('invalid task or integration group collection');
  const keys = new Set<string>();
  const groupInputs = groupsValue.map(group => {
    if (!group || typeof group !== 'object' || Array.isArray(group))
      return fail('invalid integration group');
    const {
      id,
      tasks,
      dependsOn = [],
      earlyCoding = [],
      maxAttempts = 3,
      suite,
    } = group;
    const refs = (list: unknown, pattern: RegExp): list is string[] =>
      Array.isArray(list) &&
      list.length <= 24 &&
      new Set(list).size === list.length &&
      list.every(item => typeof item === 'string' && pattern.test(item));
    const taskKey = suiteName;
    const groupId = /^[A-Za-z][\w-]{0,39}$/;
    if (
      typeof id !== 'string' ||
      !groupId.test(id) ||
      keys.has(id.toLowerCase())
    )
      return fail(
        'integration group id must be a unique identifier of 1–40 characters',
      );
    if (!refs(tasks, taskKey) || !tasks.length)
      return fail(
        `integration group ${id}.tasks must be a nonempty array of unique PHASE/TASK keys`,
      );
    if (!refs(dependsOn, groupId))
      return fail(
        `integration group ${id}.dependsOn must be an array of unique group IDs`,
      );
    if (
      !refs(earlyCoding, taskKey) ||
      earlyCoding.some(key => !tasks.includes(key))
    )
      return fail(
        `integration group ${id}.earlyCoding must be an array of keys drawn from its tasks`,
      );
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5)
      return fail(
        `integration group ${id}.maxAttempts must be an integer from 1 to 5`,
      );
    keys.add(id.toLowerCase());
    return {id, tasks, dependsOn, earlyCoding, maxAttempts, suite};
  });
  const entries = Object.entries(taskMap);
  if (entries.some(([key]) => key.startsWith('@'))) fail('reserved task key');
  if (entries.length > 40) fail('at most 40 testing blocks are supported');
  const owned = new Set<string>();
  const policies = new Map<string, TestPlan>();
  for (const [key, suite] of [
    ...entries,
    ...groupInputs.map(
      group => [`@integration/${group.id}`, group.suite] as const,
    ),
  ]) {
    if (
      !/^(?:[\w.-]+|@integration)\/[\w.-]+$/.test(key) ||
      (key.startsWith('@integration/') &&
        !groupInputs.some(group => `@integration/${group.id}` === key)) ||
      !suite ||
      typeof suite !== 'object' ||
      Array.isArray(suite)
    )
      return fail(`invalid task entry ${key}`);
    const {
      framework,
      level,
      files,
      timeoutMs = 120_000,
      afterCoding = false,
      scenario,
      expectedBehavior,
      acceptanceCases = {},
      minLineCoverage,
      minBranchCoverage,
      double,
    } = suite;
    if (
      !frameworks.has(framework) ||
      !levels.has(level) ||
      typeof afterCoding !== 'boolean'
    )
      return fail(`invalid suite settings for ${key}`);
    for (const description of [scenario, expectedBehavior]) {
      if (
        description !== undefined &&
        (typeof description !== 'string' ||
          !description.trim() ||
          description.length > 1000)
      )
        return fail(`invalid scenario or expected behavior for ${key}`);
    }
    if (
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1_000 ||
      timeoutMs > 300_000
    )
      return fail(`invalid timeout for ${key}`);
    if (!Array.isArray(files) || !files.length || files.length > 20)
      return fail(`invalid test files for ${key}`);
    for (const file of files) {
      if (
        typeof file !== 'string' ||
        !testPath.test(file) ||
        owned.has(file.toLowerCase())
      )
        return fail(`invalid or duplicate test path ${String(file)}`);
      owned.add(file.toLowerCase());
    }
    for (const threshold of [minLineCoverage, minBranchCoverage]) {
      if (
        threshold !== undefined &&
        (typeof threshold !== 'number' ||
          !Number.isFinite(threshold) ||
          threshold < 0 ||
          threshold > 100 ||
          framework === 'playwright')
      )
        return fail(`invalid coverage threshold for ${key}`);
    }
    if (
      !acceptanceCases ||
      typeof acceptanceCases !== 'object' ||
      Array.isArray(acceptanceCases) ||
      Object.entries(acceptanceCases).some(
        ([id, name]) =>
          !/^[\w.-]+$/.test(id) ||
          typeof name !== 'string' ||
          !name.trim() ||
          name.length > 250,
      )
    )
      return fail(`invalid acceptance mapping for ${key}`);
    if (
      double !== undefined &&
      (!double ||
        typeof double !== 'object' ||
        !['driver', 'stub', 'mock'].includes(double.kind) ||
        [double.simulates, double.contractVersion, double.scope].some(
          part => typeof part !== 'string' || !part.trim() || part.length > 240,
        ))
    )
      return fail(`invalid test double for ${key}`);
    if (
      key.startsWith('@integration/') &&
      (double ||
        (level !== 'integration' &&
          level !== 'system' &&
          level !== 'acceptance'))
    )
      return fail(
        `formal integration requires an integration, system or acceptance suite using real dependencies (${key})`,
      );
    policies.set(key, {
      framework,
      level,
      files,
      timeoutMs,
      afterCoding,
      ...(scenario ? {scenario} : {}),
      ...(expectedBehavior ? {expectedBehavior} : {}),
      acceptanceCases,
      minLineCoverage,
      minBranchCoverage,
      ...(double
        ? {
            double: {
              kind: double.kind,
              simulates: double.simulates,
              contractVersion: double.contractVersion,
              scope: double.scope,
            },
          }
        : {}),
    });
  }
  const groups = groupInputs.map(({suite: _suite, ...group}) => {
    const key = `@integration/${group.id}`;
    const suite = policies.get(key)!;
    policies.delete(key);
    return {...group, suite};
  });
  return {tasks: policies, groups};
}
