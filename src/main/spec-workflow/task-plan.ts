import {posix} from 'node:path';
import {sha256Text} from '../core/canonical-json.ts';
import {parseCommandChain} from '../verification/sandbox/command-chain.ts';
import {isConfiguredVerifyCommand} from '../../shared/repository-verification.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';
import {eligibleData, permittedSource} from './local-task-files.ts';
import {localCheckCommands} from './local-task-command.ts';
import {
  bootstrapTaskIssues,
  usesNodeBootstrap,
} from './initial-verification.ts';
import {
  dslArray,
  dslIdentifier,
  dslObject,
  dslOptional,
  dslString,
} from '../core/schema-dsl.ts';
import {
  parseTasksMarkdown,
  plannedTaskSteps,
  taskCardFile,
  type ParsedTasksMdResult,
  type ParsedTaskMdItem,
} from '../orchestration/spec-task-graph.ts';
import {
  arrangeCompactChecks,
  backgroundAcceptanceInstructions,
  compactPlanIssues,
} from './compact-acceptance.ts';
import {extractFrontmatterMap} from './openspec-write-guard.ts';

const MAX_VERIFY_LENGTH = 500;

export const taskOwnership =
  'In tasks.md owner grants write responsibility for implementation only. Use owner:core-builder verifier:qa-visual-verifier to distinguish independent acceptance on the same row. Never change owner to QA, even on a task that includes tests. Roles must agree across the plan, cards and test.md. An explicit assignment applies to linked artifacts without restating it on every line. Missing repetition alone is not a conflict. QA independently checks, reports and retests. A builder cannot sign its own evidence. Metadata never grants approval.';

const taskInputs =
  'Use inputs only for existing read-only project data, source files or check scripts. Never list change documents, package manifests or writable files there. Specifications are provided separately. In JSON use [] for absent inputs or generated outputs. In Markdown omit empty inputs and generated tags.';
export const taskCheckFormat = `${taskInputs} Use one direct verify command of at most ${MAX_VERIFY_LENGTH} characters. The host parses && into direct steps and never sends the chain to a shell. Assert this task's actual outputs. For HTML/CSS, use a scoped script that checks the markup and styles. A syntax check alone proves no behavior. Put longer checks in a scoped project script and grouped scenarios in test.md. ${backgroundAcceptanceInstructions}`;
const line = dslString(1200, 1, /^[^\r\n]+$/);
const taskFile = dslString(200, 1, /^[^\s,;|:<>]+$/);
const fileList = dslOptional(dslArray(taskFile));
const taskFields = {
  title: dslString(56, 1, /^[^\r\n]+$/),
  scope: dslArray(taskFile, 1),
  req: dslArray(dslString(80, 1, /^REQ-[A-Za-z0-9_-]+$/), 1),
  steps: dslArray(line, 1),
  limits: line,
  verify: dslString(MAX_VERIFY_LENGTH, 1, /^[^\r\n]+$/),
  expected: line,
};
const taskRevisionSchema = dslObject({
  revisions: dslArray(
    dslObject({id: dslString(80, 1, /^\d+\.\d+\.\d+$/), ...taskFields}),
    1,
  ),
});
type TaskFields = ReturnType<
  typeof taskRevisionSchema.parse
>['revisions'][number] & {
  inputs?: readonly string[];
  generated?: readonly string[];
};
export const taskPlanSchema = dslObject({
  stages: dslArray(
    dslObject({
      name: dslString(80, 1, /^[^|\r\n]+$/),
      gate: dslIdentifier,
      tasks: dslArray(
        dslObject({
          key: dslIdentifier,
          deps: dslArray(dslIdentifier),
          inputs: fileList,
          generated: fileList,
          ...taskFields,
        }),
        1,
      ),
    }),
    1,
  ),
});

function header(
  id: string,
  project: string,
  dependencies: string[],
  description: string,
  version = '1.0.0',
) {
  return [
    '---',
    'id: ' + id,
    'project: ' + project,
    'description: ' + description,
    'type: tasks',
    'version: ' + version,
    'status: draft',
    'depends_on: [' + dependencies.join(', ') + ']',
    'updated_at: ' + new Date().toISOString(),
    '---',
    '',
  ];
}

function taskLines(
  task: TaskFields,
  deps: readonly string[],
  {independentQA, compact}: {independentQA?: boolean; compact?: boolean} = {},
) {
  const {id} = task;
  return [
    '- [ ] **Task ' +
      id +
      '** ' +
      task.title +
      ' <!-- id:' +
      id +
      ' parent:- deps:' +
      (deps.join(',') || '-') +
      ' owner:core-builder' +
      (independentQA ? ' verifier:qa-visual-verifier' : '') +
      ' scope:' +
      task.scope.join(',') +
      (task.inputs?.length ? ' inputs:' + task.inputs.join(',') : '') +
      (task.generated?.length ? ' generated:' + task.generated.join(',') : '') +
      ' req:' +
      task.req.join(',') +
      ' cp:cp-' +
      id +
      ' verify:' +
      task.verify +
      ' -->',
    ...task.steps.map(step => {
      if (independentQA && task.scope.includes('package.json')) {
        step = step.replace(
          /(^|[，,；;。]\s*)(scripts\.start\s*(?:=|为|:|：)\s*)(node [a-zA-Z0-9_][a-zA-Z0-9_/.-]*\.(?:mjs|cjs|js))(?=\s*(?:[，,；;。]|$))/,
          '$1$2\x60$3\x60',
        );
      }
      return '  - ' + step;
    }),
    '  - 限制：' + task.limits,
    (compact ? '  - 模块自动化测试：' : '  - 验收：') + task.expected,
  ];
}

function sameTask(
  task: ParsedTaskMdItem,
  source: TaskFields,
  deps: readonly string[],
) {
  return (
    task.id === source.id &&
    task.title === source.title &&
    task.owner === 'core-builder' &&
    task.parentId === null &&
    !task.specFile &&
    task.checkpointId === 'cp-' + task.id &&
    !task.scope?.some(path => !isSafeRelativeFilePath(path)) &&
    task.verifyCommand === source.verify &&
    task.scope?.join(',') === source.scope.join(',') &&
    (task.inputs ?? []).join(',') === (source.inputs ?? []).join(',') &&
    (task.generated ?? []).join(',') === (source.generated ?? []).join(',') &&
    task.reqIds.join(',') === source.req.join(',') &&
    task.deps.join(',') === deps.join(',')
  );
}

function taskFileLimit(
  firstModule: boolean,
  scope: readonly string[],
  maxFiles = Infinity,
  moduleMaxFiles = maxFiles,
) {
  return firstModule && scope.includes('package.json')
    ? maxFiles
    : Math.min(maxFiles, moduleMaxFiles);
}

export function bootstrapRevision(
  markdown: string,
  changeId: string,
  maxFiles: number,
  moduleMaxFiles = maxFiles,
) {
  const baseline = parseTasksMarkdown(markdown, changeId);
  const lines = markdown.split(/\r?\n/);
  if (
    baseline.errors.length ||
    !bootstrapTaskIssues(markdown, baseline.tasks, true).length ||
    !baseline.tasks.every(
      t =>
        !t.parentId &&
        !t.checked &&
        !t.specFile &&
        t.owner === 'core-builder' &&
        /^\d+\.\d+\.\d+$/.test(t.id) &&
        t.checkpointId === 'cp-' + t.id &&
        lines[t.lineNumber - 1]?.startsWith('- [ ] **Task ' + t.id + '** ') &&
        /^ {2}- /.test(lines[t.lineNumber] ?? ''),
    )
  )
    return;
  return {
    schema: taskRevisionSchema.json,
    instructions:
      'Repair only the affected task rows. Return JSON revisions using the exact existing numeric id for each row. Keep each assigned req and all obligations. The host preserves dependencies, inputs, IDs, checkpoints and all other rows and renders Markdown. Specify only actual source files and the exact test file in scope (max ' +
      Math.min(maxFiles, moduleMaxFiles) +
      (maxFiles > moduleMaxFiles
        ? ', up to ' + maxFiles + ' only for the initial package.json task'
        : '') +
      '). Use no directory, generated build output, script prefix or npm alias. Build inside the scoped test if needed. For each verify value use node --test tests/<name>.test.mjs or npx playwright test tests/<name>.spec.mjs. A task needs an actual deliverable outside tests. Use plain text in steps, limits and expected, except for required backticks around each script name and its exact command. No tools. Schema: ' +
      JSON.stringify(taskRevisionSchema.json),
    render(raw: unknown) {
      const {revisions} = taskRevisionSchema.parse(raw);
      const changes = new Map(revisions.map(t => [t.id, t]));
      if (
        changes.size !== revisions.length ||
        revisions.some(t => !baseline.tasks.some(old => old.id === t.id))
      )
        throw Error('Use existing task IDs once per revision.');
      const output = [...lines];
      for (const row of [...baseline.tasks].reverse()) {
        const next = changes.get(row.id);
        if (!next) continue;
        if (
          next.scope.length >
            taskFileLimit(
              row === baseline.tasks[0] && !row.deps.length,
              next.scope,
              maxFiles,
              moduleMaxFiles,
            ) ||
          row.reqIds.some(id => !next.req.includes(id))
        )
          throw Error(
            row.id +
              ' must keep its requirements and stay within the file limit.',
          );
        const start = row.lineNumber - 1;
        let end = start + 1;
        while (/^ {2}- /.test(lines[end] ?? '')) end++;
        const replacement = taskLines({...next, inputs: row.inputs}, row.deps, {
          independentQA: true,
        });
        if (
          replacement.join('\n').split('<!--').length !== 2 ||
          replacement.join('\n').split('-->').length !== 2
        )
          throw Error('Use plain text without embedded metadata.');
        output.splice(start, end - start, ...replacement);
      }
      const text = output.join(markdown.includes('\r\n') ? '\r\n' : '\n');
      const parsed = parseTasksMarkdown(text, changeId);
      if (
        parsed.tasks.length !== baseline.tasks.length ||
        parsed.tasks.some((row, i) => {
          const prior = baseline.tasks[i]!;
          const edit = changes.get(prior.id);
          return (
            row.id !== prior.id ||
            row.stageId !== prior.stageId ||
            (edit &&
              !sameTask(row, {...edit, inputs: prior.inputs}, prior.deps))
          );
        })
      )
        throw Error(
          'Task revision failed to round-trip with unchanged identifiers and dependencies.',
        );
      return text;
    },
  };
}

export function renderTaskPlan(
  raw: unknown,
  input: {
    changeId: string;
    project: string;
    dependencies: string[];
    needsBootstrap?: boolean;
    formal?: boolean;
    compact?: boolean;
    maxFiles?: number;
    moduleMaxFiles?: number;
    specifications?: Parameters<typeof bootstrapTaskIssues>[3];
  },
) {
  const {stages} = taskPlanSchema.parse(raw);
  const ids = new Map<string, string>();
  stages.forEach((stage, i) =>
    stage.tasks.forEach((task, j) => {
      if (ids.has(task.key)) throw Error('Duplicate task key ' + task.key);
      ids.set(task.key, '1.' + (i + 1) + '.' + (j + 1));
    }),
  );
  const lines = header(
    input.changeId + '-tasks',
    input.project,
    input.dependencies,
    '实施清单',
  );
  const graph = ['```mermaid', 'flowchart TD'];
  const planned = stages.flatMap(stage => stage.tasks);
  const checks = input.compact ? arrangeCompactChecks(planned) : undefined;
  for (const [i, stage] of stages.entries()) {
    const checkpoint = 'CP-' + (i + 1);
    lines.push(
      '<!-- stage: S' +
        (i + 1) +
        ' | name: ' +
        stage.name +
        ' | gate: ' +
        stage.gate +
        ' -->',
      '## ' + checkpoint + ' ' + stage.name,
      '',
    );
    for (const task of stage.tasks) {
      const limit = taskFileLimit(
        !!input.formal &&
          !!input.needsBootstrap &&
          task === planned[0] &&
          !task.deps.length,
        task.scope,
        input.maxFiles,
        input.moduleMaxFiles,
      );
      if (task.scope.length > limit)
        throw Error(
          task.key +
            ' exceeds the per-task limit of ' +
            limit +
            ' files. Split it and preserve dependencies.',
        );
      const unsafe = task.scope.find(path => !isSafeRelativeFilePath(path));
      if (unsafe)
        throw Error(
          task.key +
            ' scope must name exact relative files, not a directory: ' +
            unsafe,
        );
      const id = ids.get(task.key)!;
      const deps = task.deps.map(key => {
        const dep = ids.get(key);
        if (!dep) throw Error(task.key + ' has unknown dependency ' + key);
        if (Number(dep.split('.')[1]) > i + 1)
          throw Error(task.key + ' depends on later stage ' + key);
        return dep;
      });
      const node = (code: string) => 'T' + code.replaceAll('.', '_');
      graph.push('  ' + node(id) + '[Task ' + id + '] --> ' + checkpoint);
      for (const dep of deps) graph.push('  ' + node(dep) + ' --> ' + node(id));
      const steps = checks?.modules[planned.indexOf(task)] ?? task.steps;
      if (!steps.length)
        throw Error(
          task.key +
            ' needs a deliverable and its module test. Attach final QA to the last deliverable.',
        );
      lines.push(
        ...taskLines({...task, id, steps}, deps, {
          independentQA: input.formal || input.compact,
          compact: input.compact,
        }),
      );
      if (task === planned.at(-1) && checks?.inspection)
        lines.push('  - ' + checks.inspection);
      lines.push('');
    }
  }
  const body = lines.join('\n');
  if (
    body.split('<!--').length !== ids.size + stages.length + 1 ||
    body.split('-->').length !== ids.size + stages.length + 1
  ) {
    const locations: string[] = [];
    const check = (path: string, value: string) => {
      if (/<!--|-->/.test(value)) locations.push(path);
    };
    for (const [index, stage] of stages.entries()) {
      check('stages[' + index + '].name', stage.name);
      for (const task of stage.tasks) {
        for (const [key, value] of Object.entries(task)) {
          const path = task.key + '.' + key;
          if (typeof value === 'string') check(path, value);
          else if (Array.isArray(value))
            value.forEach((item, i) => check(path + '[' + i + ']', item));
        }
      }
    }
    throw Error(
      'Unexpected Markdown metadata in task fields: ' +
        locations.slice(0, 12).join(', ') +
        '. Remove embedded HTML comments and Mermaid arrows. Use deps for ordering. Preserve the direct verification commands, scripts and files. The host renders the graph.',
    );
  }
  const text = [body, ...graph, '```', ''].join('\n');
  const parsed = parseTasksMarkdown(text, input.changeId);
  const errors = taskPlanErrors(
    parsed,
    [],
    input.needsBootstrap
      ? {
          markdown: text,
          formal: !!input.formal,
          specifications: input.specifications,
        }
      : undefined,
  );
  if (input.compact) errors.push(...compactPlanIssues(text, parsed.tasks));
  if (errors.length) throw Error(errors.join('\n'));
  if (
    parsed.stages.length !== stages.length ||
    parsed.stages.some(
      (stage, i) =>
        stage.name !== stages[i]?.name || stage.gate !== stages[i]?.gate,
    )
  )
    throw Error('Stage names and gates must survive Markdown parsing.');
  if (
    parsed.tasks.length !== planned.length ||
    parsed.tasks.some((task, i) => {
      const source = planned[i]!;
      return !sameTask(
        task,
        {...source, id: ids.get(source.key)!},
        source.deps.map(k => ids.get(k)!),
      );
    })
  )
    throw Error(
      'Task fields must round-trip through the Markdown parser without changing metadata.',
    );
  return text;
}

function verifyCommandIssue(command: string) {
  if (command.length > MAX_VERIFY_LENGTH || !isConfiguredVerifyCommand(command))
    return taskCheckFormat;
  try {
    parseCommandChain(command);
  } catch (error) {
    return error instanceof Error ? error.message : 'Invalid command syntax.';
  }
}

export function taskDispatchErrors(parsed: ParsedTasksMdResult) {
  const errors = [...parsed.errors];
  if (!parsed.tasks.length)
    errors.push(
      'No executable tasks. Supply a task list, never a blocker report.',
    );
  for (const task of parsed.tasks) {
    if (
      task.verifier !== undefined &&
      (task.verifier !== 'qa-visual-verifier' || task.owner !== 'core-builder')
    )
      errors.push(
        `Line ${task.lineNumber} has conflicting roles. ${taskOwnership}`,
      );
    if (task.parentId || task.checked || !task.verifyCommand) continue;
    for (const file of task.inputs ?? []) {
      if (!eligibleData(file) && !permittedSource(file))
        errors.push(
          `Line ${task.lineNumber} invalid input ${file}. ${taskInputs}`,
        );
    }
    const issue = verifyCommandIssue(task.verifyCommand);
    if (issue) {
      errors.push(`Line ${task.lineNumber} verify command: ${issue}`);
      continue;
    }
    const command = task.verifyCommand;
    const last = parseCommandChain(command).at(-1);
    if (
      !task.generated?.length &&
      last &&
      /^(?:python3?|node)$/.test(last.executable) &&
      last.args.includes('--out')
    ) {
      try {
        localCheckCommands(
          {verify: command, paths: task.scope ?? [], inputs: task.inputs ?? []},
          command,
        );
      } catch (error) {
        errors.push(
          `Line ${task.lineNumber} verify command: ${String(error)} Use a separate JSON report in a project-relative directory such as .isolated/check.json.`,
        );
      }
    }
  }
  return errors;
}

export function normalizeTaskScope(
  text: string,
  sourcePaths: readonly string[],
  exists: (path: string) => boolean,
) {
  const known = new Set(sourcePaths);
  return text.replace(
    /^(\s*- \[[ xX]\][^\r\n]*?<!--[^\r\n]*?\bscope:\s*)([^\s]+)(?=[^\r\n]*-->)/gm,
    (_match, prefix, scope: string) =>
      prefix +
      scope.replace(/[^,;]+/g, file => {
        if (
          !file.includes('+') ||
          known.has(file) ||
          !isSafeRelativeFilePath(file) ||
          exists(file)
        )
          return file;
        const parts = file.split('+');
        return parts.every(
          path =>
            known.has(path) && isSafeRelativeFilePath(path) && exists(path),
        ) && new Set(parts).size === parts.length
          ? parts.join(',')
          : file;
      }),
  );
}

export function taskPlanErrors(
  parsed: ParsedTasksMdResult,
  sourcePaths: readonly string[] = [],
  bootstrap?: {
    markdown: string;
    formal: boolean;
    specifications?: Parameters<typeof bootstrapTaskIssues>[3];
  },
) {
  const nodePlan = bootstrap?.formal && usesNodeBootstrap(parsed.tasks);
  const existing = new Set(sourcePaths);
  const errors = taskDispatchErrors(parsed);
  if (bootstrap)
    errors.push(
      ...bootstrapTaskIssues(
        bootstrap.markdown,
        parsed.tasks,
        bootstrap.formal,
        bootstrap.specifications,
      ),
    );
  for (const task of parsed.tasks) {
    if (task.parentId) continue;
    const missing = ['owner', 'scope', 'req', 'cp', 'verify'].filter(
      (_, i) =>
        ![
          task.owner,
          task.scope?.length,
          task.reqIds.length,
          task.checkpointId,
          task.verifyCommand,
        ][i],
    );
    if (missing.length)
      errors.push('Line ' + task.lineNumber + ' missing ' + missing.join(', '));
    if (!task.checked && task.owner && task.owner !== 'core-builder')
      errors.push(
        `Line ${task.lineNumber} has the wrong owner. ${taskOwnership}`,
      );
    const joined = task.scope?.find(
      path =>
        !existing.has(path) &&
        path.includes('+') &&
        path.split('+').filter(part => existing.has(part)).length > 1,
    );
    if (joined)
      errors.push(
        `Line ${task.lineNumber} combines existing files in one scope: ${joined}. Separate project paths with commas.`,
      );
    if (!nodePlan && task.generated?.length && !localBuildPlan(task, ''))
      errors.push(
        'Line ' +
          task.lineNumber +
          ' needs a builder and generated build outputs (.html, .svg, .css or .json) in scope plus a check script in scope or read-only inputs. Use two direct commands separated by &&. Keep a generated file in one integration task.',
      );
    const writable = new Set(task.scope?.map(path => path.toLowerCase()));
    for (const file of task.inputs ?? []) {
      if (!isSafeRelativeFilePath(file) || writable.has(file.toLowerCase()))
        errors.push(
          `Line ${task.lineNumber} has an unsafe or writable input: ${file}`,
        );
    }
    const unsafe = task.scope?.filter(p => !isSafeRelativeFilePath(p));
    if (unsafe?.length)
      errors.push(
        'Invalid relative scope on line ' +
          task.lineNumber +
          ': ' +
          JSON.stringify(unsafe) +
          '. Use exact project-relative file paths without wildcards or directory entries.',
      );
  }
  return errors;
}

export type LocalBuild = {
  readonly siteInput?: {command: string; digest: string};
  readonly downstreamChecks?: readonly string[];
  root: string;
  outputs: string[];
  command: string;
};

function legacyBuildDeclaration(instructions: string, check: string) {
  const files =
    /(?:^|[。；])\s*(?:生成产物|Generated outputs?)\s*[:：]\s*([^\r\n。；，]+)/im.exec(
      instructions,
    )?.[1];
  if (!files) return;
  const section = instructions
    .split(/^##[ \t]+(?:完成校验命令|Verification commands?)[ \t]*\r?$/im)[1]
    ?.split(/^##[ \t]+/m)[0];
  const commands = section
    ?.match(
      /^(~~~|```)(?:sh|shell|bash|powershell)?\s*\r?\n([\s\S]*?)^\1[ \t]*\r?$/m,
    )?.[2]
    ?.split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);
  if (!commands || commands.length < 2 || commands.at(-1) !== check) return;
  const outputs = Array.from(files.matchAll(/`([^`]+)`/g), entry => entry[1]!);
  return {
    outputs: outputs.length ? outputs : files.trim().split(/[,、]\s*/),
    command: commands.at(-2)! + ' && ' + check,
  };
}

export function localBuildPlan(
  task: ParsedTaskMdItem,
  instructions: string,
): LocalBuild | undefined {
  const check = task.verifyCommand?.trim();
  if (!check || !task.scope?.length) return;
  const plan = task.generated?.length
    ? {outputs: [...task.generated], command: check}
    : legacyBuildDeclaration(instructions, check);
  if (!plan) return;
  const {outputs, command} = plan;
  if (
    command.length > MAX_VERIFY_LENGTH ||
    !outputs.length ||
    new Set(outputs.map(file => file.toLowerCase())).size !== outputs.length ||
    outputs.some(
      file =>
        !/\.(?:html?|svg|css|json|txt|tsv|csv|js|mjs)$/i.test(file) ||
        !isSafeRelativeFilePath(file) ||
        !task.scope?.includes(file),
    )
  )
    return;
  let scripts: string[];
  try {
    scripts = localCheckCommands(
      {
        verify: command,
        paths: task.scope,
        inputs: task.inputs ?? [],
        build: {command},
      },
      command,
    ).map(step => step.script);
  } catch {
    return;
  }
  if (scripts[0] === scripts[1]) return;
  let root = posix.dirname(outputs[0]!);
  while (
    root !== '.' &&
    [...outputs, scripts[0]!].some(file => !file.startsWith(root + '/'))
  )
    root = posix.dirname(root);
  return {root, outputs, command};
}

export function activeTaskCards(text: string, changeId: string) {
  const parsed = parseTasksMarkdown(text, changeId);
  if (parsed.errors.length || !parsed.tasks.some(t => !t.parentId)) return;
  const cards = new Set(parsed.tasks.map(t => taskCardFile(t.id, t.specFile)));
  // Only canonical card names can be retired by removing their task.
  return (file: string) =>
    !/^tasks\/(?:Task-\d+(?:\.\d+){2}|T\d+)\.md$/i.test(file) ||
    cards.has(file);
}

type TaskCard = {
  content: string;
  generated: boolean;
  previousTemplates?: readonly string[];
};

type CardUpdate = Omit<TaskCard, 'previousTemplates'> & {
  file: string;
  previous?: string;
};

function synchronizeCard(text: string, task: ParsedTaskMdItem) {
  const header = extractFrontmatterMap(text);
  if (header?.fields.type !== 'tasks' || header.fields.status !== 'draft')
    return text;
  const lines = text.split(/(\r?\n)/);
  const start = lines.findIndex(
    line =>
      /^#\s+(?:Task\s+)?([\w.-]+)(?:\s|$)/i.exec(line.trim())?.[1] === task.id,
  );
  if (start < 0) return text;
  const fields = new Map<string, readonly string[]>([
    ['依赖', task.deps],
    ['对应需求', task.reqIds],
    ['目标文件', task.scope!],
    ['只读输入', task.inputs ?? []],
    ['检查点', [task.checkpointId!]],
    ['主责', [task.owner]],
  ]);
  const aliases = new Map([
    ['前置任务', '依赖'],
    ['前置', '依赖'],
    ['需求', '对应需求'],
    ['责任', '主责'],
  ]);
  function fieldValue(name: string, raw: string) {
    const key = aliases.get(name) ?? name;
    const field = fields.get(key);
    if (!field) return raw;
    const match = /^(\s*)([^。；;（(\r]*?)(\s*[。；;（(].*|\s*)$/.exec(raw);
    if (!match) return raw;
    const [, lead = '', body = '', note = ''] = match;
    const tokens = body
      .trim()
      .split(/\s*[,，、]\s*/)
      .map(s => s.replace(/^`([^`]+)`$/g, '$1'));
    if (key === '依赖' && /^(?:无|-|none)$/i.test(body.trim()))
      tokens.length = 0;
    if (tokens.some(id => !structuralToken(key, id))) return raw;
    const expected = cardFieldValues(key, field, tokens, note);
    if (
      tokens.length === expected.length &&
      expected.every(id => tokens.includes(id))
    )
      return raw;
    return lead + (expected.join(', ') || '无') + note;
  }
  let section = '';
  let fence = '';
  // Keep each original line ending, including mixed endings in older cards.
  for (let i = start + 2; i < lines.length; i += 2) {
    const line = lines[i]!;
    const marker = /^\s*(```|~~~)/.exec(line)?.[1];
    if (marker) {
      if (fence === marker) fence = '';
      else if (!fence) fence = marker;
      continue;
    }
    if (fence) {
      if (
        /^(?:完成校验命令|执行与交接|执行与交付|执行检查|验证命令|Verification commands?)$/i.test(
          section,
        ) &&
        task.verifyCommand &&
        sameCheckScript(line, task.verifyCommand)
      )
        lines[i] = task.verifyCommand;
      continue;
    }
    if (/^#\s/.test(line)) break;
    const heading = /^#{2,6}\s+(.+)$/.exec(line);
    if (heading) section = heading[1]!.trim();
    if (!section) {
      if (
        task.owner === 'core-builder' &&
        line.trimStart().startsWith('<!-- id:' + task.id + ' ') &&
        /^\s*<!--[^<>]+-->\s*$/.test(line) &&
        (line.match(/\sowner:/g) ?? []).length === 1 &&
        !/\sverifier:/.test(line)
      ) {
        lines[i] = line.replace(
          / owner:(?:core-builder|qa-visual-verifier)(?=\s)/,
          ' owner:' +
            task.owner +
            (task.verifier ? ' verifier:' + task.verifier : ''),
        );
        continue;
      }
      lines[i] = line.replace(
        /^(依赖|对应需求|目标文件|只读输入|检查点|主责)([：:])(.*)$/,
        (_, key: string, colon: string, value: string) =>
          key + colon + fieldValue(key, value),
      );
    } else if (
      /^(?:任务信息|任务属性|任务元数据|任务概览|任务边界|Task (?:details|metadata))$/i.test(
        section,
      )
    ) {
      lines[i] = line.replace(
        /^(\|\s*([^|]+?)\s*\|)([^|]+)(\|\s*)$/,
        (_, left: string, key: string, value: string, right: string) =>
          left + fieldValue(key, value) + right,
      );
    }
  }
  return lines.join('');
}

function sameCheckScript(line: string, registered: string) {
  if (
    line.trim() === registered ||
    (!line.includes('--out') && !registered.includes('--out'))
  )
    return false;
  const signature = (command: string) => {
    const steps = parseCommandChain(command);
    const step = steps[0];
    if (steps.length !== 1 || !step || !step.args.length) return;
    const args = step.args.slice();
    const flag = args.indexOf('--out');
    if (flag >= 0) {
      if (!args[flag + 1] || args[flag + 1]!.startsWith('-')) return;
      args.splice(flag, 2);
    }
    return JSON.stringify([step.executable, args]);
  };
  try {
    const expected = signature(registered);
    return !!expected && expected === signature(line);
  } catch {
    return false;
  }
}

function cardFieldValues(
  key: string,
  field: readonly string[],
  existing: readonly string[],
  note: string,
) {
  if (key === '对应需求') {
    const parents = existing.filter(id =>
      field.some(child => child.startsWith(id + '-')),
    );
    return [...new Set([...parents, ...field])];
  }
  if (key === '目标文件') {
    const outputs = new Set(Array.from(note.matchAll(/`([^`]+)`/g), m => m[1]));
    return field.filter(path => !outputs.has(path));
  }
  return field;
}

function structuralToken(field: string, value: string) {
  switch (field) {
    case '依赖':
      return /^(?:\d+\.\d+\.\d+|T\d+)$/i.test(value);
    case '对应需求':
      return /^REQ-[\w-]+$/.test(value);
    case '只读输入':
    case '目标文件':
      return !/\s/.test(value) && isSafeRelativeFilePath(value);
    default:
      return /^[\w.-]+$/.test(value);
  }
}

function templateContent(text: string) {
  // Only the host-maintained frontmatter can differ from a historical template.
  return text.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, header =>
    header
      .replace(/^version: \d+\.\d+\.\d+$/m, 'version:')
      .replace(/^depends_on: \[tasks@\d+\.\d+\.\d+\]$/m, 'depends_on:')
      .replace(/^updated_at: \d{4}-\d\d-\d\dT[\d:.]+Z$/m, 'updated_at:'),
  );
}

export function taskCardDigest(content: string) {
  return sha256Text(templateContent(content));
}

function isDerivedCard(prior: TaskCard, task: ParsedTaskMdItem) {
  if (prior.generated) return true;
  const actual = templateContent(prior.content);
  return prior.previousTemplates?.some(
    template =>
      actual === templateContent(template) ||
      actual === templateContent(synchronizeCard(template, task)),
  );
}

export function taskCardUpdates(
  text: string,
  changeId: string,
  read: (file: string) => TaskCard | undefined = () => undefined,
): CardUpdate[] {
  const fields = extractFrontmatterMap(text)?.fields;
  const parsed = parseTasksMarkdown(text, changeId);
  if (
    !fields?.version ||
    !/^\d+\.\d+\.\d+$/.test(fields.version) ||
    !fields.project ||
    taskPlanErrors(parsed).length
  )
    return [];
  const {project, version} = fields;
  const lines = text.split(/\r?\n/);
  return parsed.tasks.flatMap<CardUpdate>(task => {
    if (
      task.parentId ||
      task.checked ||
      !/^(?:\d+\.\d+\.\d+|T\d+)$/i.test(task.id)
    )
      return [];
    const file = taskCardFile(task.id);
    if (task.specFile && task.specFile !== file) return [];
    const prior = read(file);
    const previous = prior?.content;
    if (prior && !isDerivedCard(prior, task)) {
      const content = synchronizeCard(prior.content, task);
      return content === previous
        ? []
        : [{file, previous, content, generated: false}];
    }
    const steps = plannedTaskSteps(lines, task);
    if (
      steps.length < 2 ||
      !steps.some(s =>
        /^(?:(?:流程|计时|界面)?验收|模块自动化测试|Acceptance)[:：]/i.test(s),
      )
    )
      return [];
    const limits = steps.filter(step => step.startsWith('限制：'));
    const versionOnDisk = previous
      ? extractFrontmatterMap(previous)?.fields.version
      : undefined;
    const content = [
      ...header(
        changeId + '-task-' + task.id,
        project,
        ['tasks@' + version],
        'Task ' + task.id,
        versionOnDisk,
      ),
      '# Task ' + task.id + ' ' + task.title,
      '',
      ...(task.verifier
        ? ['实现：' + task.owner, '独立验收：' + task.verifier]
        : []),
      '对应需求：' + task.reqIds.join(', '),
      '目标文件：' + task.scope!.join(', '),
      ...(task.inputs?.length ? ['只读输入：' + task.inputs.join(', ')] : []),
      ...(task.generated?.length
        ? ['生成产物：' + task.generated.join(', ')]
        : []),
      '依赖：' + (task.deps.join(', ') || '-'),
      '检查点：' + task.checkpointId,
      '',
      '## 具体任务内容',
      '',
      ...steps
        .filter(step => !limits.includes(step))
        .map((step, i) => i + 1 + '. ' + step),
      '',
      '## 禁止事项',
      ...limits,
      '仅修改目标文件，遵守已审规格及其 Non-Goals。禁止修改验收契约。',
      '',
      '## 完成校验命令',
      '',
      '~~~sh',
      task.verifyCommand,
      '~~~',
      '',
    ].join('\n');
    const stable = (value: string) => value.replace(/^updated_at:[^\n]*$/m, '');
    if (previous !== undefined && stable(previous) === stable(content))
      return [];
    return [{file, content, previous, generated: true}];
  });
}
