import {readFileSync, realpathSync, statSync} from 'node:fs';
import {basename, isAbsolute, relative, resolve, sep} from 'node:path';
import type {CliToolTraceItem} from './local-cli-discovery.ts';
import {imageFromClaudeBlock} from './native-provider-images.ts';
import {sniffImageMime} from '../media/local-media-store.ts';
import {
  artifactUrl,
  fileReadOutput,
  patchStats,
  type ConversationFileChange,
  type PublishedArtifactReceipt,
} from '../../shared/conversation-files.ts';

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;
const MAX_READ_IMAGE_BYTES = 8 * 1024 * 1024;

function readWorkspaceImageDataUrl(
  filePath: string,
  cwd?: string,
): string | undefined {
  if (!IMAGE_FILE_EXT_RE.test(filePath)) return undefined;
  try {
    const resolved = cwd ? resolve(cwd, filePath) : resolve(filePath);
    if (cwd) {
      const root = realpathSync(cwd);
      const realTarget = realpathSync(resolved);
      const rel = relative(root, realTarget);
      if (
        !rel ||
        isAbsolute(rel) ||
        rel === '..' ||
        rel.startsWith('..' + sep)
      ) {
        return undefined;
      }
    }
    const stat = statSync(resolved);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_READ_IMAGE_BYTES) {
      return undefined;
    }
    const bytes = readFileSync(resolved);
    const mime = sniffImageMime(bytes);
    if (!mime) return undefined;
    return `data:${mime};base64,${bytes.toString('base64')}`;
  } catch {
    return undefined;
  }
}

type Fields = Record<string, unknown>;
const object = (value: unknown): Fields | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
const string = (value: unknown) =>
  typeof value === 'string' ? value : undefined;
const separatelyRecorded = new Set([
  'Bash',
  'PowerShell',
  'WebFetch',
  'TodoWrite',
  'ExitPlanMode',
  'EnterPlanMode',
]);
function resultText(value: unknown): string {
  if (typeof value === 'string') return value;
  return Array.isArray(value)
    ? value
        .filter(block => object(block)?.type === 'text')
        .map(block => string(block.text) ?? '')
        .join('\n')
    : '';
}

function artifactResult(output: string):
  | {
      target: NonNullable<ReturnType<typeof artifactUrl>>;
      path?: string;
      title?: string;
      opened: boolean;
    }
  | undefined {
  const text = output.trim();
  if (!text) return;
  try {
    const json = object(JSON.parse(text));
    const target = artifactUrl(json?.url);
    return target
      ? {
          target,
          path: string(json?.path),
          title: string(json?.title),
          opened: json?.opened === true,
        }
      : undefined;
  } catch {
    /* Text results are also emitted by Claude's built-in Artifact tool. */
  }
  const prefixed =
    /^(Created a new Artifact at |Updated the Artifact at |Opened the Artifact at )(\S+)/.exec(
      text,
    );
  const parse = (raw: string) => artifactUrl(raw.replace(/[.,:;!?)]+$/, ''));
  if (prefixed) {
    const target = parse(prefixed[2]!);
    if (!target) return;
    const path =
      /^\S+(?: \([^)]*\))? with (.+?) \((?:and any `files` listed\)|served at )/.exec(
        text.slice(prefixed[1]!.length),
      )?.[1];
    return {target, path, opened: prefixed[1] === 'Opened the Artifact at '};
  }
  let last;
  for (const m of text.matchAll(/https:\/\/\S+/g)) {
    const target = parse(m[0]);
    if (target)
      last = {
        target,
        path: /^Published (.+) at $/.exec(text.slice(0, m.index))?.[1],
        opened: false,
      };
  }
  return last;
}

function structuredPatch(value: unknown): string | undefined {
  if (!Array.isArray(value) || !value.length) return;
  const text: string[] = [];
  for (const row of value) {
    const h = object(row);
    if (
      !h ||
      !['oldStart', 'oldLines', 'newStart', 'newLines'].every(
        key => Number.isSafeInteger(h[key]) && Number(h[key]) >= 0,
      ) ||
      !Array.isArray(h.lines) ||
      !h.lines.every(
        line =>
          typeof line === 'string' &&
          /^[ +\\-]/.test(line) &&
          !line.includes('\n'),
      ) ||
      !h.lines.some(line => !line.startsWith('\\'))
    )
      return;
    text.push(
      `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`,
      ...(h.lines as string[]),
    );
  }
  return text.join('\n');
}
const lines = (source: string) =>
  source ? source.replace(/\r?\n$/, '').split(/\r?\n/) : [];

/** Myers line edits. Claude's Code transcript splits the two sides after 1,000 edits. */
function lineChanges(before: string[], after: string[]) {
  const n = before.length,
    m = after.length,
    limit = Math.min(n + m, 1000);
  if (!n || !m)
    return {
      added: m,
      removed: n,
      lines: [
        ...before.map(text => '-' + text),
        ...after.map(text => '+' + text),
      ],
    };
  const diagonal = new Int32Array(2 * limit + 3),
    offset = limit + 1;
  const history: Int32Array[] = [];
  for (let distance = 0; distance <= limit; distance++) {
    history.push(diagonal.slice());
    for (let k = -distance; k <= distance; k += 2) {
      const i = offset + k;
      let x =
        k === -distance ||
        (k !== distance && diagonal[i - 1]! < diagonal[i + 1]!)
          ? diagonal[i + 1]!
          : diagonal[i - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && before[x] === after[y]) {
        x++;
        y++;
      }
      diagonal[i] = x;
      if (x < n || y < m) continue;
      const lines: string[] = [];
      for (let d = distance; d >= 0; d--) {
        const previous = history[d]!,
          k = x - y,
          i = offset + k;
        const previousK =
          k === -d || (k !== d && previous[i - 1]! < previous[i + 1]!)
            ? k + 1
            : k - 1;
        const previousX = previous[offset + previousK]!,
          previousY = previousX - previousK;
        while (x > previousX && y > previousY) {
          lines.push(' ' + before[--x]);
          y--;
        }
        if (d === 0) break;
        if (x === previousX) lines.push('+' + after[--y]);
        else lines.push('-' + before[--x]);
      }
      return {
        added: (distance + m - n) / 2,
        removed: (distance + n - m) / 2,
        lines: lines.reverse(),
      };
    }
  }
  return {added: m, removed: n, lines: undefined};
}

function texts(
  name: string,
  input: Fields,
  result?: Fields,
): {before: string; after: string; matches: boolean} | undefined {
  if (name === 'Write') {
    const after = string(input.content);
    if (after === undefined) return;
    return {
      before: '',
      after,
      matches:
        result?.content === after ||
        (result?.content === '' && result.type === 'update'),
    };
  }
  if (name === 'Edit') {
    const before = string(input.old_string),
      after = string(input.new_string);
    if (before === undefined || after === undefined) return;
    return {
      before,
      after,
      matches: result?.oldString === before && result?.newString === after,
    };
  }
  if (name === 'MultiEdit') {
    const edits = input.edits;
    if (
      !Array.isArray(edits) ||
      !edits.length ||
      !edits.every(
        e =>
          typeof e?.old_string === 'string' &&
          typeof e?.new_string === 'string',
      )
    )
      return;
    const confirmed = result?.edits;
    return {
      before: edits.map(e => e.old_string).join('\n…\n'),
      after: edits.map(e => e.new_string).join('\n…\n'),
      matches:
        Array.isArray(confirmed) &&
        confirmed.length === edits.length &&
        confirmed.every(
          (e, i) =>
            e?.old_string === edits[i].old_string &&
            e?.new_string === edits[i].new_string,
        ),
    };
  }
  if (name === 'NotebookEdit' && typeof input.new_source === 'string') {
    const match =
      result?.notebook_path === input.notebook_path &&
      result?.new_source === input.new_source &&
      result?.cell_id === input.cell_id;
    return {
      before: match ? (string(result?.old_source) ?? '') : '',
      after: match && result?.edit_mode === 'delete' ? '' : input.new_source,
      matches: false,
    };
  }
}
function fileChange(
  name: string,
  input: Fields,
  result?: Fields,
): ConversationFileChange | undefined {
  const path = string(input.file_path) ?? string(input.notebook_path);
  if (!path?.trim()) return;
  const pair = texts(name, input, result);
  if (!pair || (!pair.before && !pair.after)) return;
  const operation = name === 'Write' ? 'write' : 'edit';
  const created =
    name === 'Write' &&
    result?.filePath === path &&
    (result.type === 'create' || result.type === 'update')
      ? result.type === 'create'
      : undefined;
  const patch =
    pair.matches && result?.filePath === path
      ? structuredPatch(result.structuredPatch)
      : undefined;
  if (patch)
    return {
      path,
      operation,
      created,
      fromSidecar: true,
      ...patchStats(patch),
      patch: patch.slice(0, 120000),
    };
  const before = lines(pair.before),
    after = lines(pair.after),
    resultLines = lineChanges(before, after);
  const {added, removed} = resultLines;
  if (!added && !removed) return;
  const snippet =
    resultLines.lines &&
    [
      `@@ -${before.length ? 1 : 0},${before.length} +${after.length ? 1 : 0},${after.length} @@`,
      ...resultLines.lines,
    ].join('\n');
  return {
    path,
    operation,
    created,
    fromSidecar: false,
    added,
    removed,
    ...(snippet === undefined
      ? {
          separateText: {
            before: pair.before.slice(0, 120000),
            after: pair.after.slice(0, 120000),
          },
        }
      : {}),
    patch: snippet?.slice(0, 120000),
  };
}

export class FileToolReceipts {
  private readonly cwd?: string;
  private pending = new Map<
    string,
    {
      name: string;
      input: Fields;
      staged: boolean;
      precedingThinking?: readonly string[];
    }
  >();
  private pendingThinking: string[] = [];
  private readonly startOrder = new Set<string>();
  private readonly completed = new Map<string, CliToolTraceItem>();

  constructor(cwd?: string) {
    this.cwd = cwd;
  }

  get traces(): ReadonlyMap<string, CliToolTraceItem> {
    const result = new Map<string, CliToolTraceItem>();
    for (const id of this.startOrder) {
      const call = this.completed.get(id);
      if (call) result.set(id, call);
    }
    return result;
  }
  observe(event: Fields) {
    if (
      (event.type === 'item.completed' || event.type === 'response_item') &&
      (object(event.item)?.type === 'reasoning' ||
        object(event.item)?.type === 'agent_reasoning')
    ) {
      const item = object(event.item);
      const text = string(item?.text) ?? string(item?.summary);
      if (text?.trim()) this.pendingThinking.push(text.trim().slice(0, 4000));
    }
    const blocks = object(event.message)?.content;
    if (Array.isArray(blocks))
      for (const raw of blocks) {
        const b = object(raw);
        if (!b) continue;
        if (
          event.type === 'assistant' &&
          (b.type === 'thinking' || b.type === 'reasoning')
        ) {
          const thought = string(b.thinking) ?? string(b.text);
          if (thought?.trim()) {
            this.pendingThinking.push(thought.trim().slice(0, 4000));
          }
          continue;
        }
        if (
          event.type === 'assistant' &&
          b.type === 'tool_use' &&
          typeof b.name === 'string' &&
          typeof b.id === 'string'
        ) {
          const thoughts =
            this.pendingThinking.length > 0
              ? this.pendingThinking.splice(0, this.pendingThinking.length)
              : undefined;
          if (
            !separatelyRecorded.has(b.name) &&
            !this.completed.has(b.id) &&
            !this.pending.has(b.id)
          ) {
            this.startOrder.add(b.id);
            this.pending.set(b.id, {
              name: b.name,
              input: object(b.input) ?? {},
              staged: b.staged !== undefined || event.staged !== undefined,
              ...(thoughts ? {precedingThinking: thoughts} : {}),
            });
          }
          continue;
        }
        if (
          event.type !== 'user' ||
          b.type !== 'tool_result' ||
          typeof b.tool_use_id !== 'string'
        )
          continue;
        const callId = b.tool_use_id,
          tool = this.pending.get(callId);
        if (!tool) continue;
        this.pending.delete(callId);
        const {name: toolName, input} = tool,
          output = resultText(b.content),
          ok = b.is_error !== true;
        const readPath =
          typeof input.file_path === 'string' ? input.file_path : undefined;
        const toolInput = Object.fromEntries(
          Object.entries(input).filter(
            ([key]) =>
              ![
                'content',
                'old_string',
                'new_string',
                'edits',
                'new_source',
              ].includes(key),
          ),
        );
        const base = {
          callId,
          toolName,
          ok,
          toolInput,
          summary: output.slice(0, 120000),
          ...(tool.precedingThinking?.length
            ? {precedingThinking: tool.precedingThinking}
            : {}),
        };
        if (ok && toolName === 'Read' && readPath) {
          const inlineImage = Array.isArray(b.content)
            ? b.content
                .map(rawBlock => imageFromClaudeBlock(rawBlock))
                .find(Boolean)
            : undefined;
          const imageUrl =
            inlineImage?.url ?? readWorkspaceImageDataUrl(readPath, this.cwd);
          if (imageUrl) {
            this.completed.set(callId, {
              ...base,
              fileRead: {
                path: readPath,
                content: '',
                firstLine: 1,
                imageUrl,
                fileName: basename(readPath.replaceAll('\\', '/')),
              },
            });
            continue;
          }
          if (output) {
            const result = object(event.tool_use_result);
            const file = object(result?.file);
            const nativeText = !result || result.type === 'text';
            if (
              nativeText &&
              (!file || !file.filePath || file.filePath === readPath)
            ) {
              const parsedRead = fileReadOutput(
                readPath,
                output.slice(0, 120000),
              );
              const offset =
                typeof input.offset === 'number' && input.offset > 0
                  ? Math.floor(input.offset)
                  : undefined;
              const limit =
                typeof input.limit === 'number' && input.limit > 0
                  ? Math.floor(input.limit)
                  : undefined;
              const startLine = offset ?? parsedRead.firstLine;
              const endLine =
                parsedRead.endLine ??
                (limit ? startLine + limit - 1 : undefined);
              this.completed.set(callId, {
                ...base,
                fileRead: {
                  ...parsedRead,
                  firstLine: startLine,
                  ...(endLine && endLine >= startLine ? {endLine} : {}),
                },
              });
              continue;
            }
          }
        }
        if (!ok) {
          this.completed.set(callId, base);
          continue;
        }
        if (toolName === 'Artifact') {
          const action = input.action;
          const result =
            action === undefined ||
            action === 'publish' ||
            action === 'edit' ||
            action === 'open'
              ? artifactResult(output)
              : undefined;
          if (!result) {
            this.completed.set(callId, base);
            continue;
          }
          const path = result.path ?? string(input.file_path);
          const receipt: PublishedArtifactReceipt = {
            ...result.target,
            toolCallId: callId,
            path,
            title:
              result.title ??
              string(input.title) ??
              path?.replaceAll('\\', '/').split('/').at(-1) ??
              result.target.id,
          };
          this.completed.set(callId, {
            ...base,
            summary: receipt.title,
            ...(action === 'open' || result.opened
              ? {artifactOpen: receipt}
              : {publication: receipt}),
          });
          continue;
        }
        const file =
          tool.staged || b.staged !== undefined || event.staged !== undefined
            ? undefined
            : fileChange(toolName, input, object(event.tool_use_result));
        this.completed.set(callId, {
          ...base,
          summary: file?.path ?? base.summary,
          fileChange: file,
        });
      }
    const item = object(event.item);
    if (
      event.type !== 'item.completed' ||
      item?.type !== 'file_change' ||
      typeof item.id !== 'string' ||
      !Array.isArray(item.changes)
    )
      return;
    for (const [i, entry] of item.changes.entries()) {
      const change = object(entry);
      if (typeof change?.path !== 'string') continue;
      const callId = item.id + ':' + i,
        patch = string(change.diff),
        ok = !['failed', 'declined', 'cancelled', 'in_progress'].includes(
          String(item.status),
        );
      this.startOrder.add(callId);
      this.completed.set(callId, {
        callId,
        toolName: 'Edit',
        summary: change.path,
        ok,
        ...(ok
          ? {
              fileChange: {
                path: change.path,
                operation: 'edit' as const,
                fromSidecar: !!patch,
                ...(patch
                  ? {...patchStats(patch), patch: patch.slice(0, 120000)}
                  : {}),
              },
            }
          : {}),
      });
    }
  }
}
