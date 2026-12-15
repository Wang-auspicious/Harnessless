import {parseTasksMarkdown} from '../orchestration/spec-task-graph.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';

export const loopbackCheck =
  "node -e \"let c=require('node:child_process').spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'0'}}),s='';function end(n){c.kill();process.exit(n)}setTimeout(end,10000,1);c.on('exit',()=>end(1));c.stdout.on('data',b=>{s+=b;let m=s.match(/http:[/][/]127[.]0[.]0[.]1:[0-9]+(?=\\s)/);if(m)fetch(m[0],{redirect:'error'}).then(async r=>end(r.status===200&&(await r.text()).trim()?0:1),()=>end(1))})\"";

export interface InitialVerification {
  scripts: Record<string, string>;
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

export function plannedInitialTest(markdown: string, scope: readonly string[]) {
  const parsed = parseTasksMarkdown(markdown);
  if (parsed.errors.length || !scope.includes('package.json')) return undefined;
  const matches = parsed.tasks.filter(
    task =>
      !task.parentId &&
      !task.deps.length &&
      task.scope?.length === scope.length &&
      scope.every(file => task.scope?.includes(file)),
  );
  if (matches.length !== 1) return undefined;
  const command = matches[0]?.verifyCommand ?? '';
  const tests = nodeTestFiles(command);
  return tests.length && tests.every(file => scope.includes(file))
    ? command
    : undefined;
}

export function initialVerification(
  markdown: string,
  scope: readonly string[],
  card: string,
  qa: string,
): InitialVerification | undefined {
  const parsed = parseTasksMarkdown(markdown);
  const tasks = parsed.tasks.filter(t => !t.parentId);
  const owners = tasks.filter(
    t => !t.deps.length && t.scope?.includes('package.json'),
  );
  const task = owners[0];
  if (
    parsed.errors.length ||
    owners.length !== 1 ||
    !task ||
    task.deps.length ||
    !task.scope ||
    task.scope.length !== scope.length ||
    !scope.every(f => task.scope?.includes(f)) ||
    !qa.trim() ||
    !card.trim()
  )
    return;
  const test = plannedInitialTest(markdown, scope);
  const scripts: Record<string, string> = {};
  const starts = scope.filter(
    file =>
      /^[a-zA-Z0-9_][a-zA-Z0-9_/.-]*\.(mjs|cjs|js)$/.test(file) &&
      isSafeRelativeFilePath(file) &&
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
    const expected: Record<string, string> =
      typeof plan === 'string' ? {test: plan} : plan.scripts;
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
