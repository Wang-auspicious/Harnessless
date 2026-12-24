import {createHash} from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  writeFileSync,
  realpathSync,
  lstatSync,
} from 'node:fs';
import {basename, join, dirname, posix, relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  InvalidFileContentError,
  MAX_BUILD_FILE_BYTES,
  eligibleData,
  mentionsFile,
  localInputStamp,
  permittedBuildPath,
  readBuildInput,
  readLocalSource,
} from './local-task-files.ts';
import {
  checkInlineScripts,
  generatedPathLocation,
} from './inline-script-check.ts';
import {sha256Canonical, sha256Text} from '../core/canonical-json.ts';
import type {LocalBuild} from './task-plan.ts';

const MAX_FILES = 4096;
const MAX_BYTES = 512 * 1024 * 1024;
const BUILD_INPUT =
  /\.(?:[cm]?js|jsx?|tsx?|py|css|html?|jsonl?|tsv|csv|txt|jpe?g|png|webp|gif|avif|svg)$/i;

function buildInputs(
  root: string,
  plan: LocalBuild,
  known: ReadonlySet<string>,
  frozenDocuments = false,
) {
  const paths: string[] = [];
  const skip = new Set(
    [...known, ...plan.outputs, ...(plan.downstreamChecks ?? [])].map(file =>
      file.toLowerCase(),
    ),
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
      else if (
        entry.isFile() &&
        (BUILD_INPUT.test(file) || (frozenDocuments && /\.docx?$/i.test(file)))
      )
        paths.push(file);
    }
  }
  return paths.sort();
}

function checkGeneratedPaths(cwd: string, file: string, content: string) {
  if (content.includes(basename(cwd))) {
    const directory = cwd.replaceAll('\\', '/');
    const uri = pathToFileURL(cwd).href;
    const contains = (text: string) => {
      const normalized = text.replaceAll(/\\+/g, '/');
      return normalized.includes(directory) || normalized.includes(uri);
    };
    if (contains(content)) {
      const location = generatedPathLocation(file, content, contains);
      throw Error(
        'Generated page contains its temporary build path in ' +
          location +
          ' (' +
          file +
          '). Use relative links and keep build diagnostics out of delivered content.',
      );
    }
  }
}

export function checkGeneratedPage(cwd: string, file: string, html: string) {
  checkGeneratedPaths(cwd, file, html);
  return checkInlineScripts(file, html);
}

export function checkIsolatedSite(cwd: string, location: string) {
  const root = realpathSync.native(cwd);
  const pending = [location];
  const hashes: Record<string, string> = {};
  const pages: string[] = [];
  let hasPage = false;
  let count = 0;
  let bytes = 0;
  while (pending.length) {
    const dir = pending.pop()!;
    const folder = join(root, dir);
    if (relative(folder, realpathSync.native(folder)))
      throw Error('Linked site directory: ' + dir);
    for (const entry of readdirSync(folder, {withFileTypes: true})) {
      if (++count > MAX_FILES) throw Error('Too many generated site files.');
      const path = posix.join(dir, entry.name);
      if (
        entry.isSymbolicLink() ||
        !permittedBuildPath(posix.relative(location, path))
      )
        throw Error('Unsafe site path: ' + path);
      if (entry.isDirectory()) {
        pending.push(path);
        continue;
      }
      const stat = lstatSync(join(root, path));
      if (!stat.isFile() || stat.nlink !== 1)
        throw Error('Expected a separate site file: ' + path);
      bytes += stat.size;
      if (bytes > MAX_BYTES)
        throw Error('Generated site exceeds the check budget.');
      if (!/\.html?$/i.test(path)) {
        const content = readBuildInput(root, path, location);
        if (!content) throw Error('Missing generated asset: ' + path);
        if (/\.json$/i.test(path))
          checkGeneratedPaths(cwd, path, content.toString('utf8'));
        hashes[path] = createHash('sha256').update(content).digest('hex');
        continue;
      }
      const html = readLocalSource(root, path, MAX_BUILD_FILE_BYTES);
      if (!html?.trim()) throw Error('Empty generated page: ' + path);
      hasPage = true;
      if (
        checkGeneratedPage(cwd, path, html) ||
        /<link\b[^>]*\bstylesheet\b/i.test(html)
      )
        pages.push(path);
      hashes[path] = sha256Text(html);
    }
  }
  if (!hasPage) throw Error('The site build did not produce any HTML pages.');
  return {
    pages,
    resources: Object.keys(hashes),
    digest: sha256Canonical(hashes),
  };
}

export function documentedBuildData(
  root: string,
  plan: LocalBuild,
  known: ReadonlySet<string>,
  sources: ReadonlyMap<string, string | null>,
) {
  const readme = posix.join(plan.root, 'README.md');
  let instructions: string | null;
  try {
    instructions = readLocalSource(root, readme);
  } catch {
    instructions = null;
  }
  const code = [...sources].flatMap(([file, body]) =>
    body &&
    permittedBuildPath(file) &&
    /\.(?:py|[cm]?js|tsx?|jsx)$/i.test(file) &&
    (plan.root === '.' || file.startsWith(plan.root + '/'))
      ? [body]
      : [],
  );
  if (!instructions && !code.length) return [];
  const files = buildInputs(root, plan, known).filter(eligibleData);
  const names = new Map<string, number>();
  for (const file of [...files, ...known]) {
    const name = posix.basename(file);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  const inputs: string[] = [];
  const tables: string[] = [];
  for (const file of files) {
    const path = posix.relative(plan.root, file);
    const documented = !!instructions && mentionsFile(instructions, path);
    if (/\.jsonl?$/i.test(file)) {
      if (documented && inputs.length < 4) inputs.push(file);
      continue;
    }
    if (tables.length >= 12) continue;
    const name = posix.basename(file);
    if (
      documented ||
      code.some(
        body =>
          mentionsFile(body, path) ||
          mentionsFile(body, file) ||
          (names.get(name) === 1 && mentionsFile(body, name)),
      )
    )
      tables.push(file);
  }
  return [...inputs, ...tables];
}

export function buildInputStamp(
  root: string,
  plan: LocalBuild,
  frozenDocuments = false,
) {
  const inputs = localInputStamp(
    root,
    buildInputs(root, plan, new Set(), frozenDocuments),
  );
  return plan.outputs.length
    ? inputs
    : sha256Canonical({
        inputs,
        root: plan.root,
        command: plan.command,
        siteInput: plan.siteInput ?? null,
        checks: ['resources', 'inline-scripts', 'offline-browser'],
      });
}

export function stageBuildInputs(
  root: string,
  cwd: string,
  plan: LocalBuild,
  known: ReadonlySet<string>,
  frozenDocuments = false,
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
  const stamp = buildInputStamp(root, plan, frozenDocuments);
  const paths = buildInputs(root, plan, known, frozenDocuments);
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
    inputs: new Set([...known, ...paths, ...plan.outputs]),
    validate() {
      if (
        stamp !== buildInputStamp(root, plan, frozenDocuments) ||
        digest !== snapshot(root) ||
        digest !== snapshot(cwd)
      )
        throw Error('Build inputs changed during verification.');
    },
    outputs() {
      const changes = new Map<string, string>();
      for (const file of plan.outputs) {
        const content = readLocalSource(cwd, file, MAX_BUILD_FILE_BYTES);
        if (!content?.trim())
          throw new InvalidFileContentError('Build did not generate ' + file);
        changes.set(file, content);
      }
      return changes;
    },
  };
}
