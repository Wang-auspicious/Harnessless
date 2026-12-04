import type {PhaseBlueprint, TaskBlueprint} from '../../core/twin-graph.ts';
import {ForgeError} from '../../../shared/errors.ts';
import type {
  TestFramework,
  TestLevel,
  TestPlan,
  IntegrationGroupSpec,
} from '../../../shared/testing-types.ts';
import {planBottomUp} from './integration-plan.ts';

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
    const taskKey = /^[\w.-]+\/[\w.-]+$/;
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

/** QA Lead applies the approved suite policy to the development contracts before graph compilation. */
export function planJointTesting(
  phases: readonly PhaseBlueprint[],
  policy: ReadonlyMap<string, TestPlan>,
  groups: readonly IntegrationGroupSpec[] = [],
): readonly PhaseBlueprint[] {
  const remaining = new Set(policy.keys());
  const regression: TaskBlueprint[] = [];
  const result = phases.map(phase => {
    const tasks: TaskBlueprint[] = [];
    const gates = new Map(
      phase.tasks
        .filter(t => policy.has(`${phase.code}/${t.code}`))
        .map(t => [t.code, `${t.code}.qa`]),
    );
    for (const [index, dev] of phase.tasks.entries()) {
      const key = `${phase.code}/${dev.code}`;
      const dependencies = (
        dev.dependsOnCodes ?? (index ? [phase.tasks[index - 1]!.code] : [])
      ).map(code => gates.get(code) ?? code);
      tasks.push({...dev, dependsOnCodes: dependencies});
      const suite = policy.get(key);
      if (!suite) continue;
      remaining.delete(key);
      const generatedCode = `${dev.code}.tests`;
      const gateCode = gates.get(dev.code)!;
      if (
        phase.tasks.some(
          t => t.code === generatedCode || t.code === gateCode,
        ) ||
        Object.keys(suite.acceptanceCases).some(
          id => !dev.acceptanceRefs?.includes(id),
        )
      ) {
        throw new ForgeError(
          'VALIDATION_ERROR',
          `Invalid QA plan for ${key}: node code collision or acceptance reference outside the task.`,
          400,
        );
      }
      const acceptanceRefs = suite.double
        ? []
        : Object.keys(suite.acceptanceCases);
      regression.push({
        code: `${phase.code}.${dev.code}.regression`,
        title: `Regression for ${dev.title}`,
        description: `Re-run ${suite.framework} tests against the integrated project before existing certification.`,
        fileScope: [],
        requirementRefs: dev.requirementRefs,
        acceptanceRefs,
        planningRationale:
          'QA Lead verifies that later integration preserved the earlier behavior.',
        inputContract: 'Completed development and local test gates.',
        outputContract: 'Versioned regression evidence.',
        testing: {
          role: 'regression',
          developerCode: dev.code,
          suite: {...suite, level: 'regression'},
        },
      });
      tasks.push(
        {
          ...dev,
          code: generatedCode,
          title: `Independent tests for ${dev.title}`,
          description: [
            dev.description,
            `Write ${suite.level} tests for ${suite.framework} in ${suite.files.join(', ')}.`,
            suite.scenario ? `Scenario: ${suite.scenario}` : '',
            suite.expectedBehavior
              ? `Expected behavior: ${suite.expectedBehavior}`
              : '',
            'Use the frozen specification for expected behavior. Cover normal, invalid and boundary inputs. Do not edit production code, dependency or test configuration. Preserve existing assertions.',
            suite.double
              ? `Generate a ${suite.double.kind} in the owned test files. Model ${suite.double.simulates} at contract ${suite.double.contractVersion}. Scope: ${suite.double.scope}. Use approved interface behavior and keep the test double out of production code.`
              : '',
            `Required test names by acceptance criterion: ${JSON.stringify(suite.acceptanceCases)}`,
          ].join('\n'),
          planningRationale: `QA Lead selected an independent ${suite.level} suite for ${dev.code}.`,
          outputContract:
            'Scoped test source files ready for deterministic execution.',
          fileScope: suite.files,
          acceptanceRefs,
          dependsOnCodes: suite.afterCoding ? [dev.code] : dependencies,
          testing: {role: 'generation', developerCode: dev.code, suite},
        },
        {
          ...dev,
          code: gateCode,
          title: `Test gate for ${dev.title}`,
          description: `Execute required ${suite.framework} ${suite.level} tests and check structured results.`,
          planningRationale: `Requires both ${dev.code} and ${generatedCode} before releasing dependants.`,
          inputContract:
            'Integrated source and independent tests in a Git tree.',
          outputContract: 'Versioned execution evidence and test verdict.',
          fileScope: dev.fileScope?.length
            ? [...dev.fileScope, ...suite.files]
            : [],
          acceptanceRefs,
          dependsOnCodes: [dev.code, generatedCode],
          testing: {role: 'gate', developerCode: dev.code, suite},
        },
      );
    }
    return {...phase, tasks};
  });
  if (remaining.size)
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Unknown QA task(s): ${[...remaining].join(', ')}`,
      400,
    );
  const integrated = planBottomUp(phases, result, policy, groups);
  for (const phase of integrated) {
    for (const task of phase.tasks) {
      if (task.testing?.role !== 'integration') continue;
      regression.push({
        ...task,
        code: `${task.code}.regression`,
        title: `Full-project regression for ${task.testing.integration!.id}`,
        description:
          'Repeat the real integration suite after all project changes are staged.',
        fileScope: [],
        dependsOnTaskKeys: [],
        testing: {
          role: 'regression',
          developerCode: task.code,
          suite: {...task.testing.suite, level: 'regression'},
        },
      });
    }
  }
  const last = integrated.at(-1);
  if (!last || !regression.length) return integrated;
  const dependsOnCodes = last.tasks.map(task => task.code);
  if (regression.some(task => dependsOnCodes.includes(task.code)))
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Regression node code conflicts with a development or testing task.',
      400,
    );
  return [
    ...integrated.slice(0, -1),
    {
      ...last,
      tasks: [
        ...last.tasks,
        ...regression.map(task => ({...task, dependsOnCodes})),
      ],
    },
  ];
}
