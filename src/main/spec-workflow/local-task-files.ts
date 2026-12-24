import {createHash} from 'node:crypto';
import {existsSync, lstatSync, readFileSync, realpathSync} from 'node:fs';
import {dirname, join, posix, relative} from 'node:path';
import {sha256Text} from '../core/canonical-json.ts';
import {pageElements} from './inline-script-check.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';

const MAX_REFERENCES = 2048;
const SOURCE = /\.(?:[cm]?js|tsx?|jsx|py|css|json|html?)$/i;
const PROTECTED =
  /(?:^|\/)(?:\.[^/]*|node_modules|vendor|migrations?|(?:secrets?|credentials?|auth|tokens?|passwords?|private[-_]?keys?)(?:[._-][^/]*)?|infra|deploy|docs\/(?:changes|acceptance)|package(?:-lock)?\.json|tsconfig[^/]*\.json|[^/]*\.config\.[^/]+)(?:\/|$)/i;

const MAX_SOURCE_BYTES = 128_000;
export const MAX_BUILD_FILE_BYTES = 32 * 1024 * 1024;
export const MAX_FROZEN_FILE_BYTES = 512 * 1024;
const CREDENTIAL_NAME =
  /(?:secret|password|credential|(?:private|api)[_-]?key|(?:access|auth)[_-]?token)/i;
export function permittedBuildPath(file: string) {
  return (
    isSafeRelativeFilePath(file) &&
    !PROTECTED.test(file) &&
    !CREDENTIAL_NAME.test(file)
  );
}

export function permittedFrozenPath(file: string) {
  return (
    permittedBuildPath(file) ||
    file === 'package.json' ||
    (isSafeRelativeFilePath(file) &&
      /^docs\/changes\/[^/]+\/verification\.md$/.test(file))
  );
}

export function localInputStamp(root: string, files: Iterable<string>) {
  const hash = createHash('sha256');
  for (const file of [...files].sort()) {
    if (!isSafeRelativeFilePath(file))
      throw Error('Invalid local input: ' + file);
    const path = join(root, file);
    const info = lstatSync(path, {bigint: true});
    if (!info.isFile() || info.nlink !== 1n)
      throw Error('Unsafe local input: ' + file);
    hash.update(
      JSON.stringify([
        file,
        String(info.dev),
        String(info.ino),
        String(info.size),
        String(info.ctimeNs),
        String(info.mtimeNs),
      ]),
    );
  }
  return hash.digest('hex');
}

export function readBuildInput(root: string, file: string, site?: string) {
  const isSiteOutput =
    site &&
    site.startsWith('.isolated/') &&
    permittedBuildPath(site.slice('.isolated/'.length)) &&
    file.startsWith(site + '/');
  const relativePath = isSiteOutput ? file.slice(site.length + 1) : file;
  if (!permittedBuildPath(relativePath))
    throw Error('Unsafe build input: ' + file);
  return readLocalBytes(root, file, MAX_BUILD_FILE_BYTES);
}

export class InvalidFileContentError extends Error {}

function readLocalBytes(workspace: string, file: string, maxBytes: number) {
  if (!isSafeRelativeFilePath(file)) throw Error('Unsafe file path: ' + file);
  const root = realpathSync.native(workspace);
  const path = join(root, file);
  let parent = dirname(path);
  while (!lstatSync(parent, {throwIfNoEntry: false})) parent = dirname(parent);
  if (relative(parent, realpathSync.native(parent)))
    throw Error('Linked directory: ' + file);
  const info = lstatSync(path, {throwIfNoEntry: false});
  if (!info) return null;
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    relative(path, realpathSync.native(path))
  )
    throw Error('Requires a separate file review: ' + file);
  if (info.size > maxBytes)
    throw new InvalidFileContentError(
      `Requires a separate file review: ${file} is ${info.size} bytes and exceeds the ${maxBytes} byte limit.`,
    );
  return readFileSync(path);
}

export function readIndexedImage(root: string, file: string) {
  if (!IMAGE.test(file) || !permittedBuildPath(file))
    throw Error('Not a permitted image input: ' + file);
  const bytes = readLocalBytes(root, file, 16 * 1024 * 1024);
  if (!bytes) return null;
  const header = bytes.subarray(0, 12);
  if (
    header.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ||
    header
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    /^GIF8[79]a/.test(header.toString('latin1')) ||
    (header.subarray(0, 4).toString() === 'RIFF' &&
      header.subarray(8).toString() === 'WEBP') ||
    header.subarray(4).toString() === 'ftypavif'
  )
    return bytes;
  throw Error('Invalid image input: ' + file);
}

export function readLocalSource(
  workspace: string,
  file: string,
  maxBytes = MAX_SOURCE_BYTES,
) {
  const bytes = readLocalBytes(workspace, file, maxBytes);
  if (bytes === null) return null;
  const content = bytes.toString('utf8');
  if (content.includes('\0') || !Buffer.from(content).equals(bytes))
    throw new InvalidFileContentError('Not a UTF-8 source file: ' + file);
  return content;
}

export function permittedSource(file: string) {
  return SOURCE.test(file) && permittedBuildPath(file);
}

export function projectFilesCurrent(
  root: string,
  files: Readonly<Record<string, string>>,
  permitted: (file: string) => boolean = permittedSource,
) {
  try {
    return Object.entries(files).every(([file, sha]) => {
      if (!permitted(file)) return false;
      const source = readLocalSource(root, file, MAX_FROZEN_FILE_BYTES);
      return source !== null && sha256Text(source) === sha;
    });
  } catch {
    return false;
  }
}

export function mentionsFile(text: string, file: string) {
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    '(?:^|[^\\w./\\\\-])(?:\\./)?' + escaped + '(?![\\w/\\\\-]|\\.[\\w.-])',
    'u',
  ).test(text);
}

export function eligibleData(file: string) {
  return (
    isSafeRelativeFilePath(file) &&
    /\.(?:jsonl?|csv|tsv)$/i.test(file) &&
    !PROTECTED.test(file)
  );
}

export function readCheckSource(root: string, file: string) {
  if (!permittedSource(file))
    throw Error('Not a permitted check source: ' + file);
  return readLocalSource(root, file);
}

export function readLocalInput(
  root: string,
  file: string,
  generatedDigest?: string,
) {
  if (generatedDigest !== undefined) {
    if (!permittedBuildPath(file) || !/\.html?$/i.test(file))
      throw Error('Not a permitted generated page: ' + file);
    const page = readLocalSource(root, file, MAX_BUILD_FILE_BYTES);
    if (page === null || sha256Text(page) !== generatedDigest)
      throw Error('Generated input changed: ' + file);
    return page;
  }
  if (permittedSource(file) && !eligibleData(file))
    return readCheckSource(root, file);
  if (!eligibleData(file)) throw Error('Not a permitted local input: ' + file);
  return readLocalSource(root, file, 16 * 1024 * 1024);
}

const MAX_CHECK_INPUTS = 48;
const IMAGE = /\.(?:jpe?g|gif|png|avif|webp)$/i;

// Discover even legacy dependencies before asking for permission. Never run imports to resolve them.
export function referencedCheckFiles(
  root: string,
  sources: readonly string[],
  inputs: readonly string[],
  mode: 'assets' | 'dependencies' | 'site' = 'dependencies',
) {
  const known = new Set([...sources, ...inputs]);
  const queue = [...known].filter(
    file => /\.(?:py|[cm]?js|tsx?|jsx)$/i.test(file) && permittedSource(file),
  );
  const files = new Set<string>();
  const consider = (file: string) => {
    if (
      known.has(file) ||
      files.has(file) ||
      !permittedBuildPath(file) ||
      !existsSync(join(root, file))
    )
      return;
    files.add(file);
    if (files.size > MAX_CHECK_INPUTS)
      throw Error('Declare the check inputs explicitly to narrow the scope.');
    if (file.endsWith('.py')) queue.push(file);
  };
  for (const source of queue) {
    const body = readCheckSource(root, source);
    if (!body) continue;
    const folder = posix.dirname(source);
    const dirs = new Set([folder]);
    if (folder !== '.') dirs.add(posix.dirname(folder));
    if (mode !== 'assets' && source.endsWith('.py')) {
      for (const match of body.matchAll(
        /^\s*(?:from|import)\s+([a-zA-Z_]\w*)\b/gm,
      ))
        consider(posix.join(folder, match[1]! + '.py'));
    }
    for (const match of body.matchAll(
      /\b\w+\s*=\s*(?:Path\(\w+\)|\w+)\s*\/\s*['"]([\p{L}\p{N}_-]+)['"]/gu,
    )) {
      dirs.add(posix.join(posix.dirname(folder), match[1]!));
    }
    for (const match of body.matchAll(
      /['"]([\p{L}\p{N}][\p{L}\p{N}() _./-]{0,199}\.(?:tsv|csv|jsonl?|png|jpe?g|webp|gif|avif|py|[cm]?js|css|html?))['"]/giu,
    )) {
      const name = match[1]!;
      if (/\.html?$/i.test(name) && mode !== 'site') continue;
      if (mode === 'assets' && !IMAGE.test(name) && !eligibleData(name))
        continue;
      if (
        !permittedSource(name) &&
        !eligibleData(name) &&
        !(IMAGE.test(name) && permittedBuildPath(name))
      )
        continue;
      const matches = [
        ...new Set([...dirs].map(dir => posix.join(dir, name))),
      ].filter(
        file => permittedBuildPath(file) && existsSync(join(root, file)),
      );
      if (matches.length !== 1) continue;
      const file = matches[0]!;
      if (
        /\.html?$/i.test(file) &&
        lstatSync(join(root, file)).size > MAX_SOURCE_BYTES
      )
        continue;
      consider(file);
    }
  }
  return [...files].sort();
}

function* imageFields(value: unknown, embedded = false): Generator<string> {
  const work = [value];
  while (work.length) {
    const entry = work.pop();
    if (!entry || typeof entry !== 'object') continue;
    for (const [key, item] of Object.entries(entry)) {
      if (typeof item === 'object') work.push(item);
      if (
        typeof item === 'string' &&
        (/^(?:path|src|(?:[a-z]+_)*image_path)$/i.test(key) ||
          (embedded && key === 'image'))
      )
        yield item;
    }
  }
}

function* pageImagePaths(html: string): Generator<string> {
  for (const node of pageElements(html)) {
    const src = node.attrs.find(a => a.name === 'src')?.value;
    if (node.tagName === 'img' && src) yield src;
    if (node.tagName !== 'script' || src) continue;
    const type = node.attrs.find(a => a.name === 'type')?.value.toLowerCase();
    for (const child of node.childNodes) {
      if (child.nodeName !== '#text' || !('value' in child)) continue;
      const records =
        type === 'application/json' || type?.endsWith('+json')
          ? [child.value]
          : child.value
              .split('\n')
              .filter(line =>
                /^\s*(?:const|let|var)\s+[\w$]+\s*=\s*[[{]/.test(line),
              )
              .map(line =>
                line
                  .slice(line.indexOf('=') + 1)
                  .trim()
                  .replace(/;$/, ''),
              );
      for (const record of records) {
        let value: unknown;
        try {
          value = JSON.parse(record);
        } catch {
          // Only literal JSON is eligible. Never evaluate the page to discover inputs.
          continue;
        }
        yield* imageFields(value, true);
      }
    }
  }
}

export function indexedImages(
  root: string,
  files: ReadonlyMap<string, string>,
  inputs: readonly string[],
  generated: Readonly<Record<string, string>> = {},
) {
  const refs = new Set<string>();
  for (const name of inputs) {
    const content = files.get(name);
    if (content === undefined) continue;
    const page = !!generated[name] && /\.html?$/i.test(name);
    if (!page && !/\.json$/i.test(name)) continue;
    const paths = page
      ? pageImagePaths(content)
      : imageFields(JSON.parse(content));
    for (const path of paths) {
      let item = path;
      if (page) {
        if (path.startsWith('data:')) continue;
        const local = path.split(/[?#]/, 1)[0]!;
        if (/%(?:2f|5c)/i.test(local)) continue;
        try {
          item = decodeURIComponent(local).replace(/^\.\//, '');
        } catch {
          continue;
        }
      }
      if (!IMAGE.test(item) || !isSafeRelativeFilePath(item)) continue;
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
        if (page || dir === '.') break;
        dir = posix.dirname(dir);
      }
      if (refs.size > MAX_REFERENCES)
        throw Error('Too many indexed image inputs.');
    }
  }
  return refs;
}
