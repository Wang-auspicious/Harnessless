import {lstatSync, readFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {atomicWriteFileSync} from '../persistence/atomic-file-write.ts';
import {sha256Text} from '../core/canonical-json.ts';
import type {ISandboxProcessRunner} from '../verification/sandbox/contracts.ts';
import {readLocalSource} from './local-task-plan.ts';

export async function checkLocalSources(
  runner: ISandboxProcessRunner,
  cwd: string,
  files: readonly string[],
) {
  const start = Date.now();
  const checked: string[] = [];
  const errors: string[] = [];
  for (const file of files) {
    try {
      const content = readFileSync(join(cwd, file), 'utf8');
      if (
        !content.trim() ||
        content.includes('\u0000') ||
        /^(?:<<<<<<< |=======|>>>>>>> )/m.test(content)
      )
        throw Error('Empty file or unresolved merge conflict.');
      const python = /\.py$/i.test(file);
      if (python || /\.(?:[cm]?js|ts)$/i.test(file)) {
        const result = await runner.run({
          cwd,
          executable: python
            ? process.platform === 'win32'
              ? 'python'
              : 'python3'
            : 'node',
          args: python
            ? [
                '-I',
                '-S',
                '-c',
                'import ast,sys; ast.parse(open(sys.argv[1],encoding="utf-8-sig").read(),sys.argv[1])',
                file,
              ]
            : ['--check', './' + file],
          timeoutMs: 15_000,
        });
        if (result.timedOut || result.exitCode !== 0)
          throw Error(
            (result.stderr || result.stdout || 'Syntax check failed.').slice(
              0,
              1200,
            ),
          );
        checked.push(file + ' (syntax)');
      } else if (/\.json$/i.test(file)) {
        JSON.parse(content);
        checked.push(file + ' (JSON)');
      } else checked.push(file + ' (text integrity only)');
    } catch (error) {
      errors.push(file + ': ' + String(error));
    }
  }
  return {
    exitCode: errors.length ? 1 : 0,
    stdout: checked.join('\n'),
    stderr: errors.join('\n'),
    timedOut: false,
    durationMs: Date.now() - start,
  };
}

export function publishLocalSources(
  workspace: string,
  original: ReadonlyMap<string, string | null>,
  changes: ReadonlyMap<string, string>,
) {
  const installed: string[] = [];
  const modes = new Map<string, number>();
  const checkOriginal = (file: string) => {
    if (
      !original.has(file) ||
      readLocalSource(workspace, file) !== original.get(file)
    )
      throw Error(
        'Local source changed. Retain the isolated candidate and refresh ' +
          file,
      );
  };
  for (const file of original.keys()) checkOriginal(file);
  try {
    for (const [file, content] of changes) {
      checkOriginal(file);
      const path = join(workspace, file);
      const mode =
        (lstatSync(path, {throwIfNoEntry: false})?.mode ?? 0o644) & 0o777;
      modes.set(file, mode);
      atomicWriteFileSync(path, content, {mode});
      installed.push(file);
    }
    return Object.fromEntries(
      [...original.keys()].map(file => {
        const content = readLocalSource(workspace, file);
        if (
          content === null ||
          content !== (changes.get(file) ?? original.get(file))
        )
          throw Error('Missing or changed task output: ' + file);
        return [file, sha256Text(content)];
      }),
    );
  } catch (error) {
    const failures: unknown[] = [error];
    for (const file of installed.reverse()) {
      try {
        if (readLocalSource(workspace, file) !== changes.get(file)) continue;
        const path = join(workspace, file);
        const before = original.get(file);
        if (before === null) unlinkSync(path);
        else if (before !== undefined)
          atomicWriteFileSync(path, before, {mode: modes.get(file)});
      } catch (rollback) {
        failures.push(rollback);
      }
    }
    if (failures.length > 1)
      throw new AggregateError(
        failures,
        'Could not restore every local source.',
      );
    throw error;
  }
}
