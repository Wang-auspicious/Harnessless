import type {
  TestCaseResult,
  TestDefect,
  TestPlan,
  TestRunReport,
  BrowserDiagnostics,
} from '../../../shared/testing-types.ts';

type Json = Record<string, unknown>;
function object(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : {};
}
function rows(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(object) : [];
}
function percentage(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 100
    ? value
    : null;
}

function hasTestSyntaxError(log: string, files: readonly string[]): boolean {
  const lines = log
    .replaceAll('\\', '/')
    .split(/\r?\n/)
    .filter(line => line.trim());
  return lines.some((line, index) => {
    if (!/\b(?:SyntaxError|IndentationError)\b/.test(line)) return false;
    const snippet = lines.slice(Math.max(0, index - 6), index).join('\n');
    return files.some(
      file =>
        snippet.includes(`${file}:`) || snippet.includes(`${file}", line `),
    );
  });
}

export function parseTestResult(
  plan: TestPlan,
  data: unknown,
  coverageData?: unknown,
  screenshot?: (name: unknown, body: unknown) => void,
) {
  const report = object(data);
  const {framework} = plan;
  const cases: TestCaseResult[] = [];
  const consoleErrors: string[] = [];
  const networkErrors: string[] = [];
  let browserDiagnostics: BrowserDiagnostics | undefined;
  const add = (name: unknown, status: unknown, filename: unknown) => {
    const path =
      typeof filename === 'string' ? filename.replaceAll('\\', '/') : '';
    const file = plan.files.find(
      candidate => path === candidate || path.endsWith(`/${candidate}`),
    );
    if (!file)
      throw new Error('Test report contains a case outside the approved suite');
    if (typeof name !== 'string' || !name || cases.length >= 2_000)
      throw new Error('Invalid or oversized test case report');
    switch (status) {
      case 'passed':
      case 'failed':
      case 'skipped':
        cases.push({name, file, status});
        break;
      case 'pending':
      case 'todo':
      case 'disabled':
        cases.push({name, file, status: 'skipped'});
        break;
      default:
        throw new Error('Unrecognized test status');
    }
  };
  if (framework === 'pytest') {
    for (const item of rows(report['tests'])) {
      const outcome = item['outcome'];
      add(
        item['nodeid'],
        outcome === 'xfailed'
          ? 'skipped'
          : outcome === 'error' || outcome === 'xpassed'
            ? 'failed'
            : outcome,
        typeof item['nodeid'] === 'string'
          ? item['nodeid'].split('::')[0]
          : null,
      );
    }
  } else if (framework === 'node') {
    for (const item of rows(report['cases']))
      add(item['name'], item['status'], item['file']);
  } else if (framework === 'playwright') {
    if (rows(report['errors']).length)
      throw new Error('Playwright reported runner errors');
    const root = object(report['config'])['rootDir'];
    const visit = (suite: Json) => {
      for (const spec of rows(suite['specs'])) {
        for (const test of rows(spec['tests'])) {
          const outcome = test['status'];
          const attempts = rows(test['results']);
          const finalRun = attempts.at(-1);
          for (const attempt of attempts) {
            for (const attachment of rows(attempt['attachments'])) {
              const body = attachment['body'];
              if (
                attempt === finalRun &&
                attachment['contentType'] === 'image/png' &&
                body !== undefined
              )
                screenshot?.(attachment['name'], body);
              if (
                attachment['name'] !== 'harnessless-browser-diagnostics' ||
                attachment['contentType'] !== 'application/json' ||
                typeof body !== 'string' ||
                body.length > 16_384
              )
                continue;
              try {
                const data = object(
                  JSON.parse(Buffer.from(body, 'base64').toString('utf8')),
                );
                for (const [key, target] of [
                  ['consoleErrors', consoleErrors],
                  ['networkErrors', networkErrors],
                ] as const) {
                  const items = data[key];
                  if (Array.isArray(items))
                    target.push(
                      ...items
                        .filter(
                          (item): item is string => typeof item === 'string',
                        )
                        .slice(0, 40 - target.length)
                        .map(item => item.slice(0, 300)),
                    );
                }
                browserDiagnostics = {consoleErrors, networkErrors};
              } catch {
                // Browser diagnostics are supplementary; test assertions determine pass/fail.
              }
            }
          }
          add(
            spec['title'],
            outcome === 'skipped'
              ? 'skipped'
              : outcome === 'expected' && finalRun?.['status'] === 'passed'
                ? 'passed'
                : 'failed',
            `${typeof root === 'string' ? root : ''}/${String(spec['file'] ?? suite['file'] ?? '')}`,
          );
        }
      }
      for (const child of rows(suite['suites'])) visit(child);
    };
    for (const suite of rows(report['suites'])) visit(suite);
  } else {
    for (const suite of rows(report['testResults'])) {
      for (const test of rows(suite['assertionResults']))
        add(test['fullName'], test['status'], suite['name']);
    }
  }
  const coverage = object(coverageData);
  const pythonTotals = {
    covered_lines: 0,
    num_statements: 0,
    covered_branches: 0,
    num_branches: 0,
  };
  for (const [file, data] of Object.entries(object(coverage['files']))) {
    if (
      /(?:^|[\\/])(?:test|tests|__tests__|e2e)(?:[\\/]|$)|(?:^|[\\/])test_[^\\/]+\.py$/i.test(
        file,
      )
    )
      continue;
    const summary = object(object(data)['summary']);
    for (const key of Object.keys(pythonTotals) as Array<
      keyof typeof pythonTotals
    >) {
      const count = summary[key];
      if (Number.isInteger(count) && Number(count) >= 0)
        pythonTotals[key] += Number(count);
    }
  }
  const total = object(coverage['total']);
  const ratio = (covered: unknown, count: unknown) =>
    typeof covered === 'number' && typeof count === 'number' && count > 0
      ? percentage((100 * covered) / count)
      : null;
  return {
    cases,
    ...(browserDiagnostics ? {browserDiagnostics} : {}),
    coverage: {
      lines:
        percentage(object(total['lines'])['pct']) ??
        ratio(coverage['coveredLineCount'], coverage['totalLineCount']) ??
        (framework === 'pytest'
          ? ratio(pythonTotals.covered_lines, pythonTotals.num_statements)
          : null),
      branches:
        percentage(object(total['branches'])['pct']) ??
        ratio(coverage['coveredBranchCount'], coverage['totalBranchCount']) ??
        (framework === 'pytest'
          ? ratio(pythonTotals.covered_branches, pythonTotals.num_branches)
          : null),
    },
  };
}

export function isCompleteTestPass(report: TestRunReport) {
  return (
    report.passed &&
    report.decision === 'PASS' &&
    report.exitCode === 0 &&
    !report.timedOut &&
    report.cases.length > 0 &&
    report.cases.every(test => test.status === 'passed') &&
    Object.values(report.acceptance).every(status => status === 'passed')
  );
}

export function decideTestGate(input: {
  readonly plan: TestPlan;
  readonly cases: readonly TestCaseResult[];
  readonly coverage: {
    readonly lines: number | null;
    readonly branches: number | null;
  };
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly log: string;
  readonly reportError?: string;
}) {
  const {plan, cases, coverage, exitCode, timedOut, log, reportError} = input;
  const acceptance = Object.fromEntries(
    Object.entries(plan.acceptanceCases).map(([id, name]) => {
      const matches = cases.filter(test => test.name === name);
      return [
        id,
        matches.length === 0
          ? 'not_run'
          : matches.some(t => t.status === 'failed')
            ? 'failed'
            : matches.some(t => t.status === 'skipped')
              ? 'skipped'
              : 'passed',
      ] as const;
    }),
  );
  const failed = cases.some(t => t.status === 'failed');
  const skipped = cases.some(t => t.status === 'skipped');
  let defect: TestDefect | null = null;
  if (
    timedOut ||
    exitCode === null ||
    /no module named (?:pytest|coverage)|cannot find (?:module|package) |browserType\.launch: Executable doesn't exist/i.test(
      log,
    )
  ) {
    defect = {
      category: 'ENVIRONMENT_ERROR',
      route: 'review',
      summary: reportError ?? 'Test environment or process failed.',
    };
  } else if (
    (exitCode !== 0 || !cases.length) &&
    hasTestSyntaxError(log, plan.files)
  ) {
    defect = {
      category: 'TEST_BUG',
      route: 'testing',
      summary: 'Test collection reported a syntax error in an owned test file.',
    };
  } else if (
    reportError ||
    !cases.length ||
    plan.files.some(file => !cases.some(test => test.file === file)) ||
    (skipped && !failed)
  ) {
    defect = {
      category: 'UNKNOWN',
      route: 'review',
      summary:
        reportError ?? 'Required tests were skipped or none were collected.',
    };
  } else if (exitCode !== 0 || failed) {
    // An assertion failure alone cannot distinguish a bad expectation from a production defect.
    defect = {
      category: 'UNKNOWN',
      route: 'review',
      observedCaseFailure: failed,
      summary: skipped
        ? 'Required tests failed and other cases were skipped. Diagnose the failure first, then rerun the complete suite.'
        : 'Required tests failed. Review assertion expectations against the frozen specification.',
    };
  } else if (Object.values(acceptance).some(status => status !== 'passed')) {
    defect = {
      category: 'COVERAGE_GAP',
      route: 'testing',
      summary: 'A mapped acceptance criterion has no passing case.',
    };
  } else if (
    [
      [plan.minLineCoverage, coverage.lines],
      [plan.minBranchCoverage, coverage.branches],
    ].some(
      ([min, actual]) =>
        typeof min === 'number' && (typeof actual !== 'number' || actual < min),
    )
  ) {
    defect = {
      category: 'COVERAGE_GAP',
      route: 'testing',
      summary: 'Required line or branch coverage has not been demonstrated.',
    };
  }
  const decision = !defect
    ? 'PASS'
    : exitCode === null
      ? 'NOT_RUN'
      : defect.category === 'ENVIRONMENT_ERROR'
        ? 'BLOCKED'
        : skipped && !failed
          ? 'SKIPPED'
          : defect.route === 'review'
            ? 'REVIEW_REQUIRED'
            : 'FAIL';
  return {passed: defect === null, defect, acceptance, decision} as const;
}
