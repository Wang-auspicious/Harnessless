import {createHash} from 'node:crypto';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';
import {
  existsSync,
  lstatSync,
  readFileSync,
  unlinkSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, posix} from 'node:path';
import {parseCommandChain} from '../verification/sandbox/command-chain.ts';
import {atomicWriteFileSync} from '../persistence/atomic-file-write.ts';
import {sha256Text} from '../core/canonical-json.ts';
import type {ISandboxProcessRunner} from '../verification/sandbox/contracts.ts';
import {
  readLocalSource,
  readLocalInput,
  readCheckSource,
  readIndexedImage,
  type LocalTaskBinding,
  type LocalTaskOutput,
} from './local-task-plan.ts';

type LocalCheck = LocalTaskBinding & {
  readonly inputs: readonly string[];
  readonly verify: string;
  readonly supportingFiles?: Readonly<Record<string, string>>;
};

function taskCommand(task: LocalCheck, command: string) {
  const steps = parseCommandChain(command);
  const step = steps[0];
  const flags = step?.args.slice(0, -1) ?? [];
  const path = step?.args.at(-1)?.replace(/^\.\//, '');
  if (
    command !== task.verify.trim() ||
    steps.length !== 1 ||
    !step ||
    !path ||
    flags.length > 1 ||
    flags.some(
      flag => flag !== (step.executable === 'node' ? '--test' : '-B'),
    ) ||
    !(
      (step.executable === 'node' && /\.(?:[cm]?js|ts)$/i.test(path)) ||
      (/^python3?$/.test(step.executable) && /\.py$/i.test(path))
    )
  )
    throw Error('Expected the exact direct task check command: ' + task.verify);
  return {
    executable: step.executable,
    script: path,
    args: [...flags, './' + path],
  };
}

function checkFiles(
  root: string,
  task: LocalCheck,
  output: LocalTaskOutput,
  script: string,
) {
  if (
    task.workflowId !== output.workflowId ||
    task.code !== output.code ||
    task.revision !== output.revision ||
    Object.keys(output.files).length !== task.paths.length
  )
    throw Error('The task or its published output changed.');
  const files = new Map<string, string>();
  for (const file of task.paths) {
    const content = readLocalSource(root, file);
    if (content === null || sha256Text(content) !== output.files[file])
      throw Error('Published file changed: ' + file);
    files.set(file, content);
  }
  const inputs: Record<string, string> = {};
  for (const file of task.inputs) {
    const content = readLocalInput(root, file);
    if (content === null) throw Error('Missing task input: ' + file);
    files.set(file, content);
    inputs[file] = sha256Text(content);
  }
  for (const [file, hash] of Object.entries(task.supportingFiles ?? {})) {
    const content = readCheckSource(root, file);
    if (content === null || sha256Text(content) !== hash)
      throw Error('Shared check source changed: ' + file);
    files.set(file, content);
    inputs[file] = hash;
  }
  if (!files.has(script)) {
    const content = readCheckSource(root, script);
    if (content === null)
      throw Error('Missing registered check script: ' + script);
    files.set(script, content);
    inputs[script] = sha256Text(content);
  }
  return {files, inputs};
}

const MAX_REFERENCES = 2048;
const MAX_IMAGE_BYTES = 512 * 1024 * 1024;

function indexedImages(
  root: string,
  files: ReadonlyMap<string, string>,
  inputs: readonly string[],
) {
  const refs = new Set<string>();
  for (const name of inputs) {
    if (!/\.json$/i.test(name)) continue;
    const value: unknown = JSON.parse(files.get(name) ?? 'null');
    const work = [value];
    while (work.length) {
      const entry = work.pop();
      if (!entry || typeof entry !== 'object') continue;
      for (const [key, item] of Object.entries(entry)) {
        if (typeof item === 'object') work.push(item);
        if (
          typeof item !== 'string' ||
          !/^(?:path|src|(?:[a-z]+_)*image_path)$/i.test(key) ||
          !/\.(?:jpe?g|png|webp|gif|avif)$/i.test(item) ||
          !isSafeRelativeFilePath(item)
        )
          continue;
        let dir = posix.dirname(name);
        for (;;) {
          const candidate = posix.join(dir, item);
          if (
            isSafeRelativeFilePath(candidate) &&
            existsSync(join(root, candidate))
          ) {
            refs.add(candidate);
            break;
          }
          if (dir === '.') break;
          dir = posix.dirname(dir);
        }
        if (refs.size > MAX_REFERENCES)
          throw Error('Too many indexed image inputs.');
      }
    }
  }
  return refs;
}

function stageImages(
  root: string,
  cwd: string,
  files: ReadonlyMap<string, string>,
  inputs: readonly string[],
) {
  const images = new Map<string, string>();
  let size = 0;
  for (const file of indexedImages(root, files, inputs)) {
    const bytes = readIndexedImage(root, file);
    if (!bytes) throw Error('Missing indexed image: ' + file);
    size += bytes.length;
    if (size > MAX_IMAGE_BYTES)
      throw Error('Indexed image inputs exceed the check budget.');
    const path = join(cwd, file);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, bytes, {flag: 'wx'});
    images.set(file, createHash('sha256').update(bytes).digest('hex'));
  }
  return images;
}

function moduleTypes(root: string, paths: readonly string[]) {
  const manifests = new Map<string, string>();
  for (const file of paths) {
    if (!/\.(?:[cm]?js|ts)$/i.test(file)) continue;
    let dir = dirname(file);
    while (true) {
      const path = posix.join(dir.replaceAll('\\', '/'), 'package.json');
      if (manifests.has(path)) break;
      const content = readLocalSource(root, path);
      if (content !== null || dir === '.') {
        const type: unknown =
          content === null ? undefined : JSON.parse(content).type;
        manifests.set(
          path,
          JSON.stringify({
            type: type === 'commonjs' || type === 'module' ? type : undefined,
          }),
        );
        break;
      }
      dir = dirname(dir);
    }
  }
  return manifests;
}

export async function verifyPublishedTask(
  runner: ISandboxProcessRunner,
  workspace: string,
  task: LocalCheck,
  output: LocalTaskOutput,
  command: string,
  timeoutMs = 60_000,
) {
  const {script, ...step} = taskCommand(task, command);
  const {files, inputs} = checkFiles(workspace, task, output, script);
  const paths = [...files.keys()];
  const manifests = moduleTypes(workspace, paths);
  const cwd = mkdtempSync(join(tmpdir(), 'task-check-'));
  try {
    for (const [file, content] of [...files, ...manifests]) {
      const path = join(cwd, file);
      mkdirSync(dirname(path), {recursive: true});
      writeFileSync(path, content, {flag: 'wx'});
    }
    const images = stageImages(workspace, cwd, files, task.inputs);
    const result = await runner.run({...step, cwd, timeoutMs});
    for (const [file, digest] of images) {
      for (const root of [workspace, cwd]) {
        const bytes = readIndexedImage(root, file);
        if (
          !bytes ||
          createHash('sha256').update(bytes).digest('hex') !== digest
        )
          throw Error('Image input changed during the check: ' + file);
      }
      inputs[file] = digest;
    }
    const current = checkFiles(workspace, task, output, script);
    const types = moduleTypes(workspace, paths);
    if (
      manifests.size !== types.size ||
      [...manifests].some(
        ([name, type]) =>
          types.get(name) !== type || readLocalSource(cwd, name) !== type,
      ) ||
      [...files].some(
        ([name, content]) =>
          current.files.get(name) !== content ||
          readLocalSource(cwd, name, 16 * 1024 * 1024) !== content,
      )
    )
      throw Error('Task inputs changed during the check.');
    return {...result, inputs};
  } finally {
    rmSync(cwd, {recursive: true, force: true});
  }
}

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
