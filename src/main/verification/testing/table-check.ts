import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync} from 'node:fs';
import {isAbsolute, relative, resolve} from 'node:path';
import {ForgeError} from '../../../shared/errors.ts';
import {asRecord, reqString, reqEnum} from '../../../shared/validation.ts';
import type {
  TableCheck,
  TableMeasurement,
} from '../../../shared/quality-acceptance.ts';

const invalid = (reason: string): never => {
  throw new ForgeError('VALIDATION_ERROR', reason, 400);
};

function columnNames(names: unknown): string[] {
  if (
    !Array.isArray(names) ||
    !names.length ||
    names.length > 100 ||
    names.some(s => typeof s !== 'string' || !s.trim() || s.length > 128) ||
    new Set(names).size !== names.length
  )
    return invalid('List the distinct required column names.');
  return names;
}

function integer(value: string | undefined) {
  return value &&
    /^[+-]?\d+$/.test(value) &&
    Number.isSafeInteger(Number(value))
    ? Number(value)
    : NaN;
}

export function readTableCheck(value: unknown): TableCheck {
  const input = asRecord(value, 'tableCheck');
  const file = reqString(input, 'file', 512).replaceAll('\\', '/');
  if (
    !/\.tsv$/i.test(file) ||
    file
      .split('/')
      .some(
        p =>
          !p ||
          p.trim() !== p ||
          p.startsWith('.') ||
          /[<>:"|?*\p{Cc}]/u.test(p),
      )
  )
    return invalid('Select a relative TSV file in this workspace.');
  const operation = reqEnum(input, 'operation', [
    'rows',
    'nonempty',
    'sum',
    'columns',
    'rowSumMismatches',
  ] as const);
  const expected = input.expected;
  if (operation === 'columns')
    return {file, operation, expected: columnNames(expected)};
  if (operation === 'rowSumMismatches') {
    const addends = columnNames(input.addends);
    const column = reqString(input, 'column', 128);
    if (expected !== 0 || addends.includes(column))
      return invalid(
        'Compare separate columns with their total and require zero mismatches.',
      );
    return {file, operation, expected, addends, column};
  }
  if (
    typeof expected !== 'number' ||
    !Number.isSafeInteger(expected) ||
    (operation !== 'sum' && expected < 0)
  )
    return invalid('Expected a safe integer for the table check.');
  return operation === 'rows'
    ? {file, operation, expected}
    : {file, operation, expected, column: reqString(input, 'column', 128)};
}

export function measureTables(
  workspace: string,
  checks: readonly {criterionId: string; check: TableCheck}[],
): TableMeasurement[] {
  const byFile = new Map<string, (typeof checks)[number][]>();
  for (const item of checks) {
    const group = byFile.get(item.check.file) ?? [];
    group.push(item);
    byFile.set(item.check.file, group);
  }
  const results: TableMeasurement[] = [];
  let remaining = 32 * 1024 * 1024;
  for (const [file, group] of byFile) {
    try {
      const root = realpathSync.native(workspace);
      const path = resolve(root, file);
      const rel = relative(root, path);
      if (
        isAbsolute(rel) ||
        rel.startsWith('..') ||
        relative(path, realpathSync.native(path))
      )
        throw Error();
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > Math.min(remaining, 8 * 1024 * 1024))
        throw Error();
      const bytes = readFileSync(path);
      remaining -= bytes.length;
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const text = new TextDecoder('utf-8', {fatal: true})
        .decode(bytes)
        .replace(/\r?\n$/, '');
      if (!text || text.includes('\0') || /\r(?!\n)/.test(text)) throw Error();
      const [header, ...rows] = text.split(/\r?\n/, 250002);
      if (rows.length > 250000) throw Error();
      const columns = header!.split('\t', 257);
      if (
        columns.length > 256 ||
        header!.length > 8192 ||
        columns.some(s => !s.trim() || s.length > 128) ||
        new Set(columns).size !== columns.length ||
        !rows.length
      )
        throw Error();
      const fields = group.map(({check}) =>
        'column' in check ? columns.indexOf(check.column) : -1,
      );
      const addends = group.map(({check}) =>
        check.operation === 'rowSumMismatches'
          ? check.addends.map(k => columns.indexOf(k))
          : [],
      );
      const totals = group.map(() => 0);
      const mismatches = group.map((): number[] => []);
      for (const [index, row] of rows.entries()) {
        const cells = row.split('\t', columns.length + 1);
        if (cells.length !== columns.length || !row) throw Error();
        group.forEach(({check}, i) => {
          if (!('column' in check)) return;
          const value = cells[fields[i]!]?.trim();
          if (value === undefined) {
            totals[i] = NaN;
            return;
          }
          if (check.operation === 'nonempty') {
            totals[i] = totals[i]! + Number(!!value);
          } else if (check.operation === 'sum') {
            const n = totals[i]! + integer(value);
            totals[i] = Number.isSafeInteger(n) ? n : NaN;
          } else {
            const target = integer(value);
            let sum = 0;
            for (const field of addends[i]!) {
              sum += integer(cells[field]?.trim());
              if (!Number.isSafeInteger(sum)) break;
            }
            if (!Number.isSafeInteger(sum) || !Number.isSafeInteger(target)) {
              totals[i] = NaN;
            } else if (sum !== target) {
              totals[i] = totals[i]! + 1;
              if (mismatches[i]!.length < 3) mismatches[i]!.push(index + 2);
            }
          }
        });
      }
      group.forEach(({criterionId, check}, i) => {
        const missingColumns =
          check.operation === 'columns'
            ? check.expected.filter(name => !columns.includes(name))
            : undefined;
        const actual =
          check.operation === 'columns'
            ? columns
            : check.operation === 'rows'
              ? rows.length
              : totals[i]!;
        const decision = missingColumns
          ? missingColumns.length
            ? 'FAIL'
            : 'PASS'
          : !Number.isFinite(actual)
            ? 'BLOCKED'
            : actual === check.expected
              ? 'PASS'
              : 'FAIL';
        results.push({
          criterionId,
          check,
          decision,
          actual: decision === 'BLOCKED' ? null : actual,
          missingColumns,
          mismatchedLines: mismatches[i]!.length ? mismatches[i] : undefined,
          rows: rows.length,
          sha256,
        });
      });
    } catch {
      for (const {criterionId, check} of group)
        results.push({criterionId, check, decision: 'BLOCKED', actual: null});
    }
  }
  return results;
}
export function previewMeasurements(workspace: string, input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 100)
    return invalid('Provide 1–100 table checks.');
  const ids = new Set<string>();
  const checks = input.map(raw => {
    const criterionId = reqString(asRecord(raw, 'tableCheck'), 'id', 64);
    if (!/^AC-[A-Za-z0-9][\w.-]*$/.test(criterionId) || ids.has(criterionId))
      return invalid('Each check needs a distinct AC- identifier.');
    ids.add(criterionId);
    return {criterionId, check: readTableCheck(raw)};
  });
  const measurements = measureTables(workspace, checks);
  return {
    mode: 'measure',
    admissibleForSignoff: false,
    ok: measurements.every(item => item.decision === 'PASS'),
    measurements,
  };
}
