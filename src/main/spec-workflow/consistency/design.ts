import type {ChangeBlueprint} from '../../core/spec-compiler.ts';
import {
  simulationSlicePath,
  type TaskBlueprint,
} from '../../core/twin-graph.ts';
import {
  planningList,
  planningNarrative,
  planningText,
} from '../../orchestration/planning-model.ts';
import {asRecord} from '../../../shared/validation.ts';
import type {SourceContract} from './code-checker.ts';

export interface DesignElement {
  id: string;
  taskKey: string;
  module: string;
  responsibility: string;
  contract: string;
  files: readonly string[];
  requirementIds: readonly string[];
  dependencies: readonly string[];
  sourceContracts?: readonly SourceContract[];
}
export interface EngineeringDesign {
  repoId: string;
  origin: 'software_design_model' | 'simulation';
  architecture: string;
  stack: string;
  dataModel: string;
  workflows: string;
  errorHandling: string;
  nonFunctionalDesign: string;
  elements: readonly DesignElement[];
}

export function developmentEntries(
  bp: ChangeBlueprint,
): [string, TaskBlueprint][] {
  return bp.phases.flatMap(phase =>
    phase.tasks.map<[string, TaskBlueprint]>(task => [
      phase.code + '/' + task.code,
      task,
    ]),
  );
}

export function parseEngineeringDesign(
  raw: Record<string, unknown>,
  bp: ChangeBlueprint,
  simulation = false,
): EngineeringDesign {
  const entries = new Map(developmentEntries(bp));
  const architecture = raw['architecture'];
  const nested =
    architecture &&
    typeof architecture === 'object' &&
    !Array.isArray(architecture)
      ? (architecture as Record<string, unknown>)
      : {};
  const stack =
    raw['stack'] ??
    raw['technologyStack'] ??
    raw['techStack'] ??
    raw['technology_stack'] ??
    raw['tech_stack'] ??
    nested['stack'] ??
    nested['technologyStack'];
  const fields = [
    'architecture',
    'stack',
    'dataModel',
    'workflows',
    'errorHandling',
    'nonFunctionalDesign',
  ] as const;
  const design = Object.fromEntries(
    fields.map(key => [
      key,
      planningNarrative(key === 'stack' ? stack : raw[key], key, 3000),
    ]),
  ) as Record<(typeof fields)[number], string>;
  const elements = planningList(
    raw['elements'],
    'design elements',
    80,
    item => {
      const row = asRecord(item, 'design element');
      const taskKey = planningText(row['taskKey'], 'design task', 120);
      const task = entries.get(taskKey);
      if (!task) throw new Error('Unknown design task ' + taskKey);
      entries.delete(taskKey);
      const files = planningList(
        row['files'],
        'design file scopes',
        16,
        value => {
          const scope = planningText(value, 'file scope', 240);
          if (simulation && scope === simulationSlicePath(task.code))
            return scope;
          if (
            !/^[\w@-][\w@./*-]*$/.test(scope) ||
            scope
              .split('/')
              .some(
                part =>
                  !part ||
                  part === '.' ||
                  part === '..' ||
                  part.startsWith('.'),
              )
          ) {
            throw new Error(
              'Invalid repository-relative design file scope ' + scope,
            );
          }
          return scope;
        },
      );
      if (!files.length) throw new Error('Design task requires a file scope.');
      const sourceContracts = planningList<SourceContract>(
        row['sourceContracts'] ?? [],
        'source contracts',
        12,
        value => {
          const contract = asRecord(value, 'source contract');
          const path = planningText(contract['path'], 'contract path', 240);
          const kind = contract['kind'];
          const operation = contract['operation'];
          const name = planningText(contract['name'], 'contract name', 160);
          const symbol = contract['symbol'];
          const method = contract['method'];
          const identifier = /^[A-Za-z_$][\w$]*$/;
          if (
            !/^[\w@-][\w@./-]*$/.test(path) ||
            path.split('/').some(part => !part || part.startsWith('.')) ||
            (operation !== 'retain' &&
              operation !== 'add' &&
              operation !== 'modify' &&
              operation !== 'remove')
          ) {
            throw new Error('Invalid source contract path or operation.');
          }
          if (
            kind === 'route' &&
            typeof method === 'string' &&
            /^(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)$/.test(method) &&
            name.startsWith('/')
          ) {
            return {path, kind, operation, name, method};
          }
          if (
            kind === 'parameter' &&
            typeof symbol === 'string' &&
            identifier.test(symbol) &&
            identifier.test(name)
          ) {
            return {path, kind, operation, name, symbol};
          }
          if (
            (kind === 'symbol' || kind === 'field') &&
            identifier.test(name)
          ) {
            return {path, kind, operation, name};
          }
          throw new Error('Invalid static source contract.');
        },
      );
      return {
        id: bp.repoId + '/' + taskKey,
        taskKey,
        module: planningText(row['module'], 'module', 160),
        responsibility: planningNarrative(
          row['responsibility'],
          'responsibility',
        ),
        contract: planningNarrative(
          row['contract'],
          'interface contract',
          2200,
        ),
        requirementIds: task.requirementRefs ?? [],
        files,
        dependencies: task.dependsOnCodes ?? [],
        sourceContracts,
      };
    },
  );
  if (entries.size)
    throw new Error(
      'Missing design elements for ' + [...entries.keys()].join(', '),
    );
  return {
    ...design,
    repoId: bp.repoId,
    origin: simulation ? 'simulation' : 'software_design_model',
    elements,
  };
}

export function simulationDesign(bp: ChangeBlueprint): EngineeringDesign {
  return parseEngineeringDesign(
    {
      architecture: bp.title,
      stack: 'Unavailable in offline simulation',
      dataModel: 'Unspecified',
      workflows: bp.summary,
      errorHandling: 'See Change specification and acceptance criteria.',
      nonFunctionalDesign:
        'See non-functional requirements and repository gate.',
      elements: developmentEntries(bp).map(([taskKey, task]) => ({
        taskKey,
        module: task.title,
        responsibility: task.description.slice(0, 1200),
        contract: task.outputContract ?? 'See repository gate.',
        files: [simulationSlicePath(task.code)],
      })),
    },
    bp,
    true,
  );
}

export function applyEngineeringDesign(
  bp: ChangeBlueprint,
  design: EngineeringDesign,
  markdown: string,
): ChangeBlueprint {
  const elements = new Map(
    design.elements.map(element => [element.taskKey, element]),
  );
  return {
    ...bp,
    specMarkdown: bp.specMarkdown + '\n\n' + markdown,
    phases: bp.phases.map(phase => ({
      ...phase,
      tasks: phase.tasks.map(task => {
        const designElement = elements.get(phase.code + '/' + task.code)!;
        return {
          ...task,
          fileScope: designElement.files,
          description:
            task.description +
            '\n\nDesign ' +
            designElement.id +
            '\n' +
            designElement.responsibility,
          outputContract: designElement.contract,
        };
      }),
    })),
  };
}
