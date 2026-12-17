import {realpath} from 'node:fs/promises';
import {
  browserFilePreview,
  directoryEntries,
} from '../daemon/workspace-browser.ts';

export const reviewFileTools = [
  {
    name: 'review_read_file',
    description:
      'Read a page of numbered lines from a UTF-8 text file in the current review repository.',
  },
  {
    name: 'review_list_directory',
    description:
      'List a page of files and subdirectories in the current review repository. Use . for the root.',
  },
].map(tool => ({
  type: 'function' as const,
  ...tool,
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string', description: 'Project-relative path.'},
      start: {
        type: 'integer',
        minimum: 1,
        description:
          'Omit for the first page. Use only the one-based nextStart returned by the previous page. Stop at end or null. Do not estimate offsets from byte counts.',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
}));

export async function readReviewPage(
  cwd: string,
  tool: string,
  args: Record<string, unknown>,
  visible?: (path: string, directory: boolean) => boolean,
): Promise<string> {
  const path = args.path;
  const start = args.start ?? 1;
  if (
    typeof path !== 'string' ||
    !path.trim() ||
    typeof start !== 'number' ||
    !Number.isSafeInteger(start) ||
    start < 1
  )
    throw new Error('A project path and a positive start index are required.');
  const scope = {root: await realpath(cwd), singleLink: true};
  if (tool === 'review_list_directory') {
    const entries = (await directoryEntries(scope, path)).filter(
      e => !visible || visible(e.path, e.kind === 'directory'),
    );
    const page = entries
      .slice(start - 1, start + 99)
      .map(entry => entry.path + (entry.kind === 'directory' ? '/' : ''));
    return JSON.stringify({
      entries: page,
      nextStart: start + 99 < entries.length ? start + 100 : null,
    });
  }
  if (tool !== 'review_read_file')
    throw new Error('Unknown repository review tool.');
  const file = await browserFilePreview(scope, path, 4 * 1024 * 1024);
  if (file.kind !== 'text')
    throw new Error(`Cannot review ${file.kind} file as text: ${path}`);
  const offset = start - 1;
  if (offset >= file.content.length) return file.path + ' (nextStart: end)';
  let end = Math.min(offset + 16000, file.content.length);
  if (end < file.content.length) {
    const newline = file.content.lastIndexOf('\n', end - 1);
    if (newline >= offset) end = newline + 1;
    else if (
      /[\uD800-\uDBFF]/.test(file.content.charAt(end - 1)) ||
      file.content.slice(end - 1, end + 1) === '\r\n'
    )
      end--;
  }
  const firstLine = file.content.slice(0, offset).split('\n').length;
  const lines = file.content
    .slice(offset, end)
    .replace(/\r?\n$/, '')
    .split(/\r?\n/)
    .map((line, i) => `${firstLine + i}: ${line}`);
  return [
    `${file.path} (nextStart: ${end < file.content.length ? end + 1 : 'end'})`,
    ...lines,
  ].join('\n');
}
