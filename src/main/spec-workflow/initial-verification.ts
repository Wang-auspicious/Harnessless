import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {
  parseTasksMarkdown,
  plannedTaskSteps,
  type ParsedTaskMdItem,
} from '../orchestration/spec-task-graph.ts';
import {posix} from 'node:path';
import {
  normalizeScopePath,
  pathsOverlap,
} from '../orchestration/task-conflict-detector.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';
import {permittedFrozenPath} from './local-task-files.ts';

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

export function nodeScreenshotPaths(output: string) {
  return [
    ...output.matchAll(
      /(?:截图|screenshot)\s*[:：]\s*([^\r\n；;]+?\.png)(?=[；;\s]|$)/giu,
    ),
  ].map(match => match[1]!);
}

export function pythonTestFile(step: string) {
  const match =
    /^(?:python3?(?: -m (?:pytest|unittest))?|pytest) (tests?\/(?:(?:test|check)_[\w-]+|[\w-]+_test)\.py)$/.exec(
      step,
    ) ??
    /^python3? (tests\/run_acceptance\.py)(?: --(?:candidate|registry|select|background)(?: [\w./,-]+)?)*$/.exec(
      step,
    );
  const file = match?.[1];
  return file && isSafeRelativeFilePath(file) ? file : undefined;
}

export function pythonBuildScript(step: string) {
  const file = /^python3? (scripts\/[\w-]+\.py)$/.exec(step)?.[1];
  return file && isSafeRelativeFilePath(file) ? file : undefined;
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
      if (spec && isSafeRelativeFilePath(spec)) {
        files.push(spec);
        continue;
      }
      const pyTest = pythonTestFile(step);
      if (pyTest) {
        files.push(pyTest);
        continue;
      }
      if (pythonBuildScript(step)) continue;
      return [];
    }
  }
  return files.length && new Set(files).size === files.length ? files : [];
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

function testCommands(text: string, includeBrowser = false) {
  const commands = new Set<string>();
  const addIfTest = (candidate: string) => {
    const trimmed = candidate.trim();
    if (
      trimmed.startsWith('node --test ') ||
      pythonTestFile(trimmed) ||
      (includeBrowser && trimmed.startsWith('npx playwright test '))
    )
      commands.add(trimmed);
  };
  for (const line of text.split(/\r?\n/)) {
    addIfTest(line);
    for (const match of line.matchAll(/`([^`\r\n]+)`/g)) addIfTest(match[1]!);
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
  const tests = scope.includes('package.json')
    ? nodeTestFiles(command ?? '')
    : frozenTestFiles(command ?? '');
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

export function formalBootstrap(w?: RequirementSpecWorkflow) {
  const probes = w?.grounding?.probes;
  return !!(
    w?.userInput &&
    w.triage?.requiresHumanSignOff &&
    !w.freezeManifest &&
    !w.reviewRounds.some(
      r => r.reviewStage === 'tasks_and_test' && r.outcome === 'approved',
    ) &&
    probes?.testsAndVcs.isGitRepo &&
    probes.testsAndVcs.otherFileCount === 0 &&
    !probes.structure.sourceRoots.length &&
    !probes.structure.configFiles.includes('package.json')
  );
}

export const nodeBootstrapContract =
  'For browser apps, assign one task to load all feature modules from the real page. Prefer integrating after module delivery. If the entry comes first, define downstream paths, a startup event contract and an integration check on the assembled page. ' +
  'For a new Node project declare package.json and its scripts only on the initial module if needed. Keep one manifest throughout. Never schedule a later script rewrite. Verify only the first module initially, including required assets. Use the first verify command as scripts.test unless an aggregate script is required. No wildcards or arbitrary aliases. For an explicitly required full Node and Playwright test script, list `test` = `npm run test:unit && npm run test:e2e`, `test:unit` = one quoted node --test command with every Node test path in task order and `test:e2e` = the quoted Playwright commands joined by && in task order. Use backticks. Keep first verify module-only. Optional `dev` repeats start and `build` requires a quoted node command for one owned build module. For a start script the initial task must quote the exact Node entry command between backticks: `scripts.start` = `node relative/entry.mjs` with the actual entry in scope here or in a dependent task. Each coding task owns a real deliverable and its scoped, assertion-bearing check. Use node --test tests/<name>.test.mjs or npx playwright test tests/<name>.spec.mjs with @playwright/test. Use flat tests/ paths or the approved test/ directory for Node checks, distinct suites and exact commands in the QA narrative. A Playwright suite cannot run as node --test. A local-only builder + check pair is not a frozen test. Plan the source files, omit generated metadata, and exercise any build inside the test. Never assign a test-only coding task. The builder implements the tests, independent QA executes and signs.';

export const codingScopeConflict =
  'Coding tasks require a production file scope outside independent tests and their configuration.';

export function inTestDirectory(file: string) {
  return /^tests?\//.test(file);
}

export function bootstrapTestFile(file: string) {
  return (
    /^(?:tests?\/[\w-]+\.test|tests\/[\w-]+\.spec)\.[cm]?js$/.test(file) ||
    /^tests?\/(?:(?:test|check)_[\w-]+|[\w-]+_test|run_acceptance)\.py$/.test(
      file,
    )
  );
}

export function protectedTestPath(path: string) {
  return /(?:^|\/)(?:tests?|__tests__|e2e|(?:vitest|vite|jest|playwright)\.config\.[^/]+|pytest\.ini|conftest\.py|setup\.cfg|\.coveragerc)(?:\/|$)/i.test(
    path,
  );
}

export function taskDependencies(
  task: {readonly deps?: readonly string[]},
  rows: readonly {readonly id: string; readonly deps?: readonly string[]}[],
) {
  const dependencies = new Set(task.deps);
  for (const id of dependencies) {
    for (const dep of rows.find(t => t.id === id)?.deps ?? [])
      dependencies.add(dep);
  }
  return dependencies;
}

export function inheritedTests(
  command: string,
  scope: readonly string[],
  rows: readonly ParsedTaskMdItem[],
  dependencies: ReadonlySet<string>,
) {
  const tests = frozenTestFiles(command);
  return (
    tests.length > 0 &&
    scope.length > 0 &&
    scope.every(file => file.endsWith('.md')) &&
    tests.every(file => {
      const owners = rows.filter(t => t.scope?.includes(file));
      return (
        owners.length > 0 &&
        owners.every(
          owner =>
            dependencies.has(owner.id) &&
            frozenTestFiles(owner.verifyCommand ?? '').includes(file),
        )
      );
    })
  );
}

export function regressionMigration(
  task: ParsedTaskMdItem,
  rows: readonly ParsedTaskMdItem[],
  dependencies: ReadonlySet<string>,
) {
  const target = task.scope?.[0];
  if (
    task.scope?.length !== 1 ||
    !target ||
    !/^tests\/[\w-]+\.test\.c?js$/.test(target) ||
    !task.inputs?.includes(target.slice(6)) ||
    rows.some(row => row !== task && row.scope?.includes(target))
  )
    return;
  const steps = task.verifyCommand?.split(' && ') ?? [];
  if (
    steps.length < 2 ||
    new Set(steps).size !== steps.length ||
    steps.pop() !== 'node --test ' + target
  )
    return;
  for (const cmd of steps) {
    const files = nodeTestFiles(cmd);
    if (files.length !== 1 || !task.inputs.includes(files[0]!)) return;
    const owners = rows.filter(row => row.scope?.includes(files[0]!));
    if (
      owners.length !== 1 ||
      !dependencies.has(owners[0]!.id) ||
      owners[0]!.verifyCommand !== cmd
    )
      return;
  }
  return target;
}

export function usesNodeBootstrap(rows: readonly ParsedTaskMdItem[]) {
  return (
    rows.some(t => !t.parentId && t.scope?.includes('package.json')) ||
    !!rows.find(t => !t.parentId)?.verifyCommand?.startsWith('node --test ')
  );
}

export function frozenPathIssues(task: ParsedTaskMdItem) {
  const blocked = task.scope?.filter(file => !permittedFrozenPath(file));
  if (!blocked?.length) return [];
  const suite = frozenTestFiles(task.verifyCommand ?? '').find(
    file => file.includes('.spec.') && task.scope?.includes(file),
  );
  const alternative =
    suite && blocked.some(file => /(?:^|\/)playwright\.config\./i.test(file))
      ? ' Configure the isolated browser and local service in the existing suite ' +
        suite +
        '. The runner config is protected. If a new config file was specified, reconcile the upstream contract before review.'
      : '';
  return [
    task.id +
      ' cannot publish these paths: ' +
      blocked.join(', ') +
      '.' +
      alternative +
      ' Remove protected outputs from the task scope. Keep existing read-only dependencies as inputs and preserve the executable verification command.',
  ];
}

function plannedReferences(lines: string[], task: ParsedTaskMdItem) {
  const files = (task.scope ?? []).map(normalizeScopePath);
  const pages = files.filter(p => /\.html$/i.test(p));
  const modules = files.filter(
    p => /\.[cm]?js$/i.test(p) && !protectedTestPath(p),
  );
  const paths = new Set<string>();
  const add = (file: string, url: string) =>
    paths.add(
      url.startsWith('/') ? url.slice(1) : posix.join(posix.dirname(file), url),
    );
  for (const step of plannedTaskSteps(lines, task)) {
    if (pages.length === 1)
      for (const [, url] of step.matchAll(
        /<(?:link|script)\b[^>]*?\s(?:href|src)\s*=\s*["']((?!\/\/)[\w./-]+\.(?:css|[cm]?js))(?:[?#][^"'<>]*)?["']/gi,
      ))
        add(pages[0]!, url!);
    if (modules.length === 1) {
      const url =
        /^`?(?:import\s+|(?:import|export)\s+[^"'`]+?\s+from\s+)["'](\.{1,2}\/[\w./-]+\.[cm]?js)["'];?`?\s*$/.exec(
          step,
        )?.[1];
      if (url) add(modules[0]!, url);
    }
  }
  return paths;
}

function initialTaskBody(markdown: string, rows: readonly ParsedTaskMdItem[]) {
  return markdown
    .split(/\r?\n/)
    .slice(rows[0]!.lineNumber, rows[1] ? rows[1].lineNumber - 1 : undefined)
    .join('\n');
}

function* planSections(content: string) {
  const lines = content.split(/\r?\n/);
  const fence = /^\s*(\x60{3,}|~{3,})(.*)$/;
  let lead = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const opening = fence.exec(line);
    if (!opening) {
      if (line.trim()) lead = line;
      yield line;
      continue;
    }
    const start = i;
    while (++i < lines.length) {
      const closing = fence.exec(lines[i]!);
      if (closing?.[1]?.startsWith(opening[1]!) && !closing[2]?.trim()) break;
    }
    if (opening[2]?.trim().toLowerCase() === 'json')
      yield {
        lead,
        line: start + 1,
        closed: i < lines.length,
        body: lines.slice(start + 1, i).join('\n'),
      };
    else yield null;
    lead = '';
  }
}

function* proseLines(content: string) {
  for (const section of planSections(content))
    if (typeof section === 'string') yield section;
}

export function plannedSources(content: string) {
  let plan: string[] | undefined;
  for (const line of proseLines(content)) {
    const list =
      /^\s*(?:[-*]\s+)?(?:源(?:码|文件)(?:计划|清单)|(?:planned|required) source files)\s*[:：]\s*([^。；;]+)/i.exec(
        line,
      )?.[1];
    if (!list) continue;
    if (
      plan ||
      /可选|示例|例如|部分|不含|移除|删除|旧版|等(?:等)?\s*$|\b(?:examples?|optional|exclude|partial|etc)\b/i.test(
        list,
      )
    )
      return;
    const files = [];
    for (const item of list.split(/[、，,]/)) {
      const path =
        /^\s*(\x60?)([\w./-]+\.(?:[cm]?[jt]sx?|html|css))\1\s*(?:（[^（）]*）|\([^()]*\))?\s*$/i.exec(
          item,
        )?.[2];
      if (
        !path ||
        !isSafeRelativeFilePath(path) ||
        !permittedFrozenPath(path) ||
        protectedTestPath(path)
      )
        return;
      files.push(path);
    }
    if (new Set(files).size !== files.length) return;
    plan = files.sort();
  }
  return plan;
}

export function bootstrapRequirements(specifications: Specification = []) {
  const design = new Set<string>();
  const specs = new Set<string>();
  const manifests: {file: string; aggregate: boolean}[] = [];
  const steps = new Set<string>();
  for (const {file, content} of specifications) {
    if (!/\/(?:design|spec)\.md$/.test(file)) continue;
    const files = file.endsWith('/design.md') ? design : specs;
    for (const path of plannedSources(content) ?? []) files.add(path);
    const required = declaredScripts(file, content);
    const aggregate = !!required.get('test')?.has(aggregateTest);
    if (
      !aggregate &&
      ![...(required.get('test:e2e') ?? [])].some(playwrightSuite)
    )
      continue;
    manifests.push({file, aggregate});
    for (const [name, commands] of required) {
      if (commands.size !== 1) continue;
      const command = [...commands][0]!;
      const nodeEntry = /^node ([\w./-]+\.[cm]?js)$/.exec(command)?.[1];
      if (
        (name === 'test' && command === aggregateTest) ||
        (name === 'test:unit' && nodeTestFiles(command).length) ||
        (name === 'test:e2e' && playwrightSuite(command)) ||
        (['start', 'dev', 'build'].includes(name) &&
          nodeEntry &&
          isSafeRelativeFilePath(nodeEntry))
      )
        steps.add('\x60' + name + '\x60 = \x60' + command + '\x60');
    }
  }
  return {
    sources: [...design].filter(path => specs.has(path)),
    manifests,
    scriptSteps: [...steps],
  };
}

export function bootstrapTaskIssues(
  markdown: string,
  items: readonly ParsedTaskMdItem[],
  formal: boolean,
  specifications: Specification = [],
) {
  const rows = items.filter(row => !row.parentId);
  const first = rows[0];
  const errors: string[] = [];
  if (!first) return errors;
  const required = formal ? bootstrapRequirements(specifications) : undefined;
  if (required && !first.scope?.includes('package.json'))
    for (const {file, aggregate} of required.manifests)
      errors.push(
        'STALE_CONTRACT ' +
          file +
          ' requires ' +
          (aggregate ? 'the full test script' : 'test:e2e') +
          '. Include package.json in the initial task scope and declare the approved scripts there. Keep the first check module-only.',
      );
  if (!usesNodeBootstrap(rows)) return errors;
  if (required?.sources.length) {
    const owned = new Set(
      rows.flatMap(row => (row.scope ?? []).map(normalizeScopePath)),
    );
    const missing = required.sources.filter(
      path => !owned.has(normalizeScopePath(path)),
    );
    if (missing.length)
      errors.push(
        'UNASSIGNED_SOURCE The approved design and specification both list ' +
          missing.join(', ') +
          '. Assign each file and its verification to a responsible task. If the file plan is no longer feasible, revise both upstream documents and obtain independent review before replanning.',
      );
  }
  if (rows.slice(1).some(t => t.scope?.includes('package.json')))
    errors.push(
      'Declare all scripts in the initial package.json task, including start if needed. Later tasks cannot replace verification scripts. Use explicit test file commands.',
    );
  if (rows.slice(1).some(t => !t.deps.length))
    errors.push(
      'Every later task must depend directly or transitively on the initial Node task.',
    );
  if (
    first.deps.length ||
    !first.scope ||
    !plannedInitialTest(markdown, first.scope)
  )
    errors.push(
      'First Node task must have no deps and include the actual test file. Set verify to node --test <scoped-file>.test.js (.mjs and .cjs also supported). Declare package.json here if needed. Use the scoped command directly. Declare the final aggregate once if required.',
    );
  if (!formal) return errors;
  if (first.scope?.includes('package.json') && first.verifyCommand) {
    const body = initialTaskBody(markdown, rows);
    errors.push(
      ...initialScriptIssues(
        markdown,
        first.scope,
        body,
        first.verifyCommand,
        specifications,
      ),
    );
  }
  const lines = markdown.split(/\r?\n/);
  const dependencies = new Map(rows.map(t => [t, taskDependencies(t, rows)]));
  for (const t of rows) {
    const scope = t.scope ?? [];
    const upstream = dependencies.get(t)!;
    for (const path of plannedReferences(lines, t)) {
      const owners = rows.filter(r =>
        r.scope?.some(file => normalizeScopePath(file) === path),
      );
      if (
        !isSafeRelativeFilePath(path) ||
        (!owners.length && !t.inputs?.includes(path))
      ) {
        errors.push(
          t.id +
            ' references ' +
            path +
            ' without a planned owner or declared input. Check the relative path and assign its integration test.',
        );
        continue;
      }
      for (const owner of owners) {
        if (
          owner === t ||
          upstream.has(owner.id) ||
          dependencies.get(owner)!.has(t.id)
        )
          continue;
        const integrated = rows.some(r => {
          const deps = dependencies.get(r)!;
          return (
            deps.has(t.id) &&
            deps.has(owner.id) &&
            r.scope?.some(f => !protectedTestPath(f) && !f.endsWith('.md'))
          );
        });
        if (!integrated)
          errors.push(
            t.id +
              ' references ' +
              path +
              ' from unordered task ' +
              owner.id +
              '. Order these tasks or assign a downstream integration check depending on both.',
          );
      }
    }
    errors.push(...frozenPathIssues(t));
    if (upstream.has(t.id))
      errors.push(
        t.id + ' dependency cycle. Order producers before consumers.',
      );
    for (const dep of t.deps)
      if (!rows.some(row => row.id === dep))
        errors.push(t.id + ' unknown dependency ' + dep);
    for (const other of rows) {
      if (other === t || upstream.has(other.id)) continue;
      const ownedByOther = (file: string) =>
        other.scope?.some(path => pathsOverlap(file, path));
      const shared = scope.filter(ownedByOther);
      if (
        shared.length &&
        !dependencies.get(other)!.has(t.id) &&
        other.lineNumber < t.lineNumber
      )
        errors.push(
          t.id +
            ' and ' +
            other.id +
            ' have unordered writes to ' +
            shared.join(', ') +
            '. Assign one owner or order the writers with deps.',
        );
      const reads = t.inputs?.filter(ownedByOther);
      if (reads?.length && !dependencies.get(other)!.has(t.id))
        errors.push(
          t.id +
            ' reads ' +
            reads.join(', ') +
            ' written by ' +
            other.id +
            '. Declare ordering or separate the inputs.',
        );
    }
    const files = frozenTestFiles(t.verifyCommand ?? '');
    const documentation = inheritedTests(
      t.verifyCommand ?? '',
      scope,
      rows,
      upstream,
    );
    const unmatched = scope.filter(
      file =>
        permittedFrozenPath(file) &&
        protectedTestPath(file) &&
        !files.includes(file),
    );
    const examples = unmatched
      .filter(bootstrapTestFile)
      .map(
        file =>
          (file.includes('.spec.') ? 'npx playwright test ' : 'node --test ') +
          file,
      );
    if (unmatched.length)
      errors.push(
        t.id +
          ' cannot modify independent checks outside its exact verify command: ' +
          unmatched.join(', ') +
          (examples.length
            ? '. Compatible direct test command for these files: ' +
              examples.join(' && ') +
              '. Exercise setup from inside the test.'
            : ''),
      );
    if (t.generated?.length)
      errors.push(
        t.id +
          ' declares generated outputs for local execution. Remove generated metadata and output directories. Exercise the build inside the declared test and assert the expected behavior.',
      );
    if (
      !files.length ||
      files.some(
        f => !bootstrapTestFile(f) || (!documentation && !scope.includes(f)),
      )
    )
      errors.push(
        t.id +
          ' needs a frozen test command matching its scoped files. Received ' +
          t.verifyCommand +
          '. Use node --test with a flat .test.js, .test.mjs or .test.cjs file in test/ or tests/, or npx playwright test tests/<name>.spec.mjs. No npm script alias, shell, builder or script prefix. Include the actual test file in scope.',
      );
    if (!scope.some(p => !protectedTestPath(p)))
      errors.push(
        t.id +
          ' has no product deliverable outside independent tests. Group its test with the implementation it verifies.',
      );
  }
  if (errors.length) errors.push(nodeBootstrapContract);
  return errors;
}

const aggregateTest = 'npm run test:unit && npm run test:e2e';

type Specification = readonly {file: string; content: string}[];
function scriptOwnerConflict(
  text: string,
  declared?: ReadonlyMap<string, Set<string>>,
) {
  if (!text.includes(aggregateTest)) return;
  if (declared?.get('test')?.has(aggregateTest)) {
    for (const name of [
      'test',
      'test:unit',
      'test:e2e',
      'start',
      'dev',
      'build',
    ]) {
      const values = declared.get(name);
      if (!values || values.size < 2) continue;
      const moduleCheck =
        name === 'test' &&
        [...values].find(value => nodeTestFiles(value).length);
      return (
        'SCRIPT_OWNER_CONFLICT Multiple required values for scripts.' +
        name +
        '. ' +
        (moduleCheck
          ? 'Run ' + moduleCheck + ' directly for the module. '
          : '') +
        'Declare one stable manifest in the first task, preserving every test and its owner. Keep the aggregate test command for the integrated project.'
      );
    }
    const unit = [...(declared.get('test:unit') ?? [])][0];
    if (unit) {
      const planned = new Set(nodeTestFiles(unit));
      const omitted = new Set<string>();
      for (const line of proseLines(text)) {
        if (/示例|例如|可选|旧版|example|optional|deprecated/i.test(line))
          continue;
        for (const [, command] of line.matchAll(
          /(?:首次验证|首项|首卡|初始(?:模块|任务)|first (?:task|module|check))\s*(?:(?:只|仅)?(?:直接)?(?:运行|执行)|(?:only )?runs?)\s*\x60(node --test [^\x60]+)\x60/gi,
        )) {
          for (const path of nodeTestFiles(command!))
            if (bootstrapTestFile(path) && !planned.has(path))
              omitted.add(path);
        }
      }
      if (omitted.size)
        return (
          'SCRIPT_OWNER_CONFLICT scripts.test:unit omits the initial module check: ' +
          [...omitted].join(', ') +
          '. Include every owned check in task order. Still run the initial check directly before integration.'
        );
    }
    const aliases = [...declared].filter(
      ([name]) =>
        /^test:[\w:-]+$/.test(name) &&
        name !== 'test:unit' &&
        name !== 'test:e2e',
    );
    if (aliases.length) {
      const details = aliases.map(([name, values]) => {
        const [cmd] = values;
        return values.size === 1 &&
          cmd &&
          (nodeTestFiles(cmd).length || playwrightSuite(cmd))
          ? name + ' (use ' + cmd + ' directly)'
          : name;
      });
      return (
        'SCRIPT_OWNER_CONFLICT Unsupported test aliases: ' +
        details.join(', ') +
        '. Remove the alias declarations and replace each caller with the direct scoped test command in the design and specification. Keep the aggregate unit and browser checks, file owners and assertions.'
      );
    }
  }
  const conflict = text
    .split(/[。；;\n]/)
    .some(
      line =>
        !/(?:不得|不可|禁止|不再|不允许|无需|不需|不修改|不应|不更新|示例|例如|do not|must not|never|without|example)/i.test(
          line,
        ) &&
        (/(?:集成(?:后|完成后|任务)|交付时|(?:after|during) integration|integration task).{0,40}(?:(?:更新|修改|改写|重写|补齐|(?:update|change|rewrite)s?)\s*[\x60"']?(?:package\.json|scripts?\.test)\b|(?:package\.json|scripts?\.test)[\x60"']?\s*(?:更新|修改|改写|重写|补齐))/i.test(
          line,
        ) ||
          /(?:初始|最初|initial(?:ly)?).{0,32}\bscripts\.test\b[\x60"']?\s*(?:必须为|必须设为|设为|=|must (?:be|equal))\s*(?:首个|第一|[\x60"']?node --test |the first)/i.test(
            line,
          )),
    );
  if (conflict)
    return 'SCRIPT_OWNER_CONFLICT Only the initial task owns package.json. Declare all final scripts there once. Run the initial module test directly before downstream files exist. Run the full suite after integration. Keep every test.';
}
function playwrightSuite(command: string) {
  return (
    frozenTestFiles(command).length > 0 &&
    command.split(' && ').every(cmd => cmd.startsWith('npx playwright test '))
  );
}

function assignScript(
  commands: Map<string, Set<string>>,
  name: string,
  command: string,
) {
  const values = commands.get(name) ?? new Set<string>();
  values.add(command);
  commands.set(name, values);
}

export function declaredScripts(file: string, content: string) {
  return scriptContract(file, content).commands;
}

export function scriptContract(file: string, content: string) {
  const commands = scriptAssignments(content, true);
  if (/\/(?:spec|design)\.md$/.test(file)) {
    const directChecks = new Set<string>();
    for (const section of planSections(content)) {
      if (!section) continue;
      if (typeof section === 'string') {
        const config =
          /(?:必须|须|应当)\s*(?:创建|新增|新建|写入)\s*[\x60"“]?(playwright\.config\.[cm]?[jt]s)\b|\b(?:must|shall)\s+(?:create|add|write)\s+[\x60"']?(playwright\.config\.[cm]?[jt]s)\b/i.exec(
            section,
          );
        if (
          config &&
          !/示例|例如|可选|旧版|不必|无需|无须|不须|不得|禁止|example|optional|deprecated|not required/i.test(
            section,
          )
        )
          return {
            commands,
            issue:
              'SCRIPT_OWNER_CONFLICT ' +
              file +
              ' requires a new protected runner file ' +
              (config[1] ?? config[2]) +
              '. Keep the browser checks and local service setup in the assigned Playwright suite. If a separate file is an explicit requirement, resolve the scope conflict before proceeding.',
          };
        continue;
      }
      const {lead, body, closed, line} = section;
      if (
        !/(?:精确|准确|固定)\s*(?:manifest\s*)?脚本(?:值)?(?:如下|为)|\bexact\s+scripts?\b|(?:scripts?\b|脚本).*(?:必须|精确|固定|一次性(?:定义|声明)|\b(?:must|shall|exact(?:ly)?)\b)|唯一\s*[\x60"“]?(?:manifest|package\.json).*(?:全部脚本|声明完整脚本|后续任务不得(?:重写|修改|改写)脚本)|package\.json.*(?:首模块|首卡|初始任务).*不得(?:重写|修改|改写).*(?:manifest|脚本)/i.test(
          lead,
        ) ||
        /示例|例如|可选|不必|无需|禁止|旧版|example|optional|deprecated|must not/i.test(
          lead,
        )
      )
        continue;
      const invalid = () => {
        return {
          commands: new Map<string, Set<string>>(),
          issue:
            'SCRIPT_OWNER_CONFLICT Invalid required JSON script declaration at ' +
            file +
            ':' +
            line +
            '. Supply one complete fenced JSON object. Move prose and any nested opening fence outside the object. Preserve all required checks.',
        };
      };
      if (!closed) return invalid();
      try {
        const parsed = JSON.parse(body);
        const scripts = parsed?.scripts ?? parsed;
        if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts))
          return invalid();
        // Normalize only quoted path tokens for comparison, never for execution.
        const unit =
          typeof scripts?.['test:unit'] === 'string'
            ? scripts['test:unit'].replace(/ "([\w/.-]+)"(?= |$)/g, ' $1')
            : undefined;
        const e2e = scripts?.['test:e2e'];
        // Compare the literal contract even when the second step names the runner directly.
        const inlineBrowser =
          typeof e2e === 'string' &&
          scripts.test === 'npm run test:unit && ' + e2e &&
          playwrightSuite(e2e);
        if (scripts.test !== aggregateTest && !inlineBrowser) {
          if (
            typeof scripts.test === 'string' &&
            nodeTestFiles(scripts.test).length
          )
            directChecks.add(scripts.test);
          continue;
        }
        const missing = [
          ...(unit && nodeTestFiles(unit).length ? [] : ['test:unit']),
          ...(typeof e2e === 'string' && playwrightSuite(e2e)
            ? []
            : ['test:e2e']),
        ];
        if (missing.length)
          return {
            commands: new Map<string, Set<string>>(),
            issue:
              'SCRIPT_OWNER_CONFLICT ' +
              file +
              ':' +
              line +
              ' needs exact commands for ' +
              missing.join(', ') +
              '. The aggregate test requires explicit Node and Playwright files in task order.',
          };
        for (const name of Object.keys(scripts)) {
          if (!/^(?:start|dev|build|test(?::[\w:-]+)?)$/.test(name)) continue;
          if (typeof scripts[name] !== 'string') continue;
          assignScript(
            commands,
            name,
            name === 'test:unit' ? unit! : scripts[name],
          );
        }
      } catch {
        return invalid();
      }
    }
    if (commands.get('test')?.has(aggregateTest))
      for (const check of directChecks) assignScript(commands, 'test', check);
  }
  return {commands, issue: scriptOwnerConflict(content, commands)};
}

function scriptAssignments(text: string, upstream = false) {
  const commands = new Map<string, Set<string>>();
  let requiredList = false;
  for (const line of planSections(text)) {
    if (typeof line !== 'string') {
      requiredList = false;
      continue;
    }
    if (!line.trim()) continue;
    const listed =
      requiredList &&
      /^\s*(?:[-+*]|\d+[.)])\s+(?:\x60(?:scripts\.)?[\w:-]+\x60|"[\w:-]+"|scripts\.[\w:-]+)\s*[:：=为]/.test(
        line,
      );
    if (upstream && !listed) {
      requiredList =
        /(?:唯一|固定|精确|必须|一次性声明)\s*脚本(?:清单|契约|命令|值)?|唯一\s*\x60?package\.json\x60?.*(?:命令如下|脚本如下)|\b(?:required|mandatory|exact) (?:package\.json )?scripts\b/i.test(
          line,
        ) &&
        !/示例|例如|可选|旧版|禁止|无需|不必|example|optional|deprecated|do not|not required/i.test(
          line,
        );
    }
    if (
      (upstream &&
        !listed &&
        (!/package\.json|manifest|脚本|scripts?\b/i.test(line) ||
          !/唯一|保持|必须|固定|精确|一次性声明|\b(?:must|shall|exact|only|required)\b/i.test(
            line,
          ))) ||
      (upstream &&
        /示例|例如|可选|不必|无需|禁止|旧版|example|optional|deprecated|must not|do not/i.test(
          line,
        ))
    )
      continue;
    for (const match of line.matchAll(
      /(?:\x60(?:scripts\.)?([\w:-]+)\x60|"([\w:-]+)"|\bscripts\.([\w:-]+)\b)\s*(?:[:：=]|为)\s*(?:\x60([^\x60\r\n]*)\x60|"([^"\r\n]*)")/g,
    )) {
      const name = match[1] ?? match[2] ?? match[3]!;
      assignScript(commands, name, match[4] ?? match[5]!);
    }
  }
  return commands;
}

function browserScriptAssignments(text: string) {
  return scriptAssignments(text).get('test:e2e') ?? new Set<string>();
}

function startCommand(
  plan: NonNullable<ReturnType<typeof initialPlan>>,
  scope: readonly string[],
  card: string,
) {
  const {task, tasks, test} = plan;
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
      (scope.includes(file) || (test && !inTestDirectory(file))) &&
      !(
        card.includes(aggregateTest) &&
        card.includes('\x60build\x60') &&
        /(?:^|\/)build\.[cm]?js$/.test(file)
      ) &&
      card.includes('\x60node ' + file + '\x60'),
  );
  if (
    starts.length === 1 &&
    /(?:\x60(?:scripts\.)?start\x60|\bscripts\.start\b)/.test(card) &&
    !/(?:不加|不定义|不含|无)\s*\x60(?:scripts\.)?start\x60/.test(card)
  )
    return 'node ' + starts[0];
}

function testWriters(file: string, tasks: readonly ParsedTaskMdItem[]) {
  return tasks.filter(task =>
    task.scope?.some(path => pathsOverlap(file, path)),
  );
}

export function orderedNodeTestOwners(
  file: string,
  tasks: readonly ParsedTaskMdItem[],
) {
  if (!bootstrapTestFile(file) || !nodeTestFiles('node --test ' + file).length)
    return;
  const owners = testWriters(file, tasks);
  if (owners.length < 2) return;
  for (const [index, task] of owners.entries()) {
    const deps = taskDependencies(task, tasks);
    if (
      task.owner !== 'core-builder' ||
      !task.scope?.includes(file) ||
      task.verifyCommand !== 'node --test ' + file ||
      !task.scope?.some(
        f =>
          !protectedTestPath(f) && !f.endsWith('.md') && f !== 'package.json',
      ) ||
      deps.has(task.id) ||
      (index > 0 && !deps.has(owners[index - 1]!.id))
    )
      return;
  }
  return owners;
}

function suiteCommands(tasks: readonly ParsedTaskMdItem[], issues?: string[]) {
  const unit = new Set<string>();
  const browser = new Set<string>();
  for (const row of tasks) {
    for (const cmd of (row.verifyCommand ?? '').split(' && ')) {
      const files = frozenTestFiles(cmd);
      if (!files.length) return;
      for (const file of files) {
        const owners = testWriters(file, tasks);
        if (
          (owners.length !== 1 || !owners[0]?.scope?.includes(file)) &&
          !orderedNodeTestOwners(file, tasks)
        ) {
          issues?.push(
            'TEST_OWNERSHIP ' +
              file +
              ' has ' +
              (owners.length
                ? 'conflicting writers ' + owners.map(t => t.id).join(', ')
                : 'no writer') +
              '. Assign one owner with its exact verification command.' +
              (owners.length > 1 && nodeTestFiles(cmd).length
                ? ' For an append-only Node suite, order the core-builder tasks by dependency, each with a product file and the same direct single-file command. Keep earlier assertions.'
                : ''),
          );
          return;
        }
        if (cmd.startsWith('node --test ')) unit.add(file);
        else if (cmd.startsWith('npx playwright test ')) browser.add(cmd);
        else return;
      }
    }
  }
  const unitCommand = 'node --test ' + [...unit].join(' ');
  const e2eCommand = [...browser].join(' && ');
  if (unit.size && browser.size) return {unitCommand, e2eCommand};
}

function deliveryScripts(
  card: string,
  tasks: readonly ParsedTaskMdItem[],
  start?: string,
) {
  if (!start || !card.includes('\x60' + aggregateTest + '\x60')) return;
  const commands = suiteCommands(tasks);
  if (!commands) return;
  const {unitCommand, e2eCommand} = commands;
  const quoted = (s: string) => card.includes('\x60' + s + '\x60');
  if (
    ![unitCommand, e2eCommand].every(quoted) ||
    !['test:unit', 'test:e2e', 'test'].every(
      name => quoted(name) || quoted('scripts.' + name),
    )
  )
    return;
  const result: Record<string, string> = {
    start,
    test: aggregateTest,
    'test:unit': unitCommand,
    'test:e2e': e2eCommand,
  };
  if (quoted('dev') || quoted('scripts.dev')) result.dev = start;
  if (quoted('build') || quoted('scripts.build')) {
    const builds = tasks
      .flatMap(t => t.scope ?? [])
      .filter(
        file =>
          /^(?:[\w-]+\/)*build\.[cm]?js$/.test(file) &&
          isSafeRelativeFilePath(file) &&
          !inTestDirectory(file) &&
          quoted('node ' + file),
      );
    if (builds.length !== 1) return;
    result.build = 'node ' + builds[0];
  }
  for (const [name, values] of scriptAssignments(card)) {
    if (
      Object.hasOwn(result, name) &&
      (values.size !== 1 || !values.has(result[name]!))
    )
      return;
  }
  return result;
}

export function initialScriptIssues(
  markdown: string,
  scope: readonly string[],
  body: string,
  command: string,
  specifications: Specification = [],
) {
  const issues: string[] = [];
  const scripts = [...body.matchAll(/\bscripts\.([\w-]+(?::[\w-]+)?)/g)].map(
    m => m[1]!,
  );
  const plan = initialPlan(markdown, scope);
  const start = plan && startCommand(plan, scope, body);
  const conflict = scriptOwnerConflict(body);
  if (conflict) issues.push(conflict);
  const aggregate = body.includes(aggregateTest);
  const direct = browserScriptAssignments(body);
  const checks = issues.length;
  const suites =
    plan &&
    suiteCommands(plan.tasks, aggregate || direct.size ? issues : undefined);
  const ownershipFailed = issues.length > checks;
  const delivery =
    aggregate && plan ? deliveryScripts(body, plan.tasks, start) : undefined;
  if (
    !ownershipFailed &&
    direct.size &&
    (!suites || direct.size !== 1 || !direct.has(suites.e2eCommand))
  )
    issues.push(
      'Bind test:e2e to the exact owned Playwright suite commands in task order. ' +
        (suites?.e2eCommand ?? 'Check browser file ownership.'),
    );
  for (const {file, content} of specifications) {
    if (!/\/(?:design|spec)\.md$/.test(file)) continue;
    const {commands: expected, issue} = scriptContract(file, content);
    if (expected.get('test')?.has(aggregateTest)) {
      if (issue && !issues.includes(issue)) issues.push(issue);
      if (!aggregate)
        issues.push(
          'STALE_CONTRACT ' +
            file +
            ' requires the full test script. Assign it to the initial manifest. Keep the first module check separate.',
        );
      if (suites) {
        for (const [name, actual] of [
          ['start', start],
          ['dev', delivery?.dev],
          ['build', delivery?.build],
          ['test', aggregateTest],
          ['test:unit', suites.unitCommand],
          ['test:e2e', suites.e2eCommand],
        ] as const)
          for (const required of expected.get(name) ?? []) {
            if (required !== actual)
              issues.push(
                'STALE_CONTRACT ' +
                  file +
                  ' requires ' +
                  name +
                  ' = ' +
                  required +
                  '. Current tasks require ' +
                  (actual ?? 'one exact ' + name + ' command') +
                  '. Reconcile the file ownership and commands in one revision. Preserve every assertion. Check that each module can run before later tasks exist.',
              );
          }
      }
      continue;
    }
    for (const required of expected.get('test:e2e') ?? []) {
      if (
        !playwrightSuite(required) ||
        direct.has(required) ||
        delivery?.['test:e2e'] === required
      )
        continue;
      issues.push(
        'STALE_CONTRACT ' +
          file +
          ' requires `test:e2e`=`' +
          required +
          '`. Declare it in the initial package.json task. Run the browser suite after integration only.',
      );
    }
  }
  if (aggregate && !delivery && !ownershipFailed) {
    issues.push(
      'Aggregate npm test requires a unique start entry, test, test:unit and test:e2e names in backticks (optional scripts. prefix), and exact commands covering every owned Node and Playwright file in task order. Keep one assignment per name. Declare build only with a uniquely owned build module.' +
        (suites
          ? ' Current task ownership requires test:unit = ' +
            suites.unitCommand +
            ' and test:e2e = ' +
            suites.e2eCommand +
            '.'
          : ''),
    );
  }
  const other = scripts.filter(
    name =>
      !['start', 'test', 'test:browser'].includes(name) &&
      !(aggregate && (name === 'test:unit' || name === 'test:e2e')) &&
      !((name === 'dev' || name === 'build') && delivery?.[name]) &&
      !(name === 'test:e2e' && direct.size),
  );
  if (other.length)
    issues.push(
      'Remove unsupported script aliases from the initial manifest: ' +
        [...new Set(other)].join(', ') +
        '. Keep their checks as direct task and QA commands.',
    );
  if (
    scripts.includes('test') &&
    !aggregate &&
    (/\bnode --test [^\r\n\x60，；。]*\*/.test(body) || !body.includes(command))
  )
    issues.push(
      'Declare scripts.test as the exact first task command ' +
        command +
        ' without wildcard or extra flags.',
    );
  if (scripts.includes('start') && !start)
    issues.push(
      'Quote the exact scripts.start Node entry command in backticks in the initial task. Use one real file owned by this task or a dependent card.',
    );
  return issues;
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
  const start = startCommand(plan, scope, card);
  if (start) scripts.start = start;
  if (test) {
    if (!card.includes(test) || !qa.includes(test)) return;
    if (card.includes(aggregateTest)) {
      const delivery = deliveryScripts(card, tasks, scripts.start);
      return delivery
        ? {scripts: delivery, command: test, http: false}
        : undefined;
    }
    scripts.test = test;
    const direct = browserScriptAssignments(card);
    const assigned = browserScriptAssignments(initialTaskBody(markdown, tasks));
    if (direct.size || assigned.size) {
      const command = suiteCommands(tasks)?.e2eCommand;
      const verified = testCommands(qa, true);
      if (
        !command ||
        direct.size !== 1 ||
        !direct.has(command) ||
        assigned.size !== 1 ||
        !assigned.has(command) ||
        !command.split(' && ').every(step => verified.has(step))
      )
        return;
      scripts['test:e2e'] = command;
    }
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
