import {existsSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {basename, join, relative} from 'node:path';
import type {SessionPlanTaskItem} from '../../../shared/session-plan-types.ts';
import {measureTables} from './table-check.ts';
import type {TableCheck} from '../../../shared/quality-acceptance.ts';

export interface MatrixMismatch {
  file: string;
  line: number;
  otherLine?: number;
  expected: number;
  actual: number;
  requirement?: string;
}
export function matrixMismatches(
  workspace: string,
  change: string,
  tasks: readonly SessionPlanTaskItem[],
) {
  const document = 'docs/changes/' + change + '/test.md';
  const path = join(workspace, document);
  if (!existsSync(path)) return [];
  const root = realpathSync(workspace);
  if (
    relative(join(root, document), realpathSync(path)) ||
    statSync(path).size > 512 * 1024
  )
    return [];
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  const problems: MatrixMismatch[] = [];
  const known = new Map<string, Set<string>>();
  for (const task of tasks) {
    if (!task.markdown) continue;
    for (const m of task.markdown.matchAll(/\x60([^\x60\r\n]*\.tsv)\x60/g)) {
      const file = m[1]!.replaceAll('\\', '/');
      if (
        !file.includes('/') ||
        file
          .split('/')
          .some(part => !part || part.startsWith('.') || part.includes(':'))
      )
        continue;
      const name = basename(file);
      const files = known.get(name) ?? new Set<string>();
      files.add(file);
      known.set(name, files);
    }
  }
  const jobs: {
    criterionId: string;
    check: TableCheck;
    line: number;
    requirement: string;
  }[] = [];
  const totals = new Map<string, {line: number; total: number}>();
  for (const [index, line] of lines.entries()) {
    if (!line.trim().startsWith('|')) continue;
    const req = line.match(/\bREQ-[\w-]+/i)?.[0];
    const parts = line.split('|');
    const assertion = parts.at(-2)?.trim() ?? '';
    if (!req) continue;
    const names = [
      ...line.matchAll(/\x60(?:[^\x60]*?\/)?([\w.-]+\.tsv)\x60/g),
    ].map(m => m[1]!);
    for (const name of new Set(names)) {
      const stem = name.slice(0, -4);
      const local = assertion.split('\x60').findIndex(s => s.endsWith(name));
      const text =
        local >= 0
          ? assertion.split('\x60')[local + 1]?.trim()
          : names.length === 1
            ? assertion
            : '';
      const count = text?.match(
        /^(?:[\p{L}_]{0,10}\s+)?(\d+)\s*(?:行|条|rows?\b)/iu,
      );
      const files = known.get(name);
      const [file] = files ?? [];
      if (count) {
        const expected = Number(count[1]);
        if (files?.size === 1 && file)
          jobs.push({
            criterionId: req + ':' + name,
            line: index + 1,
            requirement: req,
            check: {operation: 'rows', expected, file},
          });
        for (const [j, other] of lines.entries()) {
          if (!/^\s*\|\s*\d+\s*\|/.test(other)) continue;
          for (const m of other.matchAll(/"([\w.-]+)"\s*:\s*(\d+)/g)) {
            if (m[1] === stem && Number(m[2]) !== expected)
              problems.push({
                file: name,
                line: index + 1,
                otherLine: j + 1,
                expected,
                actual: Number(m[2]),
                requirement: req,
              });
          }
        }
      }
      const nonempty = assertion.match(
        /\x60(\w+)\s*!=\s*""\x60[^；;]*[；;]\s*(?:匹配|非空)\s*(\d+)\s*(?:条|行|张)/u,
      );
      if (names.length === 1 && file && files?.size === 1 && nonempty)
        jobs.push({
          criterionId: req + ':filled:' + name,
          line: index + 1,
          requirement: req,
          check: {
            operation: 'nonempty',
            expected: Number(nonempty[2]),
            column: nonempty[1]!,
            file,
          },
        });
    }
    for (const m of assertion.matchAll(
      /\x60([^/\x60]+\.json)\x60[^；;]*?(\d+)\/(\d+)/g,
    ))
      if (m[2] === m[3])
        totals.set(m[1]!, {line: index + 1, total: Number(m[2])});
  }
  for (const [i, line] of lines.entries())
    for (const [name, entry] of totals) {
      if (!line.includes(name) || !line.includes('summary.total')) continue;
      const count = line.match(/summary\.total\x60?\s*==\s*(\d+)/);
      if (count && Number(count[1]) !== entry.total)
        problems.push({
          file: name,
          line: entry.line,
          otherLine: i + 1,
          expected: entry.total,
          actual: Number(count[1]),
        });
    }
  const findings = measureTables(root, jobs.slice(0, 100));
  for (const m of findings) {
    const job = jobs.find(j => j.criterionId === m.criterionId);
    if (
      job &&
      m.decision === 'FAIL' &&
      typeof m.actual === 'number' &&
      typeof m.check.expected === 'number'
    ) {
      problems.push({
        file: basename(m.check.file),
        line: job.line,
        expected: m.check.expected,
        actual: m.actual,
        requirement: job.requirement,
      });
    }
  }
  return problems;
}
export function describeMismatch(m: MatrixMismatch) {
  return (
    'test.md 第 ' +
    m.line +
    ' 行要求 ' +
    m.file +
    ' 为 ' +
    m.expected +
    '，' +
    (m.otherLine ? '第 ' + m.otherLine + ' 行却写了 ' : '文件实测 ') +
    m.actual +
    '。'
  );
}
