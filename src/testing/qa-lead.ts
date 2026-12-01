import type {PhaseBlueprint, TaskBlueprint} from '../core/twin-graph.ts';
import {ForgeError} from '../shared/errors.ts';
import type {
  TestFramework,
  TestLevel,
  TestPlan,
} from '../shared/testing-types.ts';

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
  const entries = Object.entries(value);
  if (entries.length > 40) fail('at most 40 testing blocks are supported');
  const owned = new Set<string>();
  const policies = new Map<string, TestPlan>();
  for (const [key, suite] of entries) {
    if (
      !/^[\w.-]+\/[\w.-]+$/.test(key) ||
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
      acceptanceCases = {},
      minLineCoverage,
      minBranchCoverage,
    } = suite;
    if (
      !frameworks.has(framework) ||
      !levels.has(level) ||
      typeof afterCoding !== 'boolean'
    )
      return fail(`invalid suite settings for ${key}`);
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
    policies.set(key, {
      framework,
      level,
      files,
      timeoutMs,
      afterCoding,
      acceptanceCases,
      minLineCoverage,
      minBranchCoverage,
    });
  }
  return policies;
}

/** QA Lead applies the approved suite policy to the development contracts before graph compilation. */
export function planJointTesting(
  phases: readonly PhaseBlueprint[],
  policy: ReadonlyMap<string, TestPlan>,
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
      const acceptanceRefs = Object.keys(suite.acceptanceCases);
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
            'Use the frozen specification for expected behavior. Cover normal, invalid and boundary inputs. Do not edit production code, dependency or test configuration. Preserve existing assertions.',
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
  const last = result.at(-1);
  if (!last || !regression.length) return result;
  const dependsOnCodes = last.tasks.map(task => task.code);
  if (regression.some(task => dependsOnCodes.includes(task.code)))
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Regression node code conflicts with a development or testing task.',
      400,
    );
  return [
    ...result.slice(0, -1),
    {
      ...last,
      tasks: [
        ...last.tasks,
        ...regression.map(task => ({...task, dependsOnCodes})),
      ],
    },
  ];
}
