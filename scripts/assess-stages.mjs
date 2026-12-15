import console from 'node:console';
import process from 'node:process';
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, readdirSync} from 'node:fs';
import {basename, join} from 'node:path';
import {previewMeasurements} from '../src/main/verification/testing/table-check.ts';
import {parseArgs} from 'node:util';

const {positionals, values} = parseArgs({
  allowPositionals: true,
  options: {
    workspace: {type: 'string'},
    checks: {type: 'string'},
    strict: {type: 'boolean'},
    json: {type: 'boolean'},
  },
});

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw Error('Expected a non-negative count.');
  return value;
}

function external(report) {
  const {pass_at_1: tests, dsr, api_coverage: api} = report;
  if (typeof dsr?.success !== 'boolean' || !Number.isInteger(report.exit_code))
    throw Error('Missing service or process status.');
  const total = count(tests.total);
  const passed = count(tests.passed);
  if (
    total !==
    passed + count(tests.failed) + count(tests.errors) + count(tests.skipped)
  )
    throw Error('Case counts do not add up.');
  const routes = count(api.total_apis);
  const implemented = count(api.implemented_apis);
  if (implemented > routes)
    throw Error('More implemented routes than planned routes.');
  return {
    project: report.repo_name,
    exitCode: report.exit_code,
    stages: [
      {stage: 'startup', decision: dsr.success ? 'PASS' : 'BLOCKED'},
      {
        stage: 'api',
        decision: !routes
          ? 'NOT_RUN'
          : implemented === routes
            ? 'PASS'
            : 'FAIL',
        passed: implemented,
        total: routes,
      },
      {
        stage: 'behavior',
        decision: !total
          ? 'NOT_RUN'
          : tests.errors
            ? 'BLOCKED'
            : tests.failed
              ? 'FAIL'
              : tests.skipped
                ? 'NOT_RUN'
                : 'PASS',
        passed,
        total,
        failed: tests.failed,
        errors: tests.errors,
        skipped: tests.skipped,
      },
    ],
  };
}

function normalize(input) {
  const card = input.card ?? input;
  if (!Array.isArray(card.stages)) {
    if (typeof input.repo_name !== 'string' || !input.repo_name)
      throw Error(
        'Expected an acceptance card or a service evaluation report.',
      );
    return external(input);
  }
  if (!card.runId || !card.stages.length) throw Error('Empty acceptance run.');
  const stages = card.stages.map(item => {
    if (
      !['module', 'integration', 'review', 'system'].includes(item.stage) ||
      !['PASS', 'FAIL', 'BLOCKED', 'REVIEW_REQUIRED', 'NOT_RUN'].includes(
        item.decision,
      ) ||
      !Array.isArray(item.findings)
    )
      throw Error('Invalid stage record.');
    if (!item.evidenceId && item.decision !== 'NOT_RUN')
      throw Error('Missing stage evidence.');
    const verified = item.findings.filter(
      f =>
        f.verification?.evidenceId === item.evidenceId && f.verification?.note,
    ).length;
    const open = item.findings.length - verified;
    if (open && item.decision === 'PASS')
      throw Error('Stage with unresolved findings claims to pass.');
    return {
      stage: item.stage,
      suite: item.suite,
      decision: item.decision,
      evidenceId: item.evidenceId,
      open,
      verified,
    };
  });
  return {
    project: card.project,
    runId: card.runId,
    status: card.status,
    stages,
  };
}

if (values.checks || values.workspace) {
  if (!values.workspace || !values.checks || positionals.length)
    throw Error(
      'Use --workspace <path> --checks <JSON file> together, without report paths.',
    );
  const result = previewMeasurements(
    values.workspace,
    JSON.parse(readFileSync(values.checks, 'utf8').replace(/^\uFEFF/, '')),
  );
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else
    console.table(
      result.measurements.map(m => ({
        id: m.criterionId,
        decision: m.decision,
        expected: m.check.expected,
        actual: m.actual,
        rows: m.rows,
      })),
    );
  if (values.strict && !result.ok) process.exitCode = 1;
} else {
  const files = positionals.flatMap(p =>
    lstatSync(p).isDirectory()
      ? readdirSync(p)
          .filter(s => s.endsWith('.json'))
          .sort()
          .map(s => join(p, s))
      : [p],
  );
  if (!files.length)
    throw Error(
      'Usage: npm run assess:stages -- [--json] [--strict] <file or directory> ...',
    );
  const rows = [];
  const seen = new Set();
  for (const file of files) {
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size > 16 * 1024 * 1024)
        throw Error('Expected a regular JSON file of at most 16 MiB.');
      const bytes = readFileSync(file);
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (seen.has(digest)) throw Error('Duplicate input.');
      seen.add(digest);
      const data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
      const entries = Array.isArray(data.cards) ? data.cards : [data];
      if (!entries.length) throw Error('No cards.');
      for (const item of entries)
        rows.push({file: basename(file), sha256: digest, ...normalize(item)});
    } catch (e) {
      throw Error(basename(file) + ': ' + e.message, {cause: e});
    }
  }

  const totals = {};
  for (const row of rows)
    for (const s of row.stages) {
      const bucket = (totals[s.stage] ??= {
        PASS: 0,
        FAIL: 0,
        BLOCKED: 0,
        NOT_RUN: 0,
        REVIEW_REQUIRED: 0,
      });
      bucket[s.decision]++;
    }
  const missing = rows.filter(r => r.stages.some(s => s.decision !== 'PASS'));
  const zeroExit = missing.filter(r => r.exitCode === 0).length;
  const summary = {
    records: rows.length,
    totals,
    zeroExitWithIncompleteStages: zeroExit,
  };
  if (values.json) console.log(JSON.stringify({summary, rows}, null, 2));
  else {
    console.table(totals);
    console.log(
      rows.length +
        ' records, ' +
        zeroExit +
        ' exited 0 with failed or unevidenced stages.',
    );
    for (const row of rows)
      console.log(
        row.file,
        row.stages
          .map(s =>
            [
              s.suite ?? s.stage,
              s.decision,
              s.total !== undefined ? s.passed + '/' + s.total : '',
              s.open ? s.open + ' open' : '',
              s.verified ? s.verified + ' verified' : '',
            ]
              .filter(Boolean)
              .join(' '),
          )
          .join(' | '),
      );
  }
  if (
    values.strict &&
    (missing.length ||
      rows.some(r =>
        r.exitCode !== undefined ? r.exitCode !== 0 : r.status !== 'APPROVED',
      ))
  )
    process.exitCode = 1;
}
