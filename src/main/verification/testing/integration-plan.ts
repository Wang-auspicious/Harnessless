import {scopesOverlap} from '../../core/glob-scope.ts';
import type {PhaseBlueprint, TaskBlueprint} from '../../core/twin-graph.ts';
import {ForgeError} from '../../../shared/errors.ts';
import type {
  IntegrationGroupPlan,
  IntegrationGroupSpec,
  TestPlan,
} from '../../../shared/testing-types.ts';

export function integrationCode(id: string): string {
  return `integration.${id}`;
}

function integrationError(message: string): never {
  throw new ForgeError(
    'VALIDATION_ERROR',
    `Bottom-up integration: ${message}`,
    400,
  );
}

export function orderIntegrationGroups(
  groups: readonly IntegrationGroupSpec[],
) {
  const byId = new Map(groups.map(group => [group.id, group]));
  const ordered = new Map<string, IntegrationGroupSpec>();
  const visiting = new Set<string>();
  const visit = (id: string) => {
    if (ordered.has(id)) return;
    const group =
      byId.get(id) ?? integrationError(`unknown dependency group ${id}`);
    if (visiting.has(id)) integrationError(`cycle involving ${id}`);
    visiting.add(id);
    group.dependsOn.forEach(visit);
    visiting.delete(id);
    ordered.set(id, group);
  };
  groups.forEach(group => visit(group.id));
  return [...ordered.values()];
}

export function planBottomUp(
  original: readonly PhaseBlueprint[],
  joint: readonly PhaseBlueprint[],
  suites: ReadonlyMap<string, TestPlan>,
  groups: readonly IntegrationGroupSpec[],
): readonly PhaseBlueprint[] {
  if (!groups.length) return joint;
  const fail = integrationError;
  const developers = new Map(
    original.flatMap((phase, phaseIndex) =>
      phase.tasks.map(
        (task, index) =>
          [
            `${phase.code}/${task.code}` as string,
            {
              task,
              phase,
              phaseIndex,
              dependencies: (
                task.dependsOnCodes ??
                (index ? [phase.tasks[index - 1]!.code] : [])
              ).map(code => `${phase.code}/${code}`),
            },
          ] as const,
      ),
    ),
  );
  if (
    new Set(original.map(phase => phase.code)).size !== original.length ||
    developers.size !==
      original.reduce((size, phase) => size + phase.tasks.length, 0)
  )
    fail('phase and task keys must be unique');
  const owner = new Map<string, string>();
  const early = new Set<string>();
  for (const group of groups) {
    for (const key of group.tasks) {
      const developer = developers.get(key);
      if (
        !developer?.task.fileScope?.length ||
        !suites.has(key) ||
        owner.has(key)
      )
        fail(
          `task ${key} must have one group, a task suite and a declared source scope`,
        );
      owner.set(key, group.id);
    }
    for (const key of group.earlyCoding) {
      if (!developers.get(key)?.task.inputContract?.trim())
        fail(`early coding for ${key} requires an approved input contract`);
      early.add(key);
    }
  }
  const owned = [...owner.keys()];
  for (const [index, key] of owned.entries()) {
    const source = developers.get(key)!.task.fileScope!;
    if (
      owned
        .slice(index + 1)
        .some(other =>
          scopesOverlap(source, developers.get(other)!.task.fileScope!),
        )
    )
      fail(`ambiguous source ownership at ${key}`);
    if (
      [...suites.values(), ...groups.map(group => group.suite)].some(suite =>
        scopesOverlap(source, suite.files),
      )
    )
      fail(`source scope for ${key} overlaps owned test files`);
  }

  const plans = new Map<string, IntegrationGroupPlan>();
  const byId = new Map(groups.map(group => [group.id, group]));
  const ancestors = new Map<string, Set<string>>();
  const visiting = new Set<string>();
  for (const group of orderIntegrationGroups(groups)) {
    const {id} = group;
    const parents = group.dependsOn.map(parent => plans.get(parent)!);
    const phaseIndex = Math.max(
      ...group.tasks.map(key => developers.get(key)!.phaseIndex),
      ...parents.map(parent =>
        original.findIndex(phase => phase.code === parent.phase),
      ),
    );
    const result: IntegrationGroupPlan = {
      ...group,
      phase: original[phaseIndex]!.code,
      level: Math.max(-1, ...parents.map(parent => parent.level)) + 1,
      strategy: 'bottom_up',
    };
    plans.set(id, result);
    ancestors.set(
      id,
      new Set(
        parents.flatMap(parent => [parent.id, ...ancestors.get(parent.id)!]),
      ),
    );
  }

  const checked = new Set<string>();
  const checkDependencies = (key: string) => {
    if (checked.has(key)) return;
    if (visiting.has(key))
      fail(`development dependency cycle involving ${key}`);
    visiting.add(key);
    const group = owner.get(key)!;
    for (const dependency of developers.get(key)!.dependencies) {
      const lower = owner.get(dependency);
      if (!lower || (group !== lower && !ancestors.get(group)!.has(lower)))
        fail(
          `task ${key} depends on ${dependency} without a matching integration dependency`,
        );
      checkDependencies(dependency);
    }
    visiting.delete(key);
    checked.add(key);
  };
  owned.forEach(checkDependencies);

  return joint.map(phase => {
    const tasks: TaskBlueprint[] = phase.tasks.map(task => {
      const key = `${phase.code}/${task.code}`;
      if (
        early.has(key) ||
        (task.testing?.role === 'generation' &&
          early.has(`${phase.code}/${task.testing.developerCode}`) &&
          !task.testing.suite.afterCoding)
      )
        return {...task, dependsOnCodes: []};
      if (
        task.testing?.role === 'gate' &&
        owner.has(`${phase.code}/${task.testing.developerCode}`)
      ) {
        const sourceKey = `${phase.code}/${task.testing.developerCode}`;
        const dependencies = ['stub', 'mock'].includes(
          task.testing.suite.double?.kind ?? '',
        )
          ? []
          : developers.get(sourceKey)!.dependencies;
        const gates = dependencies.map(dep => {
          const kind = suites.get(dep)?.double?.kind;
          if (kind !== 'stub' && kind !== 'mock') return `${dep}.qa`;
          const group = plans.get(owner.get(dep)!)!;
          if (
            group.id === owner.get(sourceKey) ||
            original.findIndex(item => item.code === group.phase) >
              developers.get(sourceKey)!.phaseIndex
          )
            return fail(
              `task ${sourceKey} requires a true local dependency or an earlier formal group for ${dep}`,
            );
          return `${group.phase}/${integrationCode(group.id)}`;
        });
        return {
          ...task,
          dependsOnTaskKeys: [...new Set(gates)],
          testing: {...task.testing, module: {key: sourceKey, dependencies}},
        };
      }
      return task;
    });
    for (const group of plans.values()) {
      if (group.phase !== phase.code) continue;
      const code = integrationCode(group.id);
      if (
        tasks.some(task => task.code === code || task.code === `${code}.tests`)
      )
        fail(`generated node code collision for ${group.id}`);
      const dependencies = [
        ...group.tasks.map(key => `${key}.qa`),
        ...group.dependsOn.map(
          id => `${plans.get(id)!.phase}/${integrationCode(id)}`,
        ),
      ];
      const participants = [
        ...group.tasks,
        ...[...ancestors.get(group.id)!].flatMap(id => byId.get(id)!.tasks),
      ];
      const acceptance = new Set(
        participants.flatMap(
          key => developers.get(key)!.task.acceptanceRefs ?? [],
        ),
      );
      const acceptanceRefs = Object.keys(group.suite.acceptanceCases);
      if (acceptanceRefs.some(id => !acceptance.has(id)))
        fail(
          `suite for ${group.id} references acceptance outside its integration scope`,
        );
      const sourceScope = participants.flatMap(
        key => developers.get(key)!.task.fileScope!,
      );
      const relatedSuites = [
        ...participants.map(key => suites.get(key)!),
        ...[...ancestors.get(group.id)!].map(id => byId.get(id)!.suite),
        group.suite,
      ];
      const contracts = participants.map(key => {
        const task = developers.get(key)!.task;
        return `${key}: ${task.title}\n${task.description}\nInput: ${task.inputContract ?? ''}\nOutput: ${task.outputContract ?? ''}\nFiles: ${task.fileScope!.join(', ')}`;
      });
      const common = {
        requirementRefs: [
          ...new Set(
            participants.flatMap(
              key => developers.get(key)!.task.requirementRefs ?? [],
            ),
          ),
        ],
        acceptanceRefs,
        planningRationale: `Bottom-up integration for ${group.id} after its verified dependencies.`,
        inputContract: contracts.join('\n\n'),
      };
      tasks.push(
        {
          ...common,
          code: `${code}.tests`,
          title: `Generate integration tests for ${group.id}`,
          description: `Write ${group.suite.framework} tests in ${group.suite.files.join(', ')}. Exercise real collaboration between ${participants.join(', ')} with no substituted module interfaces. Required case names: ${JSON.stringify(group.suite.acceptanceCases)}. Keep test data and fixtures in the authorized test files.`,
          outputContract:
            'Tracked integration suite exercising real module boundaries.',
          fileScope: group.suite.files,
          dependsOnCodes: [],
          dependsOnTaskKeys: group.suite.afterCoding ? dependencies : [],
          testing: {
            role: 'generation',
            developerCode: code,
            suite: group.suite,
            integration: group,
          },
        },
        {
          ...common,
          code,
          title: `Integrate ${group.id}`,
          description: `Assemble verified member versions, run ${group.suite.level} tests and replay related regressions.`,
          outputContract:
            'Git tree admitted only after all required suites pass.',
          fileScope: [
            ...new Set([
              ...sourceScope,
              ...relatedSuites.flatMap(suite => suite.files),
            ]),
          ],
          dependsOnCodes: [`${code}.tests`],
          dependsOnTaskKeys: dependencies,
          testing: {
            role: 'integration',
            developerCode: code,
            suite: group.suite,
            integration: group,
          },
        },
      );
    }
    return {...phase, tasks};
  });
}
