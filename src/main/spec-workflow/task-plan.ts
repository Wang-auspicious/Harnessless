import {posix} from 'node:path';
import {sha256Text} from '../core/canonical-json.ts';
import {parseCommandChain} from '../verification/sandbox/command-chain.ts';
import {isConfiguredVerifyCommand} from '../../shared/repository-verification.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';
import {localCheckCommands} from './local-task-command.ts';
import {plannedInitialTest} from './initial-verification.ts';
import {
  dslArray,
  dslIdentifier,
  dslObject,
  dslOptional,
  dslString,
} from '../core/schema-dsl.ts';
import {
  parseTasksMarkdown,
  taskCardFile,
  type ParsedTasksMdResult,
  type ParsedTaskMdItem,
} from '../orchestration/spec-task-graph.ts';
import {extractFrontmatterMap} from './openspec-write-guard.ts';

const MAX_VERIFY_LENGTH = 500;

export const taskOwnership =
  'Each tasks.md row assigns an implementation deliverable to core-builder. Independent QA belongs in test.md under the same task ID. The builder can produce evidence but cannot approve it.';

export const taskCheckFormat = `Use one direct verify command of at most ${MAX_VERIFY_LENGTH} characters. The host parses && into direct steps and never sends the chain to a shell. Put longer checks in a scoped project script and manual checks in test.md.`;
const line = dslString(1200, 1, /^[^\r\n]+$/);
const taskFile = dslString(200, 1, /^[^\s,;|:<>]+$/);
const fileList = dslOptional(dslArray(taskFile));
export const taskPlanSchema = dslObject({
  stages: dslArray(
    dslObject({
      name: dslString(80, 1, /^[^|\r\n]+$/),
      gate: dslIdentifier,
      tasks: dslArray(
        dslObject({
          key: dslIdentifier,
          title: dslString(56, 1, /^[^\r\n]+$/),
          deps: dslArray(dslIdentifier),
          scope: dslArray(taskFile, 1),
          inputs: fileList,
          generated: fileList,
          req: dslArray(dslString(80, 1, /^REQ-[A-Za-z0-9_-]+$/), 1),
          steps: dslArray(line, 1),
          limits: line,
          verify: dslString(MAX_VERIFY_LENGTH, 1, /^[^\r\n]+$/),
          expected: line,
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

export function renderTaskPlan(
  raw: unknown,
  input: {
    changeId: string;
    project: string;
    dependencies: string[];
    needsBootstrap?: boolean;
    maxFiles?: number;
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
      if (input.maxFiles && task.scope.length > input.maxFiles)
        throw Error(
          task.key +
            ' exceeds the per-task limit of ' +
            input.maxFiles +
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
      lines.push(
        '- [ ] **Task ' +
          id +
          '** ' +
          task.title +
          ' <!-- id:' +
          id +
          ' parent:- deps:' +
          (deps.join(',') || '-') +
          ' owner:core-builder scope:' +
          task.scope.join(',') +
          (task.inputs?.length ? ' inputs:' + task.inputs.join(',') : '') +
          (task.generated?.length
            ? ' generated:' + task.generated.join(',')
            : '') +
          ' req:' +
          task.req.join(',') +
          ' cp:cp-' +
          id +
          ' verify:' +
          task.verify +
          ' -->',
        ...task.steps.map(step => '  - ' + step),
        '  - 限制：' + task.limits,
        '  - 验收：' + task.expected,
        '',
      );
    }
  }
  const body = lines.join('\n');
  if (
    body.split('<!--').length !== ids.size + stages.length + 1 ||
    body.split('-->').length !== ids.size + stages.length + 1
  )
    throw Error(
      'Unexpected Markdown metadata in task fields. Return plain steps only. Remove HTML comments, task rows and Mermaid arrows. The host renders them.',
    );
  const text = [body, ...graph, '```', ''].join('\n');
  const parsed = parseTasksMarkdown(text, input.changeId);
  const errors = taskPlanErrors(parsed);
  if (errors.length) throw Error(errors.join('\n'));
  if (
    parsed.stages.length !== stages.length ||
    parsed.stages.some(
      (stage, i) =>
        stage.name !== stages[i]?.name || stage.gate !== stages[i]?.gate,
    )
  )
    throw Error('Stage names and gates must survive Markdown parsing.');
  const planned = stages.flatMap(stage => stage.tasks);
  if (
    input.needsBootstrap &&
    (planned.some(task => task.scope.includes('package.json')) ||
      planned[0]?.verify.startsWith('node --test '))
  ) {
    const first = planned[0]!;
    if (planned.slice(1).some(t => t.scope.includes('package.json')))
      throw Error(
        'Declare all scripts in the initial package.json task, including start if needed. Later tasks cannot replace verification scripts. Use explicit test file commands.',
      );
    if (planned.slice(1).some(t => !t.deps.length))
      throw Error(
        'Every later task must depend directly or transitively on the initial Node task.',
      );
    if (first.deps.length || !plannedInitialTest(text, first.scope))
      throw Error(
        'First Node task must have no deps and include the actual test file. Set verify to node --test <scoped-file>.test.js (.mjs and .cjs also supported). If using package.json, include it here and match scripts.test to verify.',
      );
  }
  if (
    parsed.tasks.length !== planned.length ||
    parsed.tasks.some((task, i) => {
      const source = planned[i]!;
      return (
        task.id !== ids.get(source.key) ||
        task.title !== source.title ||
        task.owner !== 'core-builder' ||
        task.parentId !== null ||
        task.specFile ||
        task.checkpointId !== 'cp-' + task.id ||
        task.scope?.some(path => !isSafeRelativeFilePath(path)) ||
        task.verifyCommand !== source.verify ||
        task.scope?.join(',') !== source.scope.join(',') ||
        (task.inputs ?? []).join(',') !== (source.inputs ?? []).join(',') ||
        (task.generated ?? []).join(',') !==
          (source.generated ?? []).join(',') ||
        task.reqIds.join(',') !== source.req.join(',') ||
        task.deps.join(',') !== source.deps.map(k => ids.get(k)).join(',')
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
    if (task.parentId || task.checked || !task.verifyCommand) continue;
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
) {
  const existing = new Set(sourcePaths);
  const errors = taskDispatchErrors(parsed);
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
    if (task.generated?.length && !localBuildPlan(task, ''))
      errors.push(
        'Line ' +
          task.lineNumber +
          ' needs a builder and generated output in scope plus a check script in scope or read-only inputs. Use two direct commands separated by &&. Keep a generated file in one integration task.',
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
        !/\.(?:html?|svg|css|json)$/i.test(file) ||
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
    const steps: string[] = [];
    for (let n = task.lineNumber; n < lines.length; n++) {
      const match = /^ {2}- (.+)$/.exec(lines[n]!);
      if (!match) break;
      steps.push(match[1]!);
    }
    if (
      steps.length < 2 ||
      !steps.some(s => /^(?:(?:流程|计时|界面)?验收|Acceptance)[:：]/i.test(s))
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
