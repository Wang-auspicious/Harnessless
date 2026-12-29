import assert from 'node:assert/strict';
import test from 'node:test';
import {
  draftDocumentWorkflow,
  checkDraftDocument,
  normalizeDraftHeader,
  newDraftRejection,
  reviewNeedsDiagnosis,
  reviewRepairCount,
} from '../../src/main/spec-workflow/draft-document-gate.ts';
test('only exact documents of the mutable change can use the Phase 1 gate', () => {
  const draft = {
    id: 'one',
    changeId: 'demo',
    status: 'drafting',
    freezeManifest: null,
  } as const;
  const paths = [
    'prd.md',
    'design.md',
    'test.md',
    'specs/core/spec.md',
    'tasks/Task-1.1.1.md',
  ].map(file => 'docs/changes/demo/' + file);
  assert.equal(draftDocumentWorkflow([draft], paths)?.id, 'one');
  assert.equal(
    draftDocumentWorkflow([draft], ['docs/changes/demo/tasks/T-api.2.md'])?.id,
    'one',
  );
  for (const path of [
    'src/main.ts',
    'docs/changes/demo/../other/prd.md',
    'docs/changes/demo/tasks/T..bad.md',
    'docs/changes/other/prd.md',
    'docs/changes/demo/evidence.md',
    'docs/changes/demo/tasks/Task-1..2.md',
  ]) {
    assert.equal(draftDocumentWorkflow([draft], [...paths, path]), undefined);
  }
  assert.equal(
    draftDocumentWorkflow([{...draft, status: 'frozen'}], paths),
    undefined,
  );
  assert.ok(checkDraftDocument(paths[0]!, '# prose').length);
  const frozenHeader =
    '---\nid: one\nproject: demo\ndescription: Sum\ntype: design\nversion: 1.0.0\nstatus: frozen\ndepends_on: []\nupdated_at: 2026-12-08\n---\n# Sum\n';
  assert.ok(
    checkDraftDocument(paths[1]!, frozenHeader).some(e =>
      e.includes('status: draft'),
    ),
  );
});

test('two distinct rejected repairs trigger diagnosis across partial receipts and intervening spec approval', () => {
  const first = {
    reviewStage: 'tasks_and_test',
    outcome: 'changes_requested',
    documentDigest: 'a',
    round: 7,
  } as const;
  const history = [
    first,
    {...first, round: 8, reviewStage: 'spec', outcome: 'approved'},
    {...first, round: 9, documentDigest: 'b'},
    {...first, round: 10, documentDigest: 'c', outcome: 'partial'},
  ] as const;
  assert.equal(newDraftRejection(history), false);
  const revised = {
    ...first,
    round: 11,
    documentDigest: 'c',
    panelComplete: false,
  };
  assert.equal(newDraftRejection([...history, revised]), true);
  assert.equal(
    newDraftRejection([...history, revised, {...revised, round: 12}]),
    false,
  );
  assert.equal(
    newDraftRejection([...history, {...revised, panelComplete: true}]),
    false,
  );
  assert.equal(
    reviewRepairCount([
      ...history,
      {...first, round: 11, documentDigest: 'c'},
      {...first, round: 12, documentDigest: 'c'},
      {...first, round: 13, documentDigest: 'd'},
    ]),
    3,
  );
  assert.equal(
    reviewNeedsDiagnosis([
      ...history,
      {...first, round: 11, documentDigest: 'c', requirementDigest: 'updated'},
    ]),
    false,
  );
  assert.equal(
    reviewNeedsDiagnosis([
      ...history,
      {...first, round: 11, documentDigest: 'c', panelComplete: false},
      {...first, round: 12, documentDigest: 'b'},
    ]),
    false,
  );
  assert.equal(
    reviewNeedsDiagnosis([
      ...history,
      {...first, round: 11, documentDigest: 'c'},
    ]),
    true,
  );
  assert.equal(
    reviewNeedsDiagnosis([
      ...history,
      {...first, round: 11, outcome: 'approved'},
      {...first, round: 12, documentDigest: 'c'},
    ]),
    false,
  );
});

test('a literal correction changes the rejected candidate, while prose formatting and issue relabeling do not', () => {
  const revision = (before: string, after: string) =>
    newDraftRejection(
      [before, after].map((content, round) => ({
        round: round + 1,
        reviewStage: 'spec' as const,
        outcome: 'changes_requested' as const,
        documentDigest: String(round),
        baseline: [{file: 'spec.md', content}],
      })),
    );
  for (const [before, after] of [
    ['Emit "ab".', 'Emit "a b".'],
    ['Return `"ok"`', 'Return `"ok!"`'],
    ['显示“完成”', '显示“完成。”'],
    ["print('a\\'b')", "print('a\\' b')"],
    ['```py\nif flag:\n  act()\n```', '```py\nif flag:\nact()\n```'],
    ['~~~text\nOK\n~~~', '~~~text\nOK.\n~~~'],
  ] as const)
    assert.equal(revision(before, after), true, before);
  assert.equal(
    revision('CRIT-R2-1  请显示 "abc"。', 'CRIT-R4-2 请显示 "abc"！'),
    false,
  );
  assert.equal(revision('Check `abc`!', 'Check  `abc`.'), false);
  const block = (json: string) =>
    'Check the title.\n```acceptance-plan\n' + json + '\n```';
  const original = block('{"title":"keep spaces","required":true}');
  assert.equal(
    revision(
      original,
      block('{\n  "required": true,\n  "title": "keep spaces"\n}'),
    ),
    false,
  );
  assert.equal(
    revision(original, block('{"required":true,"title":"keep  spaces"}')),
    true,
  );
  assert.equal(
    revision(original, block('{"title":"keep spaces","required":false}')),
    true,
  );
  assert.equal(revision(original, block('{"title":"keep spaces",')), true);
});

test('draft transport normalizes only flat header keys and preserves dependency items and Markdown bytes', () => {
  const doc =
    '---\r\nid: one\r\n type: spec\r\ndepends_on:\r\n  - prd@1.0.0\r\n---\r\n  type: literal example\r\n';
  assert.equal(
    normalizeDraftHeader(doc),
    doc.replace(' type: spec', 'type: spec'),
  );
  const nested = doc.replace('id: one', 'description: |');
  assert.equal(normalizeDraftHeader(nested), nested);
  const fresh = '---\nid: demo\ntype: prd\n---\n# demo\n';
  const path = 'docs/changes/demo/prd.md';
  assert.equal(
    normalizeDraftHeader(fresh, path, true),
    '---\nid: demo-prd\ntype: prd\n---\n# demo\n',
  );
  assert.equal(normalizeDraftHeader(fresh, path), fresh);
  const testFile = 'docs/changes/demo/test.md';
  const testDraft =
    '---\r\nid: demo-test\r\nproject: demo\r\ndescription: Result\r\ntype: test\r\nversion: 1.0.0\r\nstatus: draft\r\ndepends_on: []\r\nupdated_at: 2026-12-28\r\n---\r\n# Checks\r\n+literal assertion\r\n';
  assert.equal(
    normalizeDraftHeader('+' + testDraft, testFile, true),
    testDraft,
  );
  assert.equal(
    normalizeDraftHeader('+' + testDraft, testFile),
    '+' + testDraft,
  );
  for (const invalid of [
    testDraft.replace('type: test', 'type: design'),
    testDraft.replace('status: draft', 'status: frozen'),
    testDraft.replace('id: demo-test', '+id: demo-test'),
    testDraft.replace('---\r\n#', '--\r\n#'),
    testDraft.replace('id: demo-test\r\n', ''),
  ])
    assert.equal(
      normalizeDraftHeader('+' + invalid, testFile, true),
      '+' + invalid,
    );
  const modular =
    '---\ntype: spec\ndepends_on: [../../prd.md@1.2.3, ../../../other.md]\n---\n../../prd.md';
  assert.equal(
    normalizeDraftHeader(modular, 'docs/changes/demo/specs/core/spec.md'),
    modular.replace('../../prd.md@', 'prd.md@'),
  );
  const design =
    '---\ntype: design\ndepends_on: [docs/changes/demo/prd.md@1.2.3, docs/changes/other/prd.md, ../../prd.md]\n---\n';
  assert.equal(
    normalizeDraftHeader(design, 'docs/changes/demo/design.md'),
    design.replace('docs/changes/demo/prd.md@', 'prd.md@'),
  );
});

import {
  plannedInitialTest,
  initialPackageMatches,
} from '../../src/main/spec-workflow/initial-verification.ts';
import {isConfiguredVerifyCommand} from '../../src/shared/repository-verification.ts';
test('initial verification is restricted to the exact frozen scaffold scope and its concrete Node test', () => {
  const scope = ['package.json', 'smoke.test.mjs'];
  const command = 'node --test smoke.test.mjs';
  const markdown =
    '- [ ] **T1** Scaffold <!-- id:T1 deps:- scope:package.json,smoke.test.mjs req:REQ-01 verify:node --test smoke.test.mjs -->';
  assert.equal(plannedInitialTest(markdown, scope), command);
  assert.equal(
    plannedInitialTest(markdown, [...scope, 'src/app.ts']),
    undefined,
  );
  assert.equal(
    plannedInitialTest(markdown.replace(command, 'echo OK'), scope),
    undefined,
  );
  assert.ok(
    initialPackageMatches(JSON.stringify({scripts: {test: command}}), command),
  );
  assert.equal(
    initialPackageMatches(
      JSON.stringify({scripts: {test: command, pretest: 'echo hi'}}),
      command,
    ),
    false,
  );
  for (const noop of [
    'git status',
    'git status --short',
    'echo OK',
    'exit 0',
    'node x && git status',
  ])
    assert.equal(isConfiguredVerifyCommand(noop), false);
});

import {
  bootstrapRevision,
  taskCardUpdates,
  taskPlanSchema,
  activeTaskCards,
  renderTaskPlan,
  taskPlanErrors,
  normalizeTaskScope,
} from '../../src/main/spec-workflow/task-plan.ts';
import {
  parseTasksMarkdown,
  taskCardEntries,
} from '../../src/main/orchestration/spec-task-graph.ts';
import {
  backgroundPlanIssues,
  compactInspectionTask,
  compactCardIssues,
  compactTestIssues,
} from '../../src/main/spec-workflow/compact-acceptance.ts';

test('T1 consolidates hands-on checks after the full dependency graph and preserves module assertions', () => {
  const manual = '双击 index.html 检查窄屏并保存截图。';
  const module = (key: string, deps: string[], steps: string[]) => ({
    key,
    title: key,
    deps,
    steps,
    scope: [key + '.js', 'tests/' + key + '.test.js'],
    req: ['REQ-01'],
    inputs: [],
    generated: [],
    verify: 'node --test tests/' + key + '.test.js',
    limits: '禁止新增浏览器自动化框架。',
    expected: '模块断言全部通过。',
  });
  const engine = module('engine', [], ['复算每道题的答案。']);
  const page = module(
    'page',
    ['engine'],
    ['用 Node 断言验证页面交互状态。', manual],
  );
  page.scope.push('index.html');
  const app = module('app', ['page'], ['连接页面和生成器并验证换题。', manual]);
  const render = (compact: boolean) =>
    renderTaskPlan(
      {
        stages: [engine, page, app].map(t => ({
          name: t.key,
          gate: t.key,
          tasks: [t],
        })),
      },
      {
        changeId: 'math',
        project: 'math',
        dependencies: ['spec@1.0.0'],
        compact,
      },
    );
  const md = render(true);
  const rows = parseTasksMarkdown(md, 'math').tasks;
  const cards = taskCardUpdates(md, 'math');
  assert.deepEqual(
    rows.map(t => [t.id, t.verifyCommand]),
    [
      ['1.1.1', 'node --test tests/engine.test.js'],
      ['1.2.1', 'node --test tests/page.test.js'],
      ['1.3.1', 'node --test tests/app.test.js'],
    ],
  );
  assert.equal(
    compactInspectionTask(
      rows,
      t => cards.find(c => c.file === 'tasks/Task-' + t.id + '.md')?.content,
    ),
    '1.3.1',
  );
  const steps = cards.map(c => taskCardEntries(c.content).map(s => s.title));
  assert.deepEqual(steps[1], [
    '用 Node 断言验证页面交互状态。',
    '模块自动化测试：模块断言全部通过。',
  ]);
  const background = '在后台加载 index.html 检查窄屏并保存截图。';
  assert.ok(steps[2]!.at(-1)!.includes(background));
  assert.equal(md.split(background).length, 2);
  assert.ok(!md.includes(manual));
  assert.equal(
    compactInspectionTask(rows, t =>
      cards
        .find(c => c.file === 'tasks/Task-' + t.id + '.md')
        ?.content.replace('最终后台验收：', '最终实机验收：'),
    ),
    '1.3.1',
  );
  const procedures = [
    '用户双击 index.html 即可离线启动。',
    '禁止每次重新打开资源管理器。',
    '每个场景和每个错误分支须从资源管理器重新双击 index.html。',
    'npx playwright test --headed',
    '从文件管理器双击 index.html 并检查窄屏。',
    '用户每次双击 index.html 即可离线启动。',
  ];
  assert.deepEqual(
    backgroundPlanIssues('test.md', procedures.join('\n')).map(
      i => i.split(' ')[0],
    ),
    ['test.md:3', 'test.md:4', 'test.md:5'],
  );
  assert.equal(render(false).split(manual).length, 3);
  const duplicate = cards[1]!.content.replace(
    '1. 用 Node',
    '1. ' + manual + '\n2. 用 Node',
  );
  assert.ok(compactCardIssues(md, rows[1]!, duplicate).length);
  const narrative = [
    '### CP-2：1.2.1 中文练习页',
    '断言换题后的页面状态。另' + manual,
    '实机操作由 1.3.1 统一验收。',
    '~~~text',
    manual,
    '~~~',
    '### CP-3：1.3.1 集成',
    manual,
  ].join('\n');
  assert.deepEqual(compactTestIssues(narrative, rows, '1.3.1'), [
    '1.2.1 · test.md:2',
  ]);
  page.verify = 'node --check engine.js';
  assert.throws(() => render(true), /1\.2\.1 仅检查语法/);
  page.verify = 'node node_modules/@playwright/test/cli.js install chromium';
  assert.throws(() => render(true), /1\.2\.1 开发阶段/);
  page.verify = 'node --test tests/page.test.js';
  app.deps = ['engine'];
  assert.throws(() => render(true), /依赖全部模块/);
});

test('short task IDs retain hand-written notes and bind verification to the active plan', () => {
  const check = 'python count.py --out .isolated/check.json';
  const plan = [
    '---',
    'project: inventory',
    'version: 1.0.0',
    '---',
    '<!-- stage: S1 | name: Inventory | gate: verify -->',
    '- [ ] **T04** Count copies <!-- id:T04 parent:- deps:- owner:core-builder scope:count.py req:REQ-01 cp:cp-4 verify:' +
      check +
      ' -->',
    '  - Read every row',
    '  - Acceptance: Report the remaining units',
  ].join('\n');
  const original = [
    '---',
    'type: tasks',
    'status: draft',
    '---',
    '# T04 Inventory',
    '## 任务信息',
    '| 前置任务 | T02；保留这条人工异议 |',
    '## 执行与交接',
    '~~~sh',
    'python count.py --out .isolated/old.json',
    '~~~',
    '~~~sh',
    'python count.py --mixed-self-test --out .isolated/extra.json',
    '~~~',
  ].join('\n');
  const read = (content: string) => (file: string) =>
    file === 'tasks/T04.md' ? {content, generated: false} : undefined;
  const cards = taskCardUpdates(plan, 'inventory', read(original));
  const content = original
    .replace('T02；', '无；')
    .replace('.isolated/old.json', '.isolated/check.json');
  assert.deepEqual(cards, [
    {file: 'tasks/T04.md', content, previous: original, generated: false},
  ]);
  assert.deepEqual(taskCardUpdates(plan, 'inventory', read(content)), []);
  assert.equal(activeTaskCards(plan, 'inventory')?.('tasks/T02.md'), false);
  assert.equal(activeTaskCards(plan, 'inventory')?.('tasks/review.md'), true);
  assert(
    taskPlanErrors(
      parseTasksMarkdown(plan.replace('.isolated/check.json', '../check.json')),
    ).length > 0,
  );
});

test('structured task plans preserve dependencies and compile only unfinished, absent cards', () => {
  const first = {
    key: 'parse',
    title: '解析坐标',
    deps: [] as string[],
    scope: ['src/parse.ts'],
    inputs: ['data/pages.json'],
    req: ['REQ-PDF-01'],
    steps: ['提取页面的视口矩阵'],
    limits: '不得覆盖原文',
    verify: 'node --test parse.test.mjs',
    expected: '返回六个坐标分量',
  };
  const second = {
    ...first,
    key: 'draw',
    title: '绘制坐标',
    deps: ['parse'],
    scope: ['src/draw.ts'],
    inputs: [],
    generated: [],
    steps: ['按矩阵绘制页面四角'],
    verify: 'node --test draw.test.mjs',
    expected: '四角与视口重合',
  };
  const render = () =>
    renderTaskPlan(
      {stages: [{name: '视口', gate: 'inner-loop', tasks: [first, second]}]},
      {
        changeId: 'pdf',
        project: 'reader',
        dependencies: ['specs/pdf/spec.md@1.0.0'],
      },
    );
  const strict = (schema: Record<string, unknown>): void => {
    if (schema.type === 'array')
      return strict(schema.items as Record<string, unknown>);
    if (schema.type !== 'object') return;
    const fields = schema.properties as Record<string, Record<string, unknown>>;
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(
      new Set(schema.required as string[]),
      new Set(Object.keys(fields)),
    );
    for (const field of Object.values(fields)) strict(field);
  };
  strict(taskPlanSchema.json);
  const text = render();
  const empty = parseTasksMarkdown(
    text.replace('inputs:data/pages.json', 'inputs:[] generated:[]'),
  );
  assert.equal(empty.tasks[0]?.inputs, undefined);
  assert.equal(empty.tasks[0]?.generated, undefined);
  assert.deepEqual(taskPlanErrors(empty), []);
  const adjacent = parseTasksMarkdown(
    text.replace('inputs:data/pages.json', 'inputs: generated:src/parse.ts'),
  );
  assert.equal(adjacent.tasks[0]?.inputs, undefined);
  assert.deepEqual(adjacent.tasks[0]?.generated, ['src/parse.ts']);
  assert.match(taskPlanErrors(adjacent).join(' '), /build outputs/);
  assert.equal(parseTasksMarkdown(text).tasks[1]?.inputs, undefined);
  assert.equal(parseTasksMarkdown(text).tasks[1]?.generated, undefined);
  assert.deepEqual(taskPlanErrors(parseTasksMarkdown(text, 'pdf')), []);
  assert.deepEqual(parseTasksMarkdown(text).tasks[1]?.deps, ['1.1.1']);
  assert.deepEqual(parseTasksMarkdown(text).tasks[0]?.inputs, [
    'data/pages.json',
  ]);
  assert.ok(
    taskPlanErrors(
      parseTasksMarkdown(
        text.replace('inputs:data/pages.json', 'inputs:src/parse.ts'),
      ),
    ).length > 0,
  );
  assert.deepEqual(
    taskPlanErrors(
      parseTasksMarkdown(
        text.replace(
          'inputs:data/pages.json',
          'inputs:src/input.ts,parse.test.mjs',
        ),
      ),
    ),
    [],
  );
  for (const path of [
    'docs/changes/pdf/specs/pdf/spec.md',
    'docs/changes/pdf/data.json',
    'package.json',
    'credentials.json',
  ]) {
    const invalid = text.replace('inputs:data/pages.json', 'inputs:' + path);
    assert.match(
      taskPlanErrors(parseTasksMarkdown(invalid)).join(' '),
      /invalid input/,
    );
  }
  const cards = taskCardUpdates(text, 'pdf', file =>
    file === 'tasks/Task-1.1.1.md'
      ? {content: 'Manual.', generated: false}
      : undefined,
  );
  assert.deepEqual(
    cards.map(c => c.file),
    ['tasks/Task-1.1.2.md'],
  );
  for (const value of [
    '按矩阵绘制页面四角',
    '四角与视口重合',
    '不得覆盖原文',
    'src/draw.ts',
    'node --test draw.test.mjs',
    '依赖：1.1.1',
  ]) {
    assert.ok(cards[0]?.content.includes(value));
  }
  assert.deepEqual(taskCardUpdates(text.replaceAll('[ ]', '[x]'), 'pdf'), []);
  assert.ok(taskPlanErrors(parseTasksMarkdown('# Cannot read inputs')).length);
  const planFile = 'docs/changes/pdf/tasks.md';
  const command = second.verify;
  for (const invalid of [
    'git status --short',
    'node ' + 'a'.repeat(496),
    'PYTHONDONTWRITEBYTECODE=1 python verify.py',
    'node --test &&',
  ]) {
    second.verify = invalid;
    const revised = text.replace(command, invalid);
    assert.throws(render, /verify/i);
    assert.match(
      checkDraftDocument(planFile, revised).join(),
      /verify command/i,
    );
    assert.deepEqual(taskCardUpdates(revised, 'pdf'), []);
  }
  second.verify = command;
  const paths = ['src/parse.ts', 'src/draw.ts'];
  const combined = paths.join('+');
  const joined = text.replace('src/draw.ts', combined);
  const corrected = normalizeTaskScope(joined, paths, file =>
    paths.includes(file),
  );
  assert.deepEqual(parseTasksMarkdown(corrected, 'pdf').tasks[1]!.scope, paths);
  assert.equal(
    normalizeTaskScope(joined, paths, () => true),
    joined,
  );
  assert.equal(
    normalizeTaskScope(joined, paths, () => false),
    joined,
  );
  assert.match(
    checkDraftDocument(planFile, joined, paths).join(),
    /separate project paths/i,
  );
  assert.deepEqual(
    checkDraftDocument(planFile, joined, [...paths, combined]),
    [],
  );
  const recursive = text.replace('src/draw.ts', planFile);
  assert.deepEqual(taskCardUpdates(recursive, 'pdf'), []);
  assert.ok(checkDraftDocument(planFile, recursive).length);
  second.scope = ['docs/reader.md'];
  assert.equal(taskCardUpdates(render(), 'pdf').length, 2);
  second.scope.push('Docs/Changes/PDF/tasks/Task-1.1.2.md');
  assert.throws(render, /implementation scope/i);
  second.scope = ['src/draw.ts'];
  first.deps.push('draw');
  assert.throws(render, /cycle/);
  first.deps.pop();
  first.steps.push('Diagram: parse --> draw');
  second.steps.push('<!-- owner:other -->');
  assert.throws(render, /parse\.steps\[1\].*draw\.steps\[1\]/);
  first.steps.pop();
  second.steps.pop();
  assert.equal(render().includes('Diagram:'), false);
  second.scope = ['../outside'];
  assert.throws(
    render,
    /draw scope must name exact relative files.*\.\.\/outside/,
  );
});

test('a scoped task revision preserves the DAG, unedited cards, and prior obligations', () => {
  const base = {
    key: 'lib',
    title: 'Library',
    scope: ['package.json', 'src/lib.mjs', 'tests/lib.test.mjs'],
    deps: [],
    req: ['REQ-01'],
    steps: ['Implement library，scripts.start 为 node src/lib.mjs。'],
    limits: 'local',
    verify: 'node --test tests/lib.test.mjs',
    expected: 'exports work',
  };
  const md = renderTaskPlan(
    {
      stages: [
        {
          name: 'Build',
          gate: 'unit',
          tasks: [
            base,
            {
              ...base,
              key: 'app',
              deps: ['lib'],
              title: 'App',
              scope: ['app.js', 'tests/app.test.mjs'],
              verify: 'node --test tests/app.test.mjs',
            },
          ],
        },
      ],
    },
    {
      changeId: 'demo',
      project: 'demo',
      dependencies: ['spec@1.0.0'],
      needsBootstrap: true,
      formal: true,
    },
  );
  const options = {
    id: '1.1.2',
    title: 'App',
    scope: ['app.js', 'tests/app.test.mjs'],
    verify: 'node --test tests/app.test.mjs',
    steps: base.steps,
    limits: base.limits,
    expected: base.expected,
    req: base.req,
  };
  const roles = 'owner:core-builder verifier:qa-visual-verifier';
  const scaffold = (
    expand: 'first' | 'later',
    maxFiles = 12,
    needsBootstrap = true,
  ) => {
    const assets = ['public/index.html', 'public/styles.css'];
    const tasks = [
      {...base, scope: [...base.scope, ...(expand === 'first' ? assets : [])]},
      {
        ...base,
        key: 'page',
        deps: ['lib'],
        verify: 'node --test tests/view.test.mjs',
        scope: [
          'view.mjs',
          'nav.mjs',
          'tests/view.test.mjs',
          ...(expand === 'later' ? assets : []),
        ],
      },
    ];
    return renderTaskPlan(
      {stages: [{name: 'Setup', gate: 'module', tasks}]},
      {
        changeId: 'demo',
        project: 'demo',
        dependencies: [],
        needsBootstrap,
        formal: true,
        maxFiles,
        moduleMaxFiles: 4,
      },
    );
  };
  assert.equal(
    parseTasksMarkdown(scaffold('first')).tasks[0]!.scope?.length,
    5,
  );
  assert.throws(() => scaffold('later'), /per-task limit of 4/);
  assert.throws(() => scaffold('first', 4), /per-task limit of 4/);
  assert.throws(() => scaffold('first', 12, false), /per-task limit of 4/);
  assert.ok(md.includes('scripts.start 为 \x60node src/lib.mjs\x60。'));
  const assignment = parseTasksMarkdown(md).tasks[1]!;
  assert.equal(assignment.owner, 'core-builder');
  assert.equal(assignment.verifier, 'qa-visual-verifier');
  for (const bad of [
    'owner:qa-visual-verifier',
    'owner:core-builder verifier:core-builder',
    'owner:qa-visual-verifier ' + roles,
    roles + ' verifier:qa-visual-verifier',
  ])
    assert.ok(
      taskPlanErrors(parseTasksMarkdown(md.replace(roles, bad))).length,
    );
  const card = taskCardUpdates(md, 'demo')[1]!;
  const row = md.split('\n')[assignment.lineNumber - 1]!.split('<!--')[1]!;
  const authored =
    card.content.replace(
      '对应需求：',
      '<!--' + row.replace(roles, 'owner:qa-visual-verifier') + '\n对应需求：',
    ) + '\n## Notes\nQA verifies, builder implements.\n';
  const [update] = taskCardUpdates(md, 'demo', file => ({
    generated: false,
    content: file === card.file ? authored : 'Manual.',
  }));
  assert.equal(
    update?.content,
    authored.replace('owner:qa-visual-verifier', roles),
  );
  assert.equal(update?.generated, false);
  const legacy = md.replaceAll(' verifier:qa-visual-verifier', '');
  const originalCard = authored.replace(
    'owner:qa-visual-verifier',
    'owner:core-builder',
  );
  const compile = (content: string) =>
    taskCardUpdates(legacy, 'demo', file => ({
      generated: false,
      content: file === card.file ? content : 'Manual.',
    }));
  assert.equal(compile(authored)[0]?.content, originalCard);
  assert.deepEqual(compile(originalCard), []);
  assert.equal(bootstrapRevision(md, 'demo', 4), undefined);
  const broken = md.replace(
    'verify:node --test tests/app.test.mjs',
    'verify:node scripts/build.mjs',
  );
  const revision = bootstrapRevision(broken, 'demo', 4);
  assert.ok(revision);
  assert.equal(revision.render({revisions: [options]}), md);
  const repair = bootstrapRevision(broken, 'demo', 12, 4)!;
  const files = ['index.html', 'styles.css', 'nav.js'];
  const init = {
    ...options,
    id: '1.1.1',
    scope: [...base.scope, ...files],
    verify: base.verify,
  };
  assert.equal(
    parseTasksMarkdown(repair.render({revisions: [init]})).tasks[0]?.scope
      ?.length,
    6,
  );
  assert.throws(
    () =>
      repair.render({
        revisions: [{...options, scope: [...options.scope, ...files]}],
      }),
    /file limit/,
  );
  assert.throws(() => revision.render({revisions: [options, options]}), /once/);
  assert.throws(
    () => revision.render({revisions: [{...options, req: ['REQ-02']}]}),
    /requirements/,
  );
  assert.throws(() => revision.render({revisions: [{...options, deps: []}]}));
  assert.throws(
    () => revision.render({revisions: [{...options, scope: ['../app.js']}]}),
    /round-trip/,
  );
  assert.throws(
    () =>
      revision.render({revisions: [{...options, steps: ['<!-- done -->']}]}),
    /metadata/,
  );
});

test('both councils can repair a new failure after a chief repair without resetting history on cosmetic edits or cycles', () => {
  for (const reviewStage of ['spec', 'tasks_and_test'] as const) {
    const rounds = ['first', 'second', 'third', 'fourth'].map((text, i) => ({
      round: i + 1,
      reviewStage,
      outcome: 'changes_requested' as const,
      requirementDigest: 'req',
      documentDigest: text,
      panelComplete: true,
      baseline: [
        {
          file: reviewStage === 'spec' ? 'design.md' : 'tasks.md',
          content: 'storage ' + text,
        },
      ],
      diagnostics: {closed: 1, added: 1, changed: ['storage'], stalled: false},
      ...(i === 2 ? {chiefDecision: {verdict: 'repair' as const}} : {}),
    }));
    assert.equal(newDraftRejection(rounds), true);
    const last = rounds[3]!;
    const next = (content: string, closed = 0) =>
      newDraftRejection([
        ...rounds,
        {
          ...last,
          round: 5,
          documentDigest: 'renamed',
          baseline: [{...last.baseline[0]!, content}],
          diagnostics: {...last.diagnostics, closed},
        },
      ]);
    assert.equal(next('storage fourth。', 1), false);
    assert.equal(next('storage first', 1), false);
    assert.equal(next('storage new fallback'), true);
    const relabelled = rounds.map(r => ({
      ...r,
      diagnostics: {...r.diagnostics, resolvedBlockers: []},
    }));
    assert.equal(newDraftRejection(relabelled), false);
    assert.equal(
      newDraftRejection([
        ...rounds,
        ...[5, 6].map(round => ({
          ...last,
          round,
          documentDigest: String(round),
          baseline: [{...last.baseline[0]!, content: 'storage ' + round}],
          diagnostics: {...last.diagnostics, closed: 0},
        })),
      ]),
      false,
    );
  }
});
