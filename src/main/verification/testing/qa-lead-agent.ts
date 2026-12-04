import type {IAgentAdapterHub} from '../../daemon/adapters/contracts.ts';
import type {PhaseBlueprint} from '../../core/twin-graph.ts';
import {
  invokePlanningModel,
  planningList,
  planningNarrative,
  planningText,
} from '../../orchestration/planning-model.ts';
import {asRecord} from '../../../shared/validation.ts';
import type {MissionRecord} from '../../../shared/v3-types.ts';
import type {ForgeStore} from '../../persistence/database.ts';
import {planJointTesting, readJointTestPolicy} from './qa-lead.ts';

type Policy = ReturnType<typeof readJointTestPolicy>;
export interface QaPlanningRecord {
  readonly origin:
    | 'qa_lead'
    | 'hybrid'
    | 'configuration'
    | 'configuration_fallback'
    | 'simulation';
  readonly strategy: string;
  readonly environment: string;
  readonly manualVerification: readonly {
    acceptanceId: string;
    procedure: string;
  }[];
  readonly policy: {
    schemaVersion: 2;
    strategy: 'bottom_up';
    tasks: Record<string, unknown>;
    integrationGroups: Policy['groups'];
  };
  readonly diagnostic?: string;
}

function policyDocument(policy: Policy): QaPlanningRecord['policy'] {
  return {
    schemaVersion: 2,
    strategy: 'bottom_up',
    tasks: Object.fromEntries(policy.tasks),
    integrationGroups: policy.groups,
  };
}

export async function planQaLead(input: {
  store: ForgeStore;
  adapters: IAgentAdapterHub;
  mission: MissionRecord;
  cwd: string;
  phases: readonly PhaseBlueprint[];
  config: Policy | null;
  hybrid: boolean;
  context: unknown;
  signal?: AbortSignal;
}): Promise<{record: QaPlanningRecord; phases: readonly PhaseBlueprint[]}> {
  const {config, phases} = input;
  const configured = (
    origin: QaPlanningRecord['origin'],
    diagnostic?: string,
  ) => ({
    record: {
      origin,
      strategy: config
        ? 'Repository-approved TestPilot-QA policy'
        : 'Simulation stock verification graph',
      environment: config
        ? 'Repository worktree and configured test adapters'
        : 'Offline simulation',
      manualVerification: [],
      policy: policyDocument(config ?? {tasks: new Map(), groups: []}),
      diagnostic,
    },
    phases: config
      ? planJointTesting(phases, config.tasks, config.groups)
      : phases,
  });
  if (input.mission.executionMode === 'simulation')
    return configured('simulation');
  if (config && !input.hybrid) return configured('configuration');

  const taskCatalog = phases.flatMap(phase =>
    phase.tasks.map((task, index) => ({
      key: phase.code + '/' + task.code,
      code: task.code,
      acceptanceIds: task.acceptanceRefs ?? [],
      dependsOn: (
        task.dependsOnCodes ?? (index ? [phase.tasks[index - 1]!.code] : [])
      ).map(code => phase.code + '/' + code),
      sourceScope: task.fileScope ?? [],
    })),
  );
  const acceptance = new Set(taskCatalog.flatMap(task => task.acceptanceIds));
  const exampleTask = taskCatalog.find(task => !config?.tasks.has(task.key));
  const taskKey = (value: unknown) => {
    if (typeof value !== 'string' || value.includes('/')) return value;
    const matches = taskCatalog.filter(task => task.code === value);
    return matches.length === 1 ? matches[0]!.key : value;
  };
  try {
    return await invokePlanningModel({
      ...input,
      capability: 'qa_lead',
      role: 'qa_lead',
      instruction: [
        'You are the QA Lead. Plan independent tests for this repository using the supplied requirements, design, development tasks and source context.',
        'Choose supported frameworks from node, pytest, vitest, jest, playwright. Use Playwright only for a real browser workflow with a configured target. Use existing project test conventions and do not invent runtime prerequisites.',
        'Return the full object from the example with a numeric schemaVersion and a policy object. Use taskCatalog as the source of exact task keys, dependency keys and acceptance IDs.',
        'Create an executable suite where automated coverage is practical. Map each criterion in acceptanceCases from its exact acceptance ID to the exact unique test case name. Every required acceptance ID needs an automatic mapping or a concrete manual procedure. Use manualVerification:[] when automatic coverage is complete. Each manual entry must have acceptanceId and procedure.',
        'For test files use unique scoped paths under tests/, test/, __tests__/ or e2e/. Use levels unit, integration, system, acceptance or regression. Each suite has string scenario and expectedBehavior fields. Use driver/stub/mock only in task suites.',
        'Use formal Bottom-Up integration groups only for tasks with distinct non-overlapping source scopes, covering each member with a task suite. If a member depends on another task, include that task in the same group or in an ancestor group listed through dependsOn. Use integrationGroups:[] when the source scopes or dependencies do not allow a valid grouping. A group must use actual PHASE/TASK keys in tasks, group IDs in dependsOn and an integer maxAttempts from 1 to 5. Set earlyCoding:[] unless explicitly warranted. Formal suites must exercise real dependencies and have level integration, system or acceptance.',
        'Include regression scope and retry tradeoffs in strategy. Preserve any supplied repository policy entries and output only additions to them.',
      ].join('\n'),
      outputExample: {
        strategy: 'Unit checks and targeted regression.',
        environment: 'Node.js in the worktree.',
        manualVerification: [],
        policy: {
          schemaVersion: 2,
          strategy: 'bottom_up',
          tasks: exampleTask
            ? {
                [exampleTask.key]: {
                  framework: 'node',
                  level: 'unit',
                  files: ['tests/feature.test.mjs'],
                  acceptanceCases: Object.fromEntries(
                    exampleTask.acceptanceIds.map(id => [id, 'verifies ' + id]),
                  ),
                  scenario: 'Supply an invalid input.',
                  expectedBehavior: 'The input is rejected.',
                },
              }
            : {},
          integrationGroups: exampleTask
            ? [
                {
                  id: 'feature',
                  tasks: [exampleTask.key],
                  dependsOn: [],
                  earlyCoding: [],
                  maxAttempts: 2,
                  suite: {
                    framework: 'node',
                    level: 'integration',
                    files: ['tests/feature-integration.test.mjs'],
                    acceptanceCases: {},
                    scenario:
                      'Exercise the feature through its public interface.',
                    expectedBehavior:
                      'The integrated components reject the invalid input.',
                  },
                },
              ]
            : [],
        },
      },
      context: {
        project: input.context,
        phases,
        taskCatalog,
        constraints: config ? policyDocument(config) : null,
      },
      validate(data) {
        const strategy = planningNarrative(data['strategy'], 'strategy');
        const environment = planningNarrative(
          data['environment'],
          'environment',
        );
        const manualVerification = planningList(
          data['manualVerification'],
          'manualVerification',
          100,
          item => {
            const entry = asRecord(item, 'manual acceptance verification');
            const acceptanceId = planningText(
              entry['acceptanceId'] ??
                entry['acceptanceCriterionId'] ??
                entry['acId'],
              'AC reference',
              100,
            );
            if (!acceptance.has(acceptanceId))
              throw new Error('Unknown acceptance ID ' + acceptanceId);
            return {
              acceptanceId,
              procedure: planningText(
                entry['procedure'],
                'manual procedure',
                600,
              ),
            };
          },
        );
        if (
          new Set(manualVerification.map(item => item.acceptanceId)).size !==
          manualVerification.length
        ) {
          throw new Error('Duplicate manual acceptance references.');
        }
        const raw = asRecord(data['policy'], 'QA policy');
        if (raw['schemaVersion'] !== 2 || raw['strategy'] !== 'bottom_up') {
          throw new Error('QA policy must use schemaVersion 2 and bottom_up.');
        }
        const taskSuites = asRecord(raw['tasks'], 'QA task suites');
        const integrationGroups = planningList(
          raw['integrationGroups'],
          'integrationGroups',
          24,
          item => {
            const group = asRecord(item, 'integration group');
            const {tasks, earlyCoding} = group;
            return {
              ...group,
              tasks: Array.isArray(tasks) ? tasks.map(taskKey) : tasks,
              earlyCoding: Array.isArray(earlyCoding)
                ? earlyCoding.map(taskKey)
                : earlyCoding,
            };
          },
        );
        const taskEntries = Object.entries(taskSuites).map(
          ([key, suite]) => [taskKey(key) as string, suite] as const,
        );
        if (
          new Set(taskEntries.map(([key]) => key)).size !== taskEntries.length
        )
          throw new Error(
            'Duplicate QA task key after resolving task references.',
          );
        const generated = readJointTestPolicy(
          JSON.stringify({
            ...raw,
            tasks: Object.fromEntries(taskEntries),
            integrationGroups,
          }),
        );
        for (const suite of [
          ...generated.tasks.values(),
          ...generated.groups.map(g => g.suite),
        ]) {
          if (!suite.scenario || !suite.expectedBehavior)
            throw new Error(
              'Each new suite requires scenario and expectedBehavior.',
            );
        }
        if (
          config &&
          (generated.groups.some(g =>
            config.groups.some(c => c.id.toLowerCase() === g.id.toLowerCase()),
          ) ||
            [...generated.tasks.keys()].some(key => config.tasks.has(key)))
        ) {
          throw new Error(
            'QA proposal overlaps a repository-approved policy entry.',
          );
        }
        const merged = readJointTestPolicy(
          JSON.stringify(
            policyDocument({
              tasks: new Map([...(config?.tasks ?? []), ...generated.tasks]),
              groups: [...(config?.groups ?? []), ...generated.groups],
            }),
          ),
        );
        const joint = planJointTesting(phases, merged.tasks, merged.groups);
        const mapped = new Set(
          joint.flatMap(p =>
            p.tasks.flatMap(t =>
              t.testing && t.testing.role !== 'generation'
                ? (t.acceptanceRefs ?? [])
                : [],
            ),
          ),
        );
        for (const item of manualVerification) mapped.add(item.acceptanceId);
        if ([...acceptance].some(id => !mapped.has(id))) {
          throw new Error(
            'Missing automatic or manual acceptance verification for ' +
              [...acceptance].filter(id => !mapped.has(id)).join(', '),
          );
        }
        return {
          record: {
            origin: config ? ('hybrid' as const) : ('qa_lead' as const),
            strategy,
            environment,
            manualVerification,
            policy: policyDocument(merged),
          },
          phases: joint,
        };
      },
    });
  } catch (error) {
    input.signal?.throwIfAborted();
    if (!config) throw error;
    return configured(
      'configuration_fallback',
      error instanceof Error ? error.message : String(error),
    );
  }
}
