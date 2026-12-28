/**
 * Deterministic Static Verification Gates (ForgeBench v2.0 F4 / F5 / F6 / F7):
 * - Suppression directive scanner (@ts-ignore, as any, eslint-disable, //nolint, # noqa)
 * - Protected compiler/lint configuration edit guard for non-steward roles
 * - Incremental test quality / assertion density / negative-path coverage check
 * - Relative import graph cycle detector for TS/JS worktrees
 */

import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, extname, join, normalize, relative, resolve} from 'node:path';
import {parse, type AnyNode} from 'acorn';

export interface SuppressionScanResult {
  readonly blocked: boolean;
  readonly findings: readonly string[];
}

export interface ProtectedConfigGuardResult {
  readonly blocked: boolean;
  readonly files: readonly string[];
  readonly findings: readonly string[];
}

export interface TestQualityAnalysisResult {
  readonly passed: boolean;
  readonly testFilesAddedOrEdited: number;
  readonly testCaseCount: number;
  readonly assertionCount: number;
  readonly hasNegativePathCheck: boolean;
  readonly findings: readonly string[];
}

export interface ImportCycleCheckResult {
  readonly hasCycles: boolean;
  readonly scannedFiles: number;
  readonly cycles: readonly string[];
}

const CODE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|go|py)$/i;
const TS_JS_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const TEST_FILE_RE =
  /(?:\.|_)(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs)$|_test\.go$|(?:^|\/)tests?\/(?:test|check)_[^/]+\.py$|test_[^/]+\.py$/i;

const PROTECTED_CONFIG_RE =
  /(?:^|\/)(?:tsconfig(?:\.[^/]+)?\.json|eslint\.config\.(?:m|c)?(?:j|t)s|\.eslintrc(?:\.[^/]+)?|biome\.json|\.golangci\.(?:yml|yaml)|pyproject\.toml)$/i;

const SUPPRESSION_PATTERNS: readonly {
  readonly label: string;
  readonly re: RegExp;
}[] = [
  {label: '@ts-ignore', re: /@ts-ignore\b/},
  {label: '@ts-expect-error', re: /@ts-expect-error\b/},
  {label: '@ts-nocheck', re: /@ts-nocheck\b/},
  {label: 'as any', re: /\bas\s+any\b/},
  {label: 'eslint-disable', re: /eslint-disable(?:-next-line|-line)?\b/},
  {label: '//nolint', re: /\/\/\s*nolint(?::[a-z0-9_,-]+)?\b/i},
  {label: '# noqa / type: ignore', re: /#\s*(?:noqa\b|type:\s*ignore\b)/i},
];

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'coverage',
  'vendor',
  '.isolated',
]);

function normalizeDiffPath(raw: string): string {
  return raw.trim().replace(/^a\//, '').replace(/^b\//, '').replace(/\\/g, '/');
}

export function detectSuppressionDirectivesInDiff(
  patch: string,
): SuppressionScanResult {
  if (!patch.trim()) {
    return {blocked: false, findings: []};
  }

  const findings: string[] = [];
  let currentFile = '';
  let newLineNum = 0;

  for (const rawLine of patch.split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+?)$/.exec(rawLine);
      currentFile = normalizeDiffPath(m?.[2] ?? m?.[1] ?? '');
      newLineNum = 0;
      continue;
    }
    if (rawLine.startsWith('+++ ')) {
      const p = rawLine.slice(4).trim();
      if (p !== '/dev/null') {
        currentFile = normalizeDiffPath(p);
      }
      continue;
    }
    if (rawLine.startsWith('--- ')) {
      continue;
    }
    if (rawLine.startsWith('@@ ')) {
      const m = /\+(\d+)/.exec(rawLine);
      newLineNum = m?.[1] ? Number(m[1]) : 1;
      continue;
    }

    if (rawLine.startsWith('+')) {
      const lineNo = newLineNum;
      newLineNum += 1;
      if (!CODE_EXT_RE.test(currentFile)) {
        continue;
      }
      const code = rawLine.slice(1);
      for (const pat of SUPPRESSION_PATTERNS) {
        if (pat.re.test(code)) {
          findings.push(
            `${currentFile}:${lineNo}: disallowed suppression directive "${pat.label}" -> ${code.trim().slice(0, 120)}`,
          );
          break;
        }
      }
      continue;
    }

    if (!rawLine.startsWith('-')) {
      newLineNum += 1;
    }
  }

  return {
    blocked: findings.length > 0,
    findings,
  };
}

export function detectProtectedConfigEdits(
  patch: string,
  actorRole?: string,
): ProtectedConfigGuardResult {
  const isSteward = actorRole === 'steward' || actorRole === 'infra_steward';
  if (!patch.trim() || isSteward) {
    return {blocked: false, files: [], findings: []};
  }

  const touched = new Set<string>();
  for (const rawLine of patch.split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+?)$/.exec(rawLine);
      const target = normalizeDiffPath(m?.[2] ?? m?.[1] ?? '');
      if (target && PROTECTED_CONFIG_RE.test(target)) {
        touched.add(target);
      }
    } else if (rawLine.startsWith('+++ ')) {
      const p = rawLine.slice(4).trim();
      if (p !== '/dev/null') {
        const target = normalizeDiffPath(p);
        if (target && PROTECTED_CONFIG_RE.test(target)) {
          touched.add(target);
        }
      }
    } else if (rawLine.startsWith('--- ')) {
      const p = rawLine.slice(4).trim();
      if (p !== '/dev/null') {
        const target = normalizeDiffPath(p);
        if (target && PROTECTED_CONFIG_RE.test(target)) {
          touched.add(target);
        }
      }
    }
  }

  const files = Array.from(touched).sort();
  const findings = files.map(
    f =>
      `Non-steward role (${actorRole ?? 'worker'}) modified protected configuration file "${f}"`,
  );

  return {
    blocked: files.length > 0,
    files,
    findings,
  };
}

function assertsRejectedResult(
  block: Extract<AnyNode, {type: 'BlockStatement'}>,
) {
  const results = new Set<string>();
  for (const statement of block.body) {
    if (statement.type === 'VariableDeclaration' && statement.kind === 'const')
      for (const {id, init} of statement.declarations)
        if (
          id.type === 'Identifier' &&
          (init?.type === 'CallExpression' ||
            (init?.type === 'AwaitExpression' &&
              init.argument.type === 'CallExpression'))
        )
          results.add(id.name);
    if (
      statement.type !== 'ExpressionStatement' ||
      statement.expression.type !== 'CallExpression'
    )
      continue;
    const {
      callee,
      arguments: [actual, expected],
    } = statement.expression;
    if (
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.object.type === 'Identifier' &&
      callee.object.name === 'assert' &&
      callee.property.type === 'Identifier' &&
      ['equal', 'strictEqual'].includes(callee.property.name) &&
      expected?.type === 'Literal' &&
      expected.value === false &&
      actual?.type === 'MemberExpression' &&
      !actual.computed &&
      actual.property.type === 'Identifier' &&
      actual.property.name === 'ok' &&
      (actual.object.type === 'CallExpression' ||
        (actual.object.type === 'Identifier' &&
          results.has(actual.object.name)))
    )
      return true;
  }
  return false;
}

function callReceiver(node: AnyNode | undefined, method: string) {
  if (
    node?.type !== 'CallExpression' ||
    node.callee.type !== 'MemberExpression' ||
    node.callee.computed ||
    node.callee.property.type !== 'Identifier' ||
    node.callee.property.name !== method
  )
    return;
  return node.callee.object;
}

function checksRepeatedInput(
  block: Extract<AnyNode, {type: 'BlockStatement'}>,
  source: string,
) {
  const text = (node: AnyNode) => source.slice(node.start, node.end);
  let lastTap = '';
  let page = '';
  let state: {role: string; name: string} | undefined;
  let confirmed = false;
  for (const statement of block.body) {
    const call =
      statement.type === 'ExpressionStatement' &&
      statement.expression.type === 'AwaitExpression'
        ? statement.expression.argument
        : undefined;
    const device = callReceiver(call, 'dblclick') ?? callReceiver(call, 'tap');
    const tap =
      call && device && text(device).endsWith('.touchscreen') ? text(call) : '';
    const repeated = tap ? tap === lastTap : !!callReceiver(call, 'dblclick');
    lastTap = tap;
    if (
      repeated &&
      device?.type === 'MemberExpression' &&
      !device.computed &&
      device.property.type === 'Identifier' &&
      ['mouse', 'touchscreen'].includes(device.property.name)
    ) {
      page = text(device.object);
      state = undefined;
      confirmed = false;
      continue;
    }
    if (!page) continue;
    const visible = callReceiver(call, 'toBeVisible');
    const expect =
      visible ??
      callReceiver(call, 'toContainText') ??
      callReceiver(call, 'toHaveText');
    const locator =
      expect?.type === 'CallExpression' &&
      expect.callee.type === 'Identifier' &&
      expect.callee.name === 'expect'
        ? expect.arguments[0]
        : undefined;
    const action = callReceiver(call, 'click') ?? callReceiver(call, 'tap');
    const role = locator ?? action;
    const target = callReceiver(role, 'getByRole');
    if (role?.type === 'CallExpression' && target && text(target) === page) {
      if (action && state && !confirmed) {
        confirmed = true;
        continue;
      }
      if (locator) {
        const [kind, options] = role.arguments;
        if (!visible) continue;
        if (
          kind?.type === 'Literal' &&
          typeof kind.value === 'string' &&
          options?.type === 'ObjectExpression'
        ) {
          for (const prop of options.properties) {
            if (
              prop.type !== 'Property' ||
              prop.computed ||
              prop.key.type !== 'Identifier' ||
              prop.key.name !== 'name' ||
              prop.value.type !== 'Literal' ||
              typeof prop.value.value !== 'string'
            )
              continue;
            const name = prop.value.value;
            if (confirmed && state?.role === kind.value && state.name !== name)
              return true;
            if (!confirmed) state = {role: kind.value, name};
          }
        }
        continue;
      }
    }
    page = '';
  }
  return false;
}

function checksDialogDecision(
  block: Extract<AnyNode, {type: 'BlockStatement'}>,
  source: string,
) {
  const text = (node: AnyNode) => source.slice(node.start, node.end);
  let kept: {page: string; action: string; list: string} | undefined;
  for (const [index, statement] of block.body.entries()) {
    if (statement.type !== 'ExpressionStatement') continue;
    const listener = statement.expression;
    const page = callReceiver(listener, 'once');
    if (!page || listener.type !== 'CallExpression') continue;
    const [event, fn] = listener.arguments;
    if (
      event?.type !== 'Literal' ||
      event.value !== 'dialog' ||
      fn?.type !== 'ArrowFunctionExpression' ||
      fn.params[0]?.type !== 'Identifier'
    )
      continue;
    const first =
      fn.body.type === 'BlockStatement' ? fn.body.body[0] : undefined;
    const body =
      first?.type === 'ExpressionStatement' ? first.expression : fn.body;
    const handler = body.type === 'AwaitExpression' ? body.argument : body;
    const cancel = callReceiver(handler, 'dismiss');
    const dialog = cancel ?? callReceiver(handler, 'accept');
    if (dialog?.type !== 'Identifier' || dialog.name !== fn.params[0].name)
      continue;
    const awaited = (offset: number) => {
      const s = block.body[index + offset];
      return s?.type === 'ExpressionStatement' &&
        s.expression.type === 'AwaitExpression'
        ? s.expression.argument
        : undefined;
    };
    const button = callReceiver(awaited(1), 'click');
    const count = awaited(2);
    const expectation = callReceiver(count, 'toHaveCount');
    if (
      !button ||
      !text(button).startsWith(text(page) + '.') ||
      count?.type !== 'CallExpression' ||
      count.arguments[0]?.type !== 'Literal' ||
      expectation?.type !== 'CallExpression' ||
      expectation.callee.type !== 'Identifier' ||
      expectation.callee.name !== 'expect'
    )
      continue;
    const list = expectation.arguments[0];
    if (!list || !text(list).startsWith(text(page) + '.')) continue;
    const value = count.arguments[0].value;
    if (cancel && typeof value === 'number' && value > 0)
      kept = {page: text(page), action: text(button), list: text(list)};
    else if (
      !cancel &&
      value === 0 &&
      kept?.page === text(page) &&
      kept.action === text(button) &&
      kept.list === text(list)
    )
      return true;
  }
  return false;
}

function assertsValidationFailure(source: string) {
  if (
    !/\.(?:toHaveText|toContainText|toBeVisible|toHaveCount|equal|strictEqual)\s*\(/.test(
      source,
    )
  )
    return false;
  try {
    const nodes: AnyNode[] = [
      parse(source, {ecmaVersion: 'latest', sourceType: 'module'}),
    ];
    while (nodes.length) {
      const node = nodes.pop()!;
      if (
        node.type === 'BlockStatement' &&
        (assertsRejectedResult(node) ||
          checksRepeatedInput(node, source) ||
          checksDialogDecision(node, source))
      )
        return true;
      if (node.type === 'AwaitExpression') {
        const assertion = node.argument;
        if (
          assertion.type !== 'CallExpression' ||
          assertion.callee.type !== 'MemberExpression' ||
          assertion.callee.computed ||
          assertion.callee.property.type !== 'Identifier' ||
          !['toHaveText', 'toContainText'].includes(
            assertion.callee.property.name,
          )
        )
          continue;
        const expect = assertion.callee.object;
        const message = assertion.arguments[0];
        if (
          expect.type === 'CallExpression' &&
          expect.callee.type === 'Identifier' &&
          expect.callee.name === 'expect' &&
          ['Identifier', 'MemberExpression', 'CallExpression'].includes(
            expect.arguments[0]?.type ?? '',
          ) &&
          message?.type === 'Literal' &&
          typeof message.value === 'string' &&
          /不能为空|不得为空|格式不正确|输入有误|无效|非法|不合法|超出范围|禁止访问|权限不足|操作失败|(?:保存|读取|写入|提交|加载|存储)失败(?:$|[，。！？：、\s])|错误/.test(
            message.value,
          )
        )
          return true;
      }
      for (const child of Object.values(node).flat())
        if (child && typeof child.type === 'string') nodes.push(child);
    }
  } catch {
    // Partial diff hunks may not be parseable as JavaScript.
  }
  return false;
}

export function analyzeTestQualityInDiff(
  patch: string,
): TestQualityAnalysisResult {
  if (!patch.trim()) {
    return {
      passed: true,
      testFilesAddedOrEdited: 0,
      testCaseCount: 0,
      assertionCount: 0,
      hasNegativePathCheck: false,
      findings: [],
    };
  }

  let currentFile = '';
  const touchedTestFiles = new Set<string>();
  const addedTestLines = new Map<string, string[]>();

  for (const rawLine of patch.split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+?)$/.exec(rawLine);
      currentFile = normalizeDiffPath(m?.[2] ?? m?.[1] ?? '');
      continue;
    }
    if (rawLine.startsWith('+++ ')) {
      const p = rawLine.slice(4).trim();
      if (p !== '/dev/null') {
        currentFile = normalizeDiffPath(p);
      }
      continue;
    }
    if (rawLine.startsWith('--- ')) {
      continue;
    }
    if (rawLine.startsWith('+') && TEST_FILE_RE.test(currentFile)) {
      touchedTestFiles.add(currentFile);
      const lines = addedTestLines.get(currentFile) ?? [];
      lines.push(rawLine.slice(1));
      addedTestLines.set(currentFile, lines);
    }
  }

  if (touchedTestFiles.size === 0) {
    return {
      passed: true,
      testFilesAddedOrEdited: 0,
      testCaseCount: 0,
      assertionCount: 0,
      hasNegativePathCheck: false,
      findings: [],
    };
  }

  const sources = [...addedTestLines.values()].map(lines => lines.join('\n'));
  const joined = sources.join('\n');
  let testCaseCount = 0;
  let assertionCount = 0;

  const testCaseRe =
    /(?:^|\s)(?:it|test)\s*\(|^\s*func\s+Test[A-Z]\w*\(|^\s*(?:async\s+)?def\s+(?:test|check)_\w+\(/gm;
  for (const _ of joined.matchAll(testCaseRe)) {
    testCaseCount += 1;
  }

  const assertRe =
    /\b(?:assert\.[a-zA-Z]+|expect\s*\(|t\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\(|require\.[a-zA-Z]+|assert_[a-z_]+\(|self\.assert[A-Z]\w*\()|^\s*assert\s+\S/gm;
  for (const _ of joined.matchAll(assertRe)) {
    assertionCount += 1;
  }
  if (
    testCaseCount === 0 &&
    assertionCount > 0 &&
    [...touchedTestFiles].some(file =>
      /(?:^|\/)tests?\/check_[^/]+\.py$/i.test(file),
    )
  ) {
    testCaseCount = 1;
  }

  const hasNegativePathCheck =
    /\b(?:rejects|throws|toThrow|toBeRejected|assert\.throws|assert\.rejects|pytest\.raises|assertRaises(?:Regex|Regexp)?|assertWarns(?:Regex)?|AssertionError|ValueError|KeyError|TypeError|RuntimeError|SystemExit)\b|\berr\s*!=\s*nil\b|\bstatus\s*(?:===?|==|!=)\s*[45]\d\d\b|\b(?:invalid|malformed|unauthorized|forbidden|conflict|not_found|timeout|panic|rejected|failed)\b/i.test(
      joined,
    ) || sources.some(assertsValidationFailure);

  const findings: string[] = [];
  if (testCaseCount > 0 && assertionCount === 0) {
    findings.push(
      `Test diff defines ${testCaseCount} test case(s) with 0 assertions across ${Array.from(touchedTestFiles).join(', ')}.`,
    );
  } else if (testCaseCount >= 2 && assertionCount < testCaseCount) {
    findings.push(
      `Low assertion density in test diff: ${assertionCount} assertion(s) across ${testCaseCount} test case(s) (< 1.0/test).`,
    );
  }

  if (testCaseCount >= 2 && !hasNegativePathCheck) {
    findings.push(
      `Happy-path-only test diff across ${Array.from(touchedTestFiles).join(', ')}: add explicit error/boundary/negative-path assertions.`,
    );
  }

  return {
    passed: findings.length === 0,
    testFilesAddedOrEdited: touchedTestFiles.size,
    testCaseCount,
    assertionCount,
    hasNegativePathCheck,
    findings,
  };
}

function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
): string | null {
  const baseDir = dirname(fromFile);
  const rawTarget = normalize(resolve(baseDir, specifier));

  const tryPaths = [rawTarget];
  const ext = extname(rawTarget);
  if (ext === '.js' || ext === '.jsx') {
    const stem = rawTarget.slice(0, -ext.length);
    tryPaths.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mjs`, `${stem}.cjs`);
  } else if (ext === '.mjs') {
    const stem = rawTarget.slice(0, -ext.length);
    tryPaths.push(`${stem}.mts`, `${stem}.ts`);
  }
  if (!ext) {
    tryPaths.push(
      `${rawTarget}.ts`,
      `${rawTarget}.tsx`,
      `${rawTarget}.js`,
      `${rawTarget}.jsx`,
      `${rawTarget}.mjs`,
      join(rawTarget, 'index.ts'),
      join(rawTarget, 'index.tsx'),
      join(rawTarget, 'index.js'),
    );
  }

  for (const candidate of tryPaths) {
    if (knownFiles.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function canonicalCycleKey(cycle: readonly string[]): string {
  if (cycle.length <= 1) return cycle.join(' -> ');
  const ring = cycle.slice(0, -1);
  let bestIdx = 0;
  for (let i = 1; i < ring.length; i++) {
    if (ring[i]! < ring[bestIdx]!) {
      bestIdx = i;
    }
  }
  const rotated = [
    ...ring.slice(bestIdx),
    ...ring.slice(0, bestIdx),
    ring[bestIdx]!,
  ];
  return rotated.join(' -> ');
}

export function detectImportCycles(
  worktreePath: string,
  maxFiles = 600,
): ImportCycleCheckResult {
  if (!worktreePath || !existsSync(worktreePath)) {
    return {hasCycles: false, scannedFiles: 0, cycles: []};
  }

  const files: string[] = [];
  const walk = (dir: string): void => {
    if (files.length >= maxFiles) return;
    let entries;
    try {
      entries = readdirSync(dir, {encoding: 'utf8', withFileTypes: true});
    } catch {
      return;
    }
    for (const ent of entries) {
      if (files.length >= maxFiles) break;
      if (ent.isDirectory()) {
        if (!IGNORED_DIRS.has(ent.name)) {
          walk(join(dir, ent.name));
        }
      } else if (ent.isFile() && TS_JS_EXT_RE.test(ent.name)) {
        const full = normalize(join(dir, ent.name));
        try {
          if (statSync(full).size <= 512_000) {
            files.push(full);
          }
        } catch {
          // ignore transient file error
        }
      }
    }
  };
  walk(worktreePath);

  if (files.length === 0) {
    return {hasCycles: false, scannedFiles: 0, cycles: []};
  }

  const fileSet = new Set(files);
  const graph = new Map<string, string[]>();

  for (const file of files) {
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    // Strip block & line comments to avoid matching imports inside comments/strings heuristics
    const stripped = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

    const deps = new Set<string>();
    const stmtRe =
      /^\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/gm;
    for (const m of stripped.matchAll(stmtRe)) {
      if (m[1]) {
        const resolved = resolveRelativeImport(file, m[1], fileSet);
        if (resolved && resolved !== file) {
          deps.add(resolved);
        }
      }
    }
    const reqRe = /\brequire\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    for (const m of stripped.matchAll(reqRe)) {
      if (m[1]) {
        const resolved = resolveRelativeImport(file, m[1], fileSet);
        if (resolved && resolved !== file) {
          deps.add(resolved);
        }
      }
    }
    graph.set(file, Array.from(deps).sort());
  }

  const color = new Map<string, number>(); // 0/undef unvisited, 1 visiting, 2 done
  const stack: string[] = [];
  const seenCycleKeys = new Set<string>();
  const cycles: string[] = [];

  const dfs = (node: string): void => {
    if (cycles.length >= 10) return;
    color.set(node, 1);
    stack.push(node);

    for (const dep of graph.get(node) ?? []) {
      if (cycles.length >= 10) break;
      const depColor = color.get(dep) ?? 0;
      if (depColor === 1) {
        const idx = stack.indexOf(dep);
        if (idx >= 0) {
          const ring = [...stack.slice(idx), dep].map(f =>
            relative(worktreePath, f).replace(/\\/g, '/'),
          );
          const key = canonicalCycleKey(ring);
          if (!seenCycleKeys.has(key)) {
            seenCycleKeys.add(key);
            cycles.push(key);
          }
        }
      } else if (depColor === 0) {
        dfs(dep);
      }
    }

    stack.pop();
    color.set(node, 2);
  };

  for (const node of Array.from(graph.keys()).sort()) {
    if (cycles.length >= 10) break;
    if ((color.get(node) ?? 0) === 0) {
      dfs(node);
    }
  }

  return {
    hasCycles: cycles.length > 0,
    scannedFiles: files.length,
    cycles,
  };
}
