import {createHash} from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  writeFileSync,
  realpathSync,
  lstatSync,
} from 'node:fs';
import {join, dirname, posix, relative} from 'node:path';
import {
  MAX_BUILD_FILE_BYTES,
  eligibleData,
  mentionsFile,
  localInputStamp,
  permittedBuildPath,
  readBuildInput,
  readLocalSource,
} from './local-task-files.ts';
import type {LocalBuild} from './task-plan.ts';

const MAX_FILES = 4096;
const MAX_BYTES = 512 * 1024 * 1024;
const BUILD_INPUT =
  /\.(?:[cm]?js|jsx?|tsx?|py|css|html?|jsonl?|tsv|csv|txt|jpe?g|png|webp|gif|avif|svg)$/i;

function buildInputs(
  root: string,
  plan: LocalBuild,
  known: ReadonlySet<string>,
) {
  const paths: string[] = [];
  const skip = new Set(
    [...known, ...plan.outputs].map(file => file.toLowerCase()),
  );
  const pending = [plan.root];
  const base = realpathSync.native(root);
  let visits = 0;
  while (pending.length) {
    const dir = pending.pop()!;
    if (dir !== '.' && !permittedBuildPath(dir))
      throw Error('Unsafe build root: ' + dir);
    const path = join(base, dir);
    if (
      lstatSync(path).isSymbolicLink() ||
      relative(path, realpathSync.native(path))
    )
      throw Error('Linked build input: ' + dir);
    for (const entry of readdirSync(path, {withFileTypes: true})) {
      if (++visits > MAX_FILES)
        throw Error('Narrow the build root before verification.');
      const file = posix.join(dir, entry.name);
      if (
        !permittedBuildPath(file) ||
        skip.has(file.toLowerCase()) ||
        entry.name === '__pycache__'
      )
        continue;
      if (entry.isSymbolicLink()) throw Error('Linked build input: ' + file);
      if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile() && BUILD_INPUT.test(file)) paths.push(file);
    }
  }
  return paths.sort();
}

export function documentedBuildData(
  root: string,
  plan: LocalBuild,
  known: ReadonlySet<string>,
) {
  const readme = posix.join(plan.root, 'README.md');
  let instructions: string | null;
  try {
    instructions = readLocalSource(root, readme);
  } catch {
    return [];
  }
  if (!instructions) return [];
  const inputs = [];
  for (const file of buildInputs(root, plan, known)) {
    if (!eligibleData(file) || !/\.jsonl?$/i.test(file)) continue;
    const name = posix.relative(plan.root, file);
    if (!mentionsFile(instructions, name)) continue;
    inputs.push(file);
    if (inputs.length === 4) break;
  }
  return inputs;
}

export function buildInputStamp(root: string, plan: LocalBuild) {
  return localInputStamp(root, buildInputs(root, plan, new Set()));
}

export function stageBuildInputs(
  root: string,
  cwd: string,
  plan: LocalBuild,
  known: ReadonlySet<string>,
) {
  const original = new Map<string, string | null>();
  for (const file of plan.outputs) {
    if (
      !permittedBuildPath(file) ||
      known.has(file) ||
      (plan.root !== '.' && !file.startsWith(plan.root + '/'))
    )
      throw Error('Invalid build output: ' + file);
    original.set(file, readLocalSource(root, file, MAX_BUILD_FILE_BYTES));
  }
  const stamp = buildInputStamp(root, plan);
  const paths = buildInputs(root, plan, known);
  let bytes = 0;
  const snapshot = (source: string, copy = false) => {
    const hash = createHash('sha256');
    for (const file of paths) {
      const content = readBuildInput(source, file);
      if (!content) throw Error('Missing build input: ' + file);
      if (copy) {
        bytes += content.length;
        if (bytes > MAX_BYTES)
          throw Error('Narrow the build root before verification.');
        const destination = join(cwd, file);
        mkdirSync(dirname(destination), {recursive: true});
        writeFileSync(destination, content, {flag: 'wx'});
      }
      hash.update(JSON.stringify([file, content.length])).update(content);
    }
    return hash.digest('hex');
  };
  const digest = snapshot(root, true);
  return {
    original,
    digest,
    stamp,
    validate() {
      if (
        stamp !== buildInputStamp(root, plan) ||
        digest !== snapshot(root) ||
        digest !== snapshot(cwd)
      )
        throw Error('Build inputs changed during verification.');
    },
    outputs() {
      const changes = new Map<string, string>();
      for (const file of plan.outputs) {
        const content = readLocalSource(cwd, file, MAX_BUILD_FILE_BYTES);
        if (!content?.trim()) throw Error('Build did not generate ' + file);
        changes.set(file, content);
      }
      return changes;
    },
  };
}
