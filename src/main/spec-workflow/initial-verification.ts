import {
  parseTasksMarkdown,
  type ParsedTaskMdItem,
} from '../orchestration/spec-task-graph.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';

export const loopbackCheck =
  "node -e \"let c=require('node:child_process').spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'0'}}),s='';function end(n){c.kill();process.exit(n)}setTimeout(end,10000,1);c.on('exit',()=>end(1));c.stdout.on('data',b=>{s+=b;let m=s.match(/http:[/][/]127[.]0[.]0[.]1:[0-9]+(?=\\s)/);if(m)fetch(m[0],{redirect:'error'}).then(async r=>end(r.status===200&&(await r.text()).trim()?0:1),()=>end(1))})\"";

export interface InitialVerification {
  scripts?: Record<string, string>;
  command: string;
  http: boolean;
}

export function nodeTestFiles(command: string) {
  if (!command.startsWith('node --test ')) return [];
  const files = command.slice(12).split(' ');
  return new Set(files).size === files.length &&
    files.every(
      file =>
        isSafeRelativeFilePath(file) &&
        /^[a-zA-Z0-9_][a-zA-Z0-9_/.-]*\.test\.(?:mjs|cjs|js)$/.test(file),
    )
    ? files
    : [];
}

export function frozenTestFiles(command: string) {
  const files: string[] = [];
  for (const step of command.split(' && ')) {
    const node = nodeTestFiles(step);
    if (node.length) files.push(...node);
    else {
      const spec = /^npx playwright test (tests\/[\w-]+\.spec\.[cm]?js)$/.exec(
        step,
      )?.[1];
      if (!spec || !isSafeRelativeFilePath(spec)) return [];
      files.push(spec);
    }
  }
  return new Set(files).size === files.length ? files : [];
}

export function frozenPythonModule(card: string) {
  const modules = new Set(
    Array.from(
      card.matchAll(
        /^python scripts\/verify\.py --module ([a-z][a-z0-9_]{0,63})\r?$/gm,
      ),
      m => m[1]!,
    ),
  );
  if (modules.size !== 1) return;
  const [name] = modules;
  if (
    !card
      .split(/\r?\n/)
      .includes('python scripts/run_tests.py --module ' + name)
  )
    return;
  return {
    command: 'python scripts/verify.py --module ' + name,
    manifests: [
      'scripts/verify.py',
      'scripts/run_tests.py',
      'tests/test_' + name + '.py',
    ],
  };
}

export function initialTask(rows: readonly ParsedTaskMdItem[]) {
  const roots = rows.filter(t => !t.deps.length);
  const owners = roots.filter(t => t.scope?.includes('package.json'));
  if (owners.length === 1) return owners[0];
  if (
    roots.length === 1 &&
    roots[0] === rows[0] &&
    !rows.some(t =>
      t.scope?.some(file => file.toLowerCase() === 'package.json'),
    )
  )
    return roots[0];
}

function testCommands(text: string) {
  const commands = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith('node --test ')) commands.add(line.trim());
    for (const match of line.matchAll(/`(node --test [^`]+)`/g))
      commands.add(match[1]!);
  }
  return commands;
}

function standaloneCommand(markdown: string, task: ParsedTaskMdItem) {
  const lines = markdown.split(/\r?\n/);
  let end = task.lineNumber;
  while (end < lines.length && !/^\S|^\s*-\s*\[[ xX]\]/.test(lines[end]!))
    end++;
  const commands = testCommands(lines.slice(task.lineNumber, end).join('\n'));
  if (task.verifyCommand) commands.add(task.verifyCommand);
  else if (/\bverify\s*:/i.test(lines[task.lineNumber - 1]!)) return;
  if (commands.size === 1) return [...commands][0];
}

function initialPlan(markdown: string, scope: readonly string[]) {
  const parsed = parseTasksMarkdown(markdown);
  const tasks = parsed.tasks.filter(t => !t.parentId);
  const task = initialTask(tasks);
  if (
    parsed.errors.length ||
    !task?.scope ||
    task.scope.length !== scope.length ||
    new Set(scope).size !== scope.length ||
    !scope.every(file => task.scope?.includes(file))
  )
    return;
  const command = scope.includes('package.json')
    ? task.verifyCommand
    : standaloneCommand(markdown, task);
  const tests = nodeTestFiles(command ?? '');
  const test =
    command &&
    command.length <= 512 &&
    tests.length &&
    tests.every(file => scope.includes(file))
      ? command
      : undefined;
  return {task, tasks, test};
}

export function plannedInitialTest(markdown: string, scope: readonly string[]) {
  return initialPlan(markdown, scope)?.test;
}

export function initialVerification(
  markdown: string,
  scope: readonly string[],
  card: string,
  qa: string,
): InitialVerification | undefined {
  const plan = initialPlan(markdown, scope);
  if (!plan || !qa.trim() || !card.trim()) return;
  const {task, tasks, test} = plan;
  if (!scope.includes('package.json')) {
    const cardCommands = testCommands(card);
    if (
      !test ||
      cardCommands.size !== 1 ||
      !cardCommands.has(test) ||
      !testCommands(qa).has(test)
    )
      return;
    return {command: test, http: false};
  }
  const scripts: Record<string, string> = {};
  const downstream = new Set([task.id]);
  for (const row of tasks)
    if (row.deps.some(id => downstream.has(id))) downstream.add(row.id);
  const entries = tasks.flatMap(row =>
    downstream.has(row.id) ? (row.scope ?? []) : [],
  );
  const starts = [...new Set(entries)].filter(
    file =>
      /^[a-zA-Z0-9_][a-zA-Z0-9_/.-]*\.(mjs|cjs|js)$/.test(file) &&
      isSafeRelativeFilePath(file) &&
      (scope.includes(file) || (test && !file.startsWith('tests/'))) &&
      card.includes('`node ' + file + '`'),
  );
  if (
    starts.length === 1 &&
    /(?:\x60(?:scripts\.)?start\x60|\bscripts\.start\b)/.test(card) &&
    !/(?:不加|不定义|不含|无)\s*\x60(?:scripts\.)?start\x60/.test(card)
  )
    scripts.start = 'node ' + starts[0];
  if (test) {
    if (!card.includes(test) || !qa.includes(test)) return;
    scripts.test = test;
    if (/\x60(?:scripts\.)?test:browser\x60/.test(card)) {
      const commands = new Set(
        [...qa.matchAll(/\x60(node --test [^\x60\r\n]+)\x60/g)]
          .map(m => m[1]!)
          .filter(cmd => {
            const files = nodeTestFiles(cmd);
            return (
              files.length === 1 &&
              /(?:^|\/)browser\.test\./.test(files[0]!) &&
              tasks.filter(t => t.scope?.includes(files[0]!)).length === 1
            );
          }),
      );
      if (commands.size !== 1 || commands.has(test)) return;
      scripts['test:browser'] = [...commands][0]!;
    }
    return {scripts, command: test, http: false};
  }
  if (
    task.verifyCommand !== 'npm start' ||
    scripts.start !== 'node server.mjs' ||
    !scope.includes('public/index.html') ||
    !card.includes('PORT=0') ||
    !card.includes('127.0.0.1')
  )
    return;
  const commands = [
    ...new Set([...qa.matchAll(/`(node --test [^`\r\n]+)`/g)].map(m => m[1]!)),
  ];
  for (const command of commands) {
    const files = nodeTestFiles(command);
    if (
      !files.length ||
      !files.every(
        file => tasks.filter(t => t.scope?.includes(file)).length === 1,
      )
    )
      return;
    const browser =
      files.length === 1 && /(?:^|\/)browser\.test\./.test(files[0]!);
    const key = browser ? 'test:browser' : 'test';
    if (scripts[key] || !card.includes('`' + key + '`')) return;
    scripts[key] = command;
  }
  if (
    !scripts.test ||
    (card.includes('`test:browser`') && !scripts['test:browser'])
  )
    return;
  return {scripts, command: loopbackCheck, http: true};
}

export function initialPackageMatches(
  content: string | undefined,
  plan: string | InitialVerification,
) {
  try {
    const manifest = JSON.parse(content ?? '');
    const expected = typeof plan === 'string' ? {test: plan} : plan.scripts;
    if (!expected) return false;
    const scripts = manifest?.scripts;
    return (
      !!scripts &&
      typeof scripts === 'object' &&
      !Array.isArray(scripts) &&
      Object.keys(scripts).length === Object.keys(expected).length &&
      Object.entries(expected).every(
        ([name, value]) =>
          Object.hasOwn(scripts, name) && scripts[name] === value,
      )
    );
  } catch {
    return false;
  }
}
