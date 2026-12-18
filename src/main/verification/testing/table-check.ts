import {createHash} from 'node:crypto';
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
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

function columnNames(names: unknown): readonly string[] {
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

function readQuery(input: Record<string, unknown>) {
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
  if (operation === 'columns') return {file, operation};
  if (operation === 'rows') return {file, operation};
  const column = reqString(input, 'column', 128);
  if (operation !== 'rowSumMismatches') return {file, operation, column};
  const addends = columnNames(input.addends);
  if (addends.includes(column))
    return invalid('Compare separate columns with their total.');
  return {file, operation, addends, column};
}

type TableQuery = ReturnType<typeof readQuery>;

export function readTableCheck(value: unknown): TableCheck {
  const input = asRecord(value, 'tableCheck');
  const query = readQuery(input);
  const expected = input.expected;
  if (query.operation === 'columns')
    return {
      file: query.file,
      operation: query.operation,
      expected: columnNames(expected),
    };
  if (query.operation === 'rowSumMismatches') {
    if (expected !== 0) return invalid('Require zero mismatches for row sums.');
    return {...query, expected};
  }
  if (
    typeof expected !== 'number' ||
    !Number.isSafeInteger(expected) ||
    (query.operation !== 'sum' && expected < 0)
  )
    return invalid('Expected a safe integer for the table check.');
  return {...query, expected};
}

function* tableRecords(text: string) {
  let cursor = 0;
  let line = 1;
  while (cursor < text.length) {
    const firstLine = line;
    if (text[cursor] === '\n' || text[cursor] === '\r') throw Error();
    const cells: string[] = [];
    for (;;) {
      if (cells.length === 256) throw Error();
      if (text[cursor] === '"') {
        const start = ++cursor;
        for (;;) {
          if (cursor >= text.length) throw Error();
          if (text[cursor] === '"') {
            if (text[cursor + 1] !== '"') break;
            cursor++;
          } else if (text[cursor] === '\n') line++;
          cursor++;
        }
        cells.push(text.slice(start, cursor).replaceAll('""', '"'));
        cursor++;
      } else {
        const start = cursor;
        while (
          cursor < text.length &&
          text[cursor] !== '\t' &&
          text[cursor] !== '\r' &&
          text[cursor] !== '\n'
        ) {
          if (text[cursor] === '"') throw Error();
          cursor++;
        }
        cells.push(text.slice(start, cursor));
      }
      if (text[cursor] !== '\t') break;
      cursor++;
    }
    if (cursor < text.length) {
      if (text[cursor] === '\r') cursor++;
      if (text[cursor] !== '\n') throw Error();
      cursor++;
      line++;
    }
    yield {cells, firstLine};
  }
}

function readTableBytes(workspace: string, file: string, remaining: number) {
  const root = realpathSync.native(workspace);
  const path = resolve(root, file);
  const rel = relative(root, path);
  if (
    isAbsolute(rel) ||
    rel.startsWith('..') ||
    relative(path, realpathSync.native(path))
  )
    throw Error();
  const original = lstatSync(path);
  if (
    !original.isFile() ||
    original.nlink !== 1 ||
    original.size > Math.min(remaining, 8 * 1024 * 1024)
  )
    throw Error();
  const fd = openSync(path, 'r');
  try {
    const opened = fstatSync(fd);
    if (
      opened.dev !== original.dev ||
      opened.ino !== original.ino ||
      opened.nlink !== 1 ||
      opened.size !== original.size
    )
      throw Error();
    const bytes = readFileSync(fd);
    if (bytes.length !== original.size) throw Error();
    return bytes;
  } finally {
    closeSync(fd);
  }
}

type Reading<T> = Omit<
  TableMeasurement,
  'check' | 'decision' | 'missingColumns'
> & {readonly check: T};

function readTables<T extends TableQuery>(
  workspace: string,
  checks: readonly {criterionId: string; check: T}[],
): Reading<T>[] {
  const byFile = new Map<string, (typeof checks)[number][]>();
  for (const item of checks) {
    const group = byFile.get(item.check.file) ?? [];
    group.push(item);
    byFile.set(item.check.file, group);
  }
  const results: Reading<T>[] = [];
  let remaining = 32 * 1024 * 1024;
  for (const [file, group] of byFile) {
    try {
      const bytes = readTableBytes(workspace, file, remaining);
      remaining -= bytes.length;
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
      if (!text || text.includes('\0') || /\r(?!\n)/.test(text)) throw Error();
      const records = tableRecords(text);
      const header = records.next();
      if (header.done) throw Error();
      const columns = header.value.cells;
      if (
        columns.join('\t').length > 8192 ||
        columns.some(s => !s.trim() || s.length > 128 || /[\r\n\t]/.test(s)) ||
        new Set(columns).size !== columns.length
      )
        throw Error();
      const fields = group.map(({check}) =>
        check.column === undefined ? -1 : columns.indexOf(check.column),
      );
      const addends = group.map(({check}) =>
        check.operation === 'rowSumMismatches'
          ? check.addends.map(k => columns.indexOf(k))
          : [],
      );
      let rows = 0;
      const totals = group.map(() => 0);
      const mismatches = group.map((): number[] => []);
      for (const {cells, firstLine} of records) {
        rows++;
        if (rows > 250000 || cells.length !== columns.length) throw Error();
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
              if (mismatches[i]!.length < 3) mismatches[i]!.push(firstLine);
            }
          }
        });
      }
      group.forEach(({criterionId, check}, i) => {
        const actual =
          check.operation === 'columns'
            ? columns
            : check.operation === 'rows'
              ? rows
              : totals[i]!;
        const available =
          check.operation === 'columns' ||
          check.operation === 'rows' ||
          (fields[i] !== -1 &&
            addends[i]!.every(n => n >= 0) &&
            Number.isFinite(actual));
        results.push({
          criterionId,
          check,
          actual: available ? actual : null,
          mismatchedLines: mismatches[i]!.length ? mismatches[i] : undefined,
          rows,
          sha256,
        });
      });
    } catch {
      for (const {criterionId, check} of group)
        results.push({criterionId, check, actual: null});
    }
  }
  return results;
}

function compare(measurement: Reading<TableCheck>): TableMeasurement {
  const {actual, check} = measurement;
  if (actual === null || !measurement.rows)
    return {...measurement, actual: null, decision: 'BLOCKED'};
  if (check.operation === 'columns' && typeof actual !== 'number') {
    const missingColumns = check.expected.filter(
      name => !actual.includes(name),
    );
    return {
      ...measurement,
      missingColumns,
      decision: missingColumns.length ? 'FAIL' : 'PASS',
    };
  }
  return {
    ...measurement,
    decision: actual === check.expected ? 'PASS' : 'FAIL',
  };
}

export function measureTables(
  workspace: string,
  checks: readonly {criterionId: string; check: TableCheck}[],
): TableMeasurement[] {
  return readTables(workspace, checks).map(compare);
}

export function previewMeasurements(workspace: string, input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 100)
    return invalid('Provide 1–100 table checks.');
  const ids = new Set<string>();
  const checks = input.map((raw, index) => {
    const request = asRecord(raw, 'tableCheck');
    const label = request.id;
    const criterionId =
      typeof label === 'string' &&
      /^AC-[A-Za-z0-9][\w.-]{0,60}$/.test(label) &&
      !ids.has(label)
        ? label
        : 'preview-' + (index + 1);
    ids.add(criterionId);
    return {
      criterionId,
      check:
        request.expected === undefined
          ? readQuery(request)
          : readTableCheck(request),
    };
  });
  const measurements = readTables<TableCheck | TableQuery>(
    workspace,
    checks,
  ).map(item => {
    if ('expected' in item.check) return compare({...item, check: item.check});
    return {...item, decision: item.actual === null ? 'BLOCKED' : 'OBSERVED'};
  });
  return {
    mode: 'measure',
    admissibleForSignoff: false,
    ok: measurements.every(
      item => item.decision === 'PASS' || item.decision === 'OBSERVED',
    ),
    measurements,
  };
}
